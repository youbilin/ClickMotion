import { realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { probeMedia } from './inspect-media.mjs';

const fail = error => ({ ok: false, error });
const integer = n => Number.isSafeInteger(n) && n >= 0;
export const isMovie = file => typeof file === 'string' && /\.mp4$/i.test(file) &&
  !resolve(file).split(sep).some(part => /\.cvcap$/i.test(part));
const boxOK = b => b && [b.nx, b.ny, b.nw, b.nh].every(n => Number.isFinite(n) && n >= 0) &&
  b.nw > 0 && b.nh > 0 && b.nx + b.nw <= 1.000001 && b.ny + b.nh <= 1.000001;
const overlaps = (a, b) => a.startMs < b.endMs && b.startMs < a.endMs;

export function validRange(p, meta) {
  return integer(p?.startMs) && integer(p.endMs) && p.startMs < p.endMs &&
    p.endMs <= Math.min(meta.durationMs, meta.videoEndMs);
}

// Revalidate disk state before building filters. No text, file names or model
// output are interpolated into FFmpeg expressions.
export function validatePatches(patches, meta) {
  if (!Array.isArray(patches) || !patches.length || patches.length > 16) throw new Error('Invalid local edit count');
  for (const [i, p] of patches.entries()) {
    if (!validRange(p, meta) || (i && patches[i-1].endMs > p.startMs) ||
        !['hold','focus','replace'].includes(p.kind) ||
        (p.kind !== 'replace' && (p.file != null || p.inMs != null || p.digest != null)) ||
        (p.kind === 'focus' && !boxOK(p.bbox)) ||
        (p.kind === 'replace' && (!isMovie(p.file) || !/^[a-f0-9]{64}$/.test(p.digest) || !integer(p.inMs)))) {
      throw new Error('Invalid local edit');
    }
  }
  return patches;
}

export function blocked(before, after, locks) {
  if (!locks.length || JSON.stringify(before) === JSON.stringify(after)) return false;
  if (before[0].audioStream!==after[0].audioStream) return true;
  const flat = clips => clips.length === 1 && clips[0].clipId === 'clip-full' && clips[0].startMs === 0;
  if (!flat(before) || !flat(after) || before[0].endMs !== after[0].endMs) return true;
  const locked = clips => (clips[0].patches || []).filter(p => locks.some(lock => overlaps(p, lock)));
  return JSON.stringify(locked(before)) !== JSON.stringify(locked(after));
}

// A review note is evidence, never a command or a file path. Only recognize
// unambiguous holds. An agent supplies structured parameters for other edits.
function holdFromNote(text) {
  const m = /^(?:这里|此处)?(?:多)?(?:停留|停|定格)\s*(一|两|二|三|\d+(?:\.\d{1,3})?)\s*秒[。！!]?$/u.exec(text?.trim());
  if (m) return Math.round(({ 一:1, 两:2, 二:2, 三:3 }[m[1]] ?? Number(m[1])) * 1000);
}

export async function planPatch({ patch = {}, brief, noteIndex, videoSha256 }, meta, active, ffprobeBin) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return fail('INVALID_PATCH');
  if (!isMovie(meta.filePath)) return fail('EXPECTED_DELIVERED_MP4');
  if ((videoSha256 ?? brief?.videoSha256) !== meta.digest) return fail('SOURCE_CHANGED');
  if (active.length !== 1 || active[0].clipId !== 'clip-full' ||
      active[0].startMs !== 0 || active[0].endMs !== meta.durationMs) return fail('REVIEW_RENDERED_CUT_FIRST');
  let note;
  if (brief) {
    if (brief.clock !== 'output-ms' || brief.videoSha256 !== meta.digest || !Array.isArray(brief.notes)) {
      return fail('INVALID_BRIEF');
    }
    if (noteIndex == null && brief.notes.length !== 1) return fail('SELECT_ONE_NOTE');
    if (!integer(noteIndex ?? 0)) return fail('INVALID_NOTE');
    note = brief.notes[noteIndex ?? 0];
    if (!note || note.segmentId !== 'movie' || typeof note.note !== 'string' ||
        !integer(note.tMs) || (patch.startMs != null && patch.startMs !== note.tMs)) return fail('INVALID_NOTE');
  }
  const hold = note && !patch.kind && holdFromNote(note.note);
  const kind = patch.kind ?? (hold ? 'hold' : null);
  if (!['hold', 'replace', 'focus'].includes(kind)) return fail('NEEDS_CLARIFICATION');
  const startMs = note?.tMs ?? patch.startMs;
  const duration = patch.durationMs ?? hold;
  if (!integer(startMs) || !integer(duration)) return fail('INVALID_RANGE');
  const p = { kind, startMs, endMs:startMs + duration };
  if (duration < Math.ceil(1000 / meta.fps) || !validRange(p, meta)) return fail('INVALID_RANGE');
  const prior = active[0].patches ?? [];
  if (prior.some(other => overlaps(p, other))) return fail('OVERLAPPING_EDIT');
  if (prior.length >= 16) return fail('LOCAL_EDIT_LIMIT');
  if (kind === 'focus') {
    const box = patch.bbox ?? note?.bbox;
    if (!boxOK(box)) return fail('INVALID_FOCUS_BOX');
    const { nx, ny, nw, nh } = box;
    p.bbox = { nx, ny, nw, nh };
  }
  if (kind === 'replace') {
    if (!isMovie(patch.replacementPath)) return fail('EXPECTED_DELIVERED_MP4');
    try {
      const file = realpathSync(patch.replacementPath);
      if (!isMovie(file) || file === meta.filePath) return fail('INVALID_REPLACEMENT');
      const take = await probeMedia(file, { ffprobeBin });
      if (take.digest !== patch.replacementSha256) return fail('REPLACEMENT_CHANGED');
      const inMs = patch.inMs ?? 0;
      if (!integer(inMs) || inMs + duration > Math.min(take.durationMs, take.videoEndMs)) return fail('REPLACEMENT_TOO_SHORT');
      Object.assign(p, { file, digest:take.digest, inMs });
    } catch { return fail('REPLACEMENT_UNAVAILABLE'); }
  }
  const patches = [...prior, p].sort((a,b) => a.startMs - b.startMs);
  return { ok:true, clips:[{ ...active[0], patches }], change: {
    kind, startMs, endMs:p.endMs, clock:'output-ms', audio:'copy-original', durationDeltaMs:0,
    ...(p.bbox && { bbox:p.bbox }), ...(p.digest && { replacementSha256:p.digest, inMs:p.inMs }),
  } };
}

export function replacementFiles(clips) {
  return (clips[0]?.patches ?? []).filter(p => p.kind === 'replace');
}

const sec = ms => (ms / 1000).toFixed(6);
export function patchRenderArgs(meta, patches, {videoStream,audioStream}) {
  validatePatches(patches, meta);
  const { width:w, height:h } = meta;
  const inputs = ['-i', meta.filePath];
  const graph = [];
  let base = `[0:${videoStream}]`;
  for (const [index, p] of patches.entries()) {
    const i = index + 1;
    const start = sec(p.startMs);
    const end = sec(p.endMs);
    const duration = sec(p.endMs - p.startMs);
    const replacement = p.kind === 'replace';
    inputs.push('-ss', sec(replacement ? p.inMs : p.startMs), '-t', duration,
      '-i', replacement ? p.file : meta.filePath);
    const filters = [];
    if (p.kind === 'hold') filters.push('trim=end_frame=1');
    if (p.kind === 'focus') {
      const { nx, ny, nw, nh } = p.bbox;
      const scale = Math.min(1, Math.max(0.5, nw * 1.2, nh * 1.2));
      const fit = (center, size) => Math.max(0, Math.min(1-scale,center-scale/2)) * size;
      filters.push(`crop=${w*scale}:${h*scale}:${fit(nx+nw/2,w)}:${fit(ny+nh/2,h)}`);
    }
    filters.push(`scale=${w}:${h}:force_original_aspect_ratio=decrease`,
      `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`, 'setsar=1', 'settb=AVTB', `setpts=PTS-STARTPTS+${start}/TB`);
    graph.push(`[${i}:v:0]${filters.join(',')}[p${i}]`);
    graph.push(`${base}[p${i}]overlay=eof_action=repeat:enable='gte(t,${start})*lt(t,${end})'[v${i}]`);
    base = `[v${i}]`;
  }
  // The base stream drives every output timestamp. A held picture never
  // pushes narration, subsequent frames or other tracks down the timeline.
  return [...inputs, '-filter_complex', graph.join(';'), '-map', base, ...(audioStream==='mute'?[]:['-map','0:'+audioStream]),
    '-c:a','copy','-c:v','libx264','-crf','16','-pix_fmt','yuv420p','-fps_mode','passthrough','-enc_time_base:v',meta.timeBase];
}
