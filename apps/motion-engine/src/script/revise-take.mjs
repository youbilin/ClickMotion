import fs from 'node:fs';
import path from 'node:path';
import { updateJson } from '../project-store.mjs';
import { createHash } from 'node:crypto';
import { validateCvcap, validateShotlist } from '../../../../packages/cvcap/index.js';
import { resolveInsidePackage } from '../../../../packages/cvcap/src/reader.js';
import { checkMountPrivacy } from '../render/mount-privacy.mjs';
import { sha256File } from '../media/inspect-media.mjs';
import { applyShotTakeSwap, revertShotTakeSwap } from './timeline-revision.mjs';

async function readCandidate(timeline, shotId, taskPath) {
  const file = path.resolve(taskPath);
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!validateShotlist(list).ok || list.projectId !== timeline.projectId) throw new Error('Invalid retake project');
  const shot = list.shots.find(s => s.shotId === shotId);
  if (!shot?.cvcapPath || !['recorded', 'approved'].includes(shot.status)) throw new Error('Recording not ready');
  const dir = path.resolve(path.dirname(file), shot.cvcapPath);
  const verified = await validateCvcap(dir);
  if (!verified.ok) throw new Error(verified.errors.join(', '));
  const manifestBytes = fs.readFileSync(path.join(dir, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes);
  if (manifest.shotId !== shotId || !(manifest.video.durationMs > 0)) throw new Error('Invalid recording identity or duration');
  const hash = createHash('sha256').update(manifestBytes);
  const tracks = new Set(Object.values(manifest.tracks).filter(t => typeof t === 'string' && t));
  if (!manifest.tracks.edit && fs.existsSync(path.join(dir, 'edit.json'))) tracks.add('edit.json');
  for (const track of [...tracks].sort()) {
    hash.update(await sha256File(resolveInsidePackage(dir, track)));
  }
  return { shotId, takeId: manifest.id, assetDigest: hash.digest('hex'),
    effectiveDurationMs: manifest.video.durationMs, cvcapPath: dir };
}

// Re-compose against the script without silently dropping accepted replacements.
// Reapply the time delta only to newly generated cues, retaining the undo chain.
export function preserveTakeSelections(previous, composed) {
  let timeline = composed;
  if (previous.projectId !== timeline.projectId) return timeline;
  for (const active of previous.segments || []) {
    const history = active.takeHistory;
    if (!history?.length) continue;
    const shotId = active.desktopShot?.shotId;
    const target = timeline.segments.find(s => s.id === active.id && s.desktopShot?.shotId === shotId);
    const currentPath = timeline.cvcapMounts[active.id] ?? null;
    const original = history[0];
    if (!shotId || !target || currentPath !== original.cvcapPath || target.durationMs !== original.durationMs) {
      throw new Error('REVISION_CONFLICT: changed source for an edited shot ' + active.id);
    }
    const swap = applyShotTakeSwap(timeline, {
      shotId, baseRevision: timeline.revision || 1, effectiveDurationMs: active.durationMs,
      takeId: active.activeTakeId, assetDigest: active.assetDigest, cvcapPath: previous.cvcapMounts[active.id],
    });
    if (!swap.ok) throw new Error(swap.error);
    timeline = swap.timeline;
    timeline.segments.find(s => s.id === active.id).takeHistory = history;
  }
  return timeline;
}

// Keep the capture task and original script as inputs. Only the timeline is changed.
export async function reviseTake(workspaceDir, { action, shotId, takeShotlistPath, baseRevision, assetDigest }) {
  const file = path.join(workspaceDir, 'timeline.json');
  const original = fs.readFileSync(file, 'utf8');
  const timeline = JSON.parse(original);
  const revision = timeline.revision || 1;
  if (!shotId || !timeline.segments.some(s => s.desktopShot?.shotId === shotId)) {
    return { ok: false, error: 'SHOT_NOT_FOUND' };
  }
  if (action !== 'preview_take' && baseRevision !== revision) {
    return { ok: false, error: 'REVISION_CONFLICT', currentRevision: revision };
  }
  let result;
  let digest;
  if (action === 'revert_take') {
    result = revertShotTakeSwap(timeline, { shotId });
  } else if (action === 'preview_take' || action === 'apply_take') {
    const candidate = await readCandidate(timeline, shotId, takeShotlistPath);
    digest = candidate.assetDigest;
    if (action === 'apply_take' && digest !== assetDigest) return { ok: false, error: 'SOURCE_CHANGED' };
    result = applyShotTakeSwap(timeline, { ...candidate, baseRevision: revision });
  } else throw new Error('Unknown timeline operation');
  if (!result.ok) return result;
  const next = result.timeline;
  const privacyBlock = checkMountPrivacy(next);
  if (privacyBlock) return { ok: false, error: 'PRIVACY_DELIVERY_BLOCKED', privacyBlock };
  if (action === 'preview_take') {
    return { ok: true, baseRevision: revision, assetDigest: digest, totalDurationMs: next.totalDurationMs,
      timeline: next };
  }
  try {
    updateJson(file, () => next, original);
  } catch (err) {
    if (err.code === 'REVISION_CONFLICT') return { ok: false, error: err.code };
    throw err;
  }
  return { ok: true, timelinePath: file, revision: next.revision, totalDurationMs: next.totalDurationMs };
}
