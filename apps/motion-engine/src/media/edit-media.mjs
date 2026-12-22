import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, linkSync, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync,
  rmSync } from 'node:fs';
import {streamChoice} from './inventory.mjs';
import {cutArgs} from './cut.mjs';
import { dirname, join, resolve } from 'node:path';
import { blocked as overlapsLock, patchRenderArgs, planPatch, replacementFiles, validatePatches, validRange } from './local-patch.mjs';
import { updateJson } from '../project-store.mjs';
import { probeMedia } from './inspect-media.mjs';

// apply() is synchronous for engine consumers. Bound memory use for large originals.
function currentDigest(file) {
  const hash = createHash('sha256');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(file, 'r');
  try {
    let n;
    while ((n = readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, n));
    return hash.digest('hex');
  } finally { closeSync(fd); }
}

/**
 * Non-destructive MP4 editing session supporting:
 * - `propose`: validates baseRevision and clip bounds `[startMs, endMs)`, creates immutable draft
 * - `renderDraft`: deterministically trims & concatenates proposed clips via FFmpeg
 * - `apply`: atomically advances revision & records undo snapshot
 * - `proposeLocal`: limit an edit to an output-clock interval on a delivered movie
 * - `undo` / `redo`: restore snapshots without re-encoding media
 */
export async function createMediaEditSession({
  assetPath,
  workspaceDir = null,
  ffmpegBin = 'ffmpeg',
  ffprobeBin = 'ffprobe',
}) {
  assetPath = realpathSync(assetPath);
  const sourceMeta = await probeMedia(assetPath, { ffprobeBin });
  let revision = 0;
  let activeClips = [
    {
      clipId: 'clip-full',
      startMs: 0,
      endMs: sourceMeta.durationMs,
      reason: 'initial-full-source',
    },
  ];
  const drafts = new Map();
  const seenOperations = new Map();
  const history = [];
  const future = [];
  let locks = [];
  const audioIds=sourceMeta.inventory.streams.filter(s=>s.kind==='audio').map(s=>s.streamIndex);
  const defaultAudio=audioIds.length===1?audioIds[0]:audioIds.length?undefined:'mute';
  function blocked(before,after,ranges){
    const withDefault=clips=>clips.map(c=>({audioStream:defaultAudio,...c}));
    return overlapsLock(withDefault(before),withDefault(after),ranges);
  }
  function snapshot(clips) {
    const normalized = validateClips(clips);
    if (clips.some(c => c.patches)) {
      if (clips.length !== 1 || clips[0].clipId !== 'clip-full' ||
          clips[0].startMs !== 0 || clips[0].endMs !== sourceMeta.durationMs) throw new Error('Invalid local edit base');
      normalized[0].patches = validatePatches(clips[0].patches, sourceMeta);
    }
    for(const key of ['audioStream','outputFps']){
      if(clips[0][key]!==undefined) normalized[0][key]=clips[0][key];
    }
    if(normalized[0].audioStream!==undefined) streamChoice(sourceMeta,normalized[0].audioStream);
    if(normalized[0].outputFps!==undefined) validateRate(normalized[0].outputFps);
    return normalized;
  }
  const key = createHash('sha256').update(assetPath).digest('hex');
  const statePath = workspaceDir && join(workspaceDir, '.clickmotion', 'edits', key, sourceMeta.digest + '.json');
  let lastSaved = statePath && existsSync(statePath) ? readFileSync(statePath, 'utf8') : null;
  if (lastSaved !== null) {
    const saved = JSON.parse(lastSaved);
    if (saved.digest !== sourceMeta.digest || !Number.isSafeInteger(saved.revision) ||
        !Array.isArray(saved.drafts) || !Array.isArray(saved.history)) throw new Error('Invalid edit history');
    revision = saved.revision;
    activeClips = snapshot(saved.activeClips);
    locks = saved.locks ?? [];
    if (!Array.isArray(locks) || !locks.every(r => validRange(r, sourceMeta))) throw new Error('Invalid locks');
    for (const item of saved.history) history.push({ ...item, clips: snapshot(item.clips) });
    for (const item of saved.future ?? []) future.push({ ...item, clips: snapshot(item.clips) });
    for (const draft of saved.drafts) {
      if (draft.assetDigest !== sourceMeta.digest) throw new Error('Invalid draft source');
      draft.clips = snapshot(draft.clips);
      drafts.set(draft.draftId, draft);
      seenOperations.set(draft.operationId, draft);
    }
  }

  function save(next) {
    if (!statePath) return;
    lastSaved = updateJson(statePath, () => ({
      digest: sourceMeta.digest, revision, activeClips, drafts: [...drafts.values()], history, future, locks, ...next,
    }), lastSaved);
  }

  function validateClips(clips) {
    if (!Array.isArray(clips) || clips.length === 0) {
      throw new Error('Proposal must include at least one clip interval');
    }
    return clips.map((c, idx) => {
      const startMs = Math.round(Number(c.startMs));
      const endMs = Math.round(Number(c.endMs));
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs) {
        throw new Error(`Invalid clip range at index ${idx}: [${c.startMs}, ${c.endMs})`);
      }
      if (startMs >= sourceMeta.durationMs || endMs > sourceMeta.durationMs + 50) {
        throw new Error(
          `Clip endMs (${endMs}) exceeds source duration (${sourceMeta.durationMs}ms)`,
        );
      }
      return {
        clipId: c.clipId || `clip-${String(idx + 1).padStart(2, '0')}`,
        startMs,
        endMs: Math.min(endMs, sourceMeta.durationMs),
        reason: c.reason || '',
        evidenceIds: Array.isArray(c.evidenceIds) ? [...c.evidenceIds] : [],
      };
    });
  }

  function validateRate(fps){
    if(!Number.isInteger(fps)||fps<1||fps>120)throw new Error('INVALID_OUTPUT_FPS');
  }

  function propose(args) {
    if (args.baseRevision !== revision) return conflict();
    if (activeClips[0].patches || locks.length) return { ok:false, error:'REVIEW_RENDERED_CUT_FIRST' };
    const clips=validateClips(args.clips);
    if(clips.some(c=>c.endMs>sourceMeta.videoEndMs))return {ok:false,error:'VIDEO_GAP'};
    return storeDraft(args,clips);
  }

  const conflict = () => ({ ok:false, error:'REVISION_CONFLICT', currentRevision:revision });
  async function proposeLocal(args) {
    if (args.baseRevision !== revision) return conflict();
    const plan = await planPatch(args, sourceMeta, activeClips, ffprobeBin);
    if (!plan.ok) return plan;
    if (blocked(activeClips, plan.clips, locks)) return { ok:false, error:'RANGE_LOCKED' };
    const result = storeDraft(args, snapshot(plan.clips), plan.change);
    if (!result.ok) return result;
    const { draftId, baseRevision, change } = result.draft;
    return { ok:true, draftId, baseRevision, change, streams:result.draft.streams, sentImages:0 };
  }

  function storeDraft({ baseRevision, operationId, intent = '', videoSha256, audioStream, outputFps }, normalizedClips, change) {
    if(videoSha256!==undefined&&videoSha256!==sourceMeta.digest)return {ok:false,error:'SOURCE_CHANGED'};
    if(audioIds.length>1 && audioStream!==undefined && !videoSha256 && !change)
      return {ok:false,error:'EXPECTED_SOURCE_DIGEST'};
    let streams;
    try {
      streams=streamChoice(sourceMeta,audioStream===undefined?activeClips[0].audioStream:audioStream);
      normalizedClips[0].audioStream=streams.audioStream;
      if(change){
        if(outputFps!==undefined)throw new Error('LOCAL_EDIT_PRESERVES_PTS');
        change.audio=streams.audioStream==='mute'?'mute':audioIds.length===1?'copy-original':'copy-stream-'+streams.audioStream;
      } else {
        validateRate(outputFps===undefined?30:outputFps);
        normalizedClips[0].outputFps=outputFps??30;
      }
    }catch(e){return {ok:false,error:e.message,candidates:sourceMeta.inventory.streams.filter(s=>s.kind==='audio').map(s=>s.streamIndex)};}
    if(blocked(activeClips,normalizedClips,locks))return {ok:false,error:'RANGE_LOCKED'};
    if (baseRevision !== revision) {
      return {
        ok: false,
        error: 'REVISION_CONFLICT',
        message: `Stale baseRevision ${baseRevision}; current revision is ${revision}.`,
        currentRevision: revision,
      };
    }
    if (operationId && seenOperations.has(operationId)) {
      const draft = seenOperations.get(operationId);
      if (draft.baseRevision !== revision || draft.intent !== intent ||
          JSON.stringify(draft.clips) !== JSON.stringify(normalizedClips)) {
        return { ok: false, error: 'OPERATION_CONFLICT' };
      }
      return { ok: true, idempotent: true, draft: structuredClone(draft) };
    }
    const totalDurationMs = normalizedClips.reduce((acc, c) => acc + (c.endMs - c.startMs), 0);
    const draftId = 'draft-' + randomUUID();
    const draft = {
      draftId,
      baseRevision,
      operationId: operationId || draftId,
      intent,
      assetDigest: sourceMeta.digest,
      clips: normalizedClips, streams,
      totalDurationMs,
      ...(change && { change }),
    };
    save({ drafts: [...drafts.values(), draft] });
    drafts.set(draftId, draft);
    if (operationId) seenOperations.set(operationId, draft);
    return { ok: true, draft: structuredClone(draft) };
  }

  function checkFiles(clips) {
    if (!existsSync(assetPath) || currentDigest(assetPath) !== sourceMeta.digest) return 'SOURCE_CHANGED';
    for (const p of replacementFiles(clips)) {
      if (!existsSync(p.file) || realpathSync(p.file) !== p.file || currentDigest(p.file) !== p.digest) {
        return 'REPLACEMENT_CHANGED';
      }
    }
  }

  async function renderDraft(draftId, outputPath, active = false) {
    const draft = active ? { clips:activeClips, assetDigest:sourceMeta.digest } : drafts.get(draftId);
    if (!draft) {
      return { ok: false, error: 'DRAFT_NOT_FOUND' };
    }
    if (!active && draft.baseRevision !== revision) {
      return { ok:false, error:'DRAFT_STALE' };
    }
    let choice;
    try { choice=streamChoice(sourceMeta,draft.clips[0].audioStream); }
    catch(e){return {ok:false,error:e.message};}
    const error = checkFiles(draft.clips);
    if (error) return { ok:false, error };
    if (resolve(outputPath) === assetPath || (existsSync(outputPath) && realpathSync(outputPath) === assetPath)) {
      return { ok: false, error: 'OUTPUT_IS_SOURCE' };
    }
    const patches = draft.clips[0].patches;
    if (existsSync(outputPath) || !/\.mp4$/i.test(outputPath)) {
      return { ok:false, error:'EXPECTED_NEW_MP4' };
    }
    mkdirSync(dirname(outputPath), { recursive: true });
    const temp = join(dirname(outputPath), '.' + randomUUID() + '.mp4');

    try {
      const first=draft.clips[0];
      const original=active && !patches && !first.outputFps && draft.clips.length===1 &&
        first.startMs===0 && first.endMs===sourceMeta.durationMs;
      if (original && choice.decisions.every(s=>s.decision==='keep')) copyFileSync(assetPath,temp);
      else {
        const args=original?['-i',assetPath,'-map','0:'+choice.videoStream,
          ...(choice.audioStream==='mute'?[]:['-map','0:'+choice.audioStream]),'-c','copy']
          : patches?patchRenderArgs(sourceMeta,patches,choice):cutArgs(sourceMeta,draft.clips,choice);
        execFileSync(ffmpegBin,['-v','error','-nostdin','-xerror','-n',...args,temp],{windowsHide:true});
      }
      const outputMeta = await probeMedia(temp, { ffprobeBin });
      const changed = checkFiles(draft.clips);
      if (changed) return { ok:false, error:changed };
      const audioCount=outputMeta.inventory.streams.filter(s=>s.kind==='audio').length;
      if(audioCount!==(choice.audioStream==='mute'?0:1))return {ok:false,error:'OUTPUT_AUDIO_MISMATCH'};
      if (patches && (outputMeta.nbFrames!==sourceMeta.nbFrames ||
          Math.abs(outputMeta.videoEndMs-sourceMeta.videoEndMs)>Math.ceil(1000/sourceMeta.fps))) {
        return { ok:false, error:'OUTPUT_TIMING_MISMATCH' };
      }
      linkSync(temp, outputPath);
      return { ok: true, draftId, outputPath, outputMeta: { ...outputMeta, filePath: outputPath }, sourceUnchanged: true };
    } finally {
      rmSync(temp, { force: true });
    }
  }

  function apply(draftId, { expectedRevision = revision } = {}) {
    if (expectedRevision !== revision) {
      return {
        ok: false,
        error: 'REVISION_CONFLICT',
        currentRevision: revision,
      };
    }
    const draft = drafts.get(draftId);
    if (!draft) {
      return { ok: false, error: 'DRAFT_NOT_FOUND' };
    }
    if (draft.baseRevision !== revision) {
      return {
        ok: false,
        error: 'DRAFT_STALE',
        currentRevision: revision,
      };
    }
    const error = checkFiles(draft.clips);
    if (error) return { ok:false, error };
    try{streamChoice(sourceMeta,draft.clips[0].audioStream);}catch(e){return {ok:false,error:e.message};}
    if (blocked(activeClips, draft.clips, locks)) return { ok:false, error:'RANGE_LOCKED' };
    save({ revision: revision + 1, activeClips: draft.clips, future:[], history: [...history, { revision, clips: activeClips }] });
    future.length = 0;
    history.push({ revision, clips: activeClips });
    revision += 1;
    activeClips = draft.clips;
    return { ok: true, revision, activeClips: structuredClone(activeClips) };
  }

  function travel(redo, { expectedRevision = revision } = {}) {
    if (expectedRevision !== revision) return conflict();
    const from = redo ? future : history;
    const to = redo ? history : future;
    const item = from.at(-1);
    if (!item) return { ok:false, error:redo ? 'NOTHING_TO_REDO' : 'NOTHING_TO_UNDO', revision };
    if (blocked(activeClips, item.clips, locks)) return { ok:false, error:'RANGE_LOCKED' };
    const error = checkFiles(item.clips);
    if (error) return { ok:false, error };
    // Persistent sessions never reuse an older baseRevision after a branch.
    const nextRevision = statePath ? revision + 1 : item.revision;
    const current = { revision, clips:activeClips };
    save({ revision: nextRevision, activeClips:item.clips,
      [redo ? 'future' : 'history']:from.slice(0,-1), [redo ? 'history' : 'future']:[...to,current] });
    from.pop();
    to.push(current);
    revision = nextRevision;
    activeClips = item.clips;
    return { ok:true, revision, activeClips:structuredClone(activeClips) };
  }

  function protect({ expectedRevision, ranges }) {
    if (expectedRevision !== revision) return conflict();
    if (ranges?.length && (activeClips.length !== 1 || activeClips[0].clipId !== 'clip-full' ||
        activeClips[0].startMs !== 0 || activeClips[0].endMs !== sourceMeta.durationMs)) {
      return { ok:false, error:'REVIEW_RENDERED_CUT_FIRST' };
    }
    if (!Array.isArray(ranges) || !ranges.every(r => validRange(r, sourceMeta))) {
      return { ok:false, error:'INVALID_RANGE' };
    }
    const next = ranges.map(({ startMs, endMs }) => ({ startMs, endMs }));
    save({ revision:revision+1, locks:next });
    locks = next;
    return { ok:true, revision:++revision, locks:structuredClone(locks) };
  }

  function reject({ expectedRevision, draftId }) {
    if (expectedRevision !== revision) return conflict();
    const draft = drafts.get(draftId);
    if (!draft) return { ok:false, error:'DRAFT_NOT_FOUND' };
    save({ drafts:[...drafts.values()].filter(d => d !== draft) });
    drafts.delete(draftId);
    seenOperations.delete(draft.operationId);
    return { ok:true, revision };
  }

  return {
    localDrafts: ({ includeStale = false } = {}) => [...drafts.values()]
      .filter(d => d.change && (includeStale || d.baseRevision === revision))
      .map(({ draftId, baseRevision, change }) => ({ draftId, baseRevision, change:structuredClone(change) })),
    getState: () => structuredClone({ revision, sourceMeta, activeClips, draftIds: [...drafts.keys()],
      locks, canUndo:!!history.length, canRedo:!!future.length }),
    select(args){
      if(args.outputFps!==undefined)return {ok:false,error:'SELECT_AUDIO_ONLY'};
      if(args.audioStream===undefined)return {ok:false,error:'SELECT_AUDIO_STREAM'};
      if(args.baseRevision!==revision)return conflict();
      if(args.videoSha256!==sourceMeta.digest)return {ok:false,error:'SOURCE_CHANGED'};
      const clips=snapshot(activeClips);
      const plan=storeDraft(args,clips,{kind:'select'});
      if(!plan.ok)return plan;
      return {...apply(plan.draft.draftId),streams:plan.draft.streams};
    },
    propose, proposeLocal, protect, reject, renderDraft, apply,
    renderActive: output => renderDraft(undefined, output, true),
    undo: options => travel(false, options),
    redo: options => travel(true, options),
  };
}
