import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { probeMedia, sha256File } from './inspect-media.mjs';

/**
 * Non-destructive MP4 editing session supporting:
 * - `propose`: validates baseRevision and clip bounds `[startMs, endMs)`, creates immutable draft
 * - `renderDraft`: deterministically trims & concatenates proposed clips via FFmpeg
 * - `apply`: atomically advances revision & records undo snapshot
 * - `undo`: restores previous revision cleanly
 */
export async function createMediaEditSession({
  assetPath,
  ffmpegBin = 'ffmpeg',
  ffprobeBin = 'ffprobe',
}) {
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
    if (operationId && seenOperations.has(operationId)) {
      return { ok: true, idempotent: true, draft: seenOperations.get(operationId) };
    }
    const normalizedClips = validateClips(clips);
    const totalDurationMs = normalizedClips.reduce((acc, c) => acc + (c.endMs - c.startMs), 0);
    const draftId = `draft-${drafts.size + 1}-rev${revision}`;
    const draft = {
      draftId,
      baseRevision,
      operationId: operationId || draftId,
      intent,
      assetDigest: sourceMeta.digest,
      clips: normalizedClips,
      totalDurationMs,
    };
    drafts.set(draftId, draft);
    if (operationId) seenOperations.set(operationId, draft);
    return { ok: true, draft };
  }

  async function renderDraft(draftId, outputPath) {
    const draft = drafts.get(draftId);
    if (!draft) {
      throw new Error(`Draft not found: ${draftId}`);
    }
    mkdirSync(dirname(outputPath), { recursive: true });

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
      outputPath,
    ];
    execFileSync(ffmpegBin, args);

    const outMeta = await probeMedia(outputPath, { ffprobeBin });
    const sourceDigestAfter = await sha256File(assetPath);
    return {
      ok: true,
      draftId,
      outputPath,
      outputMeta: outMeta,
      sourceUnchanged: sourceDigestAfter === sourceMeta.digest,
    };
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
    history.push({ revision, clips: activeClips });
    revision += 1;
    activeClips = draft.clips;
    return { ok: true, revision, activeClips };
  }

  function undo() {
    if (history.length === 0) {
      return { ok: false, error: 'NOTHING_TO_UNDO', revision };
    }
    const prev = history.pop();
    revision = prev.revision;
    activeClips = prev.clips;
    return { ok: true, revision, activeClips };
  }

  return {
    getState: () => ({ revision, sourceMeta, activeClips: [...activeClips] }),
    propose,
    renderDraft,
    apply,
    undo,
  };
}
