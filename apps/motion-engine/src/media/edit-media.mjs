import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync,
  renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { updateJson } from '../project-store.mjs';
import { probeMedia, sha256File } from './inspect-media.mjs';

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
 * - `undo`: restores previous revision cleanly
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
  const key = createHash('sha256').update(assetPath).digest('hex');
  const statePath = workspaceDir && join(workspaceDir, '.clickmotion', 'edits', key, sourceMeta.digest + '.json');
  let lastSaved = statePath && existsSync(statePath) ? readFileSync(statePath, 'utf8') : null;
  if (lastSaved !== null) {
    const saved = JSON.parse(lastSaved);
    if (saved.digest !== sourceMeta.digest || !Number.isSafeInteger(saved.revision) ||
        !Array.isArray(saved.drafts) || !Array.isArray(saved.history)) throw new Error('Invalid edit history');
    revision = saved.revision;
    activeClips = validateClips(saved.activeClips);
    for (const item of saved.history) history.push({ ...item, clips: validateClips(item.clips) });
    for (const draft of saved.drafts) {
      if (draft.assetDigest !== sourceMeta.digest) throw new Error('Invalid draft source');
      draft.clips = validateClips(draft.clips);
      drafts.set(draft.draftId, draft);
      seenOperations.set(draft.operationId, draft);
    }
  }

  function save(next) {
    if (!statePath) return;
    lastSaved = updateJson(statePath, () => ({
      digest: sourceMeta.digest, revision, activeClips, drafts: [...drafts.values()], history, ...next,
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
      if (endMs > sourceMeta.durationMs + 50) {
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

  function propose({ baseRevision, operationId, clips, intent = '' }) {
    if (baseRevision !== revision) {
      return {
        ok: false,
        error: 'REVISION_CONFLICT',
        message: `Stale baseRevision ${baseRevision}; current revision is ${revision}.`,
        currentRevision: revision,
      };
    }
    const normalizedClips = validateClips(clips);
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
      clips: normalizedClips,
      totalDurationMs,
    };
    save({ drafts: [...drafts.values(), draft] });
    drafts.set(draftId, draft);
    if (operationId) seenOperations.set(operationId, draft);
    return { ok: true, draft: structuredClone(draft) };
  }

  async function renderDraft(draftId, outputPath) {
    const draft = drafts.get(draftId);
    if (!draft) {
      return { ok: false, error: 'DRAFT_NOT_FOUND' };
    }
    if (draft.assetDigest !== await sha256File(assetPath)) return { ok: false, error: 'SOURCE_CHANGED' };
    if (resolve(outputPath) === assetPath || (existsSync(outputPath) && realpathSync(outputPath) === assetPath)) {
      return { ok: false, error: 'OUTPUT_IS_SOURCE' };
    }
    mkdirSync(dirname(outputPath), { recursive: true });
    const temp = join(dirname(outputPath), '.' + randomUUID() + '.mp4');

    const filters = [];
    const concatInputs = [];
    draft.clips.forEach((clip, idx) => {
      const startSec = (clip.startMs / 1000).toFixed(6);
      const endSec = (clip.endMs / 1000).toFixed(6);
      filters.push(`[0:v]trim=start=${startSec}:end=${endSec},setpts=PTS-STARTPTS[v${idx}]`);
      if (sourceMeta.hasAudio) {
        filters.push(`[0:a]atrim=start=${startSec}:end=${endSec},asetpts=PTS-STARTPTS[a${idx}]`);
        concatInputs.push(`[v${idx}][a${idx}]`);
      } else {
        concatInputs.push(`[v${idx}]`);
      }
    });

    const n = draft.clips.length;
    if (sourceMeta.hasAudio) {
      filters.push(`${concatInputs.join('')}concat=n=${n}:v=1:a=1[outv][outa]`);
    } else {
      filters.push(`${concatInputs.join('')}concat=n=${n}:v=1:a=0[outv]`);
    }

    const args = [
      '-v', 'error',
      '-y',
      '-i', assetPath,
      '-filter_complex', filters.join(';'),
      '-map', '[outv]',
      ...(sourceMeta.hasAudio ? ['-map', '[outa]'] : []),
      '-r', String(sourceMeta.fps),
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      ...(sourceMeta.hasAudio ? ['-c:a', 'aac'] : []),
      temp,
    ];
    try {
      execFileSync(ffmpegBin, args);
      const outputMeta = await probeMedia(temp, { ffprobeBin });
      if (await sha256File(assetPath) !== draft.assetDigest) return { ok: false, error: 'SOURCE_CHANGED' };
      renameSync(temp, outputPath);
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
    if (currentDigest(assetPath) !== draft.assetDigest) return { ok: false, error: 'SOURCE_CHANGED' };
    save({ revision: revision + 1, activeClips: draft.clips, history: [...history, { revision, clips: activeClips }] });
    history.push({ revision, clips: activeClips });
    revision += 1;
    activeClips = draft.clips;
    return { ok: true, revision, activeClips: structuredClone(activeClips) };
  }

  function undo({ expectedRevision = revision } = {}) {
    if (expectedRevision !== revision) return { ok: false, error: 'REVISION_CONFLICT', currentRevision: revision };
    if (history.length === 0) {
      return { ok: false, error: 'NOTHING_TO_UNDO', revision };
    }
    const prev = history.at(-1);
    // Persisted revisions must not be reused on a new branch after undo.
    const nextRevision = statePath ? revision + 1 : prev.revision;
    save({ revision: nextRevision, activeClips: prev.clips, history: history.slice(0, -1) });
    history.pop();
    revision = nextRevision;
    activeClips = prev.clips;
    return { ok: true, revision, activeClips: structuredClone(activeClips) };
  }

  return {
    getState: () => structuredClone({ revision, sourceMeta, activeClips, draftIds: [...drafts.keys()] }),
    propose,
    renderDraft,
    apply,
    undo,
  };
}
