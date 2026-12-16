import { SHOTLIST_SCHEMA, validateShotlist } from '../../../../packages/cvcap/index.js';

/**
 * Extracts desktop-capture segments from `script.json` into a validated
 * `clickvideo.shotlist/1` task list for ClickCapture.
 *
 * V4-5 enhancements:
 * - Enforces unique stable `shotId`s (auto-disambiguating duplicated segments).
 * - When `existingShotlist` is provided for the same `projectId`, preserves
 *   existing `recorded` status and `cvcapPath` bindings on re-export.
 * - Supports `selectedShotIds` to emit only targeted re-shoot tasks.
 */
export function exportShotlistFromScript(
  script,
  { outputDir = './captures', existingShotlist = null, selectedShotIds = null } = {},
) {
  const segments = Array.isArray(script?.segments) ? script.segments : [];
  const projectId = String(script?.projectId || 'proj_motion');
  const existingById = new Map();
  if (existingShotlist && existingShotlist.projectId === projectId && Array.isArray(existingShotlist.shots)) {
    for (const s of existingShotlist.shots) {
      if (s?.shotId) existingById.set(s.shotId, s);
    }
  }

  const selectedSet = Array.isArray(selectedShotIds)
    ? new Set(selectedShotIds)
    : selectedShotIds instanceof Set
      ? selectedShotIds
      : null;

  const seenIds = new Set();
  const shots = [];

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const ds = seg.desktopShot;
    if (!ds && seg.sourceKind !== 'desktop-capture') continue;

    const baseShotId = String(ds?.shotId || `shot_${String(shots.length + 1).padStart(2, '0')}`);
    let shotId = baseShotId;
    let copyIdx = 2;
    while (seenIds.has(shotId)) {
      shotId = `${baseShotId}_copy_${copyIdx}`;
      copyIdx += 1;
    }
    seenIds.add(shotId);

    if (selectedSet && !selectedSet.has(shotId)) continue;

    const prev = existingById.get(shotId);
    const steps = Array.isArray(ds?.steps) && ds.steps.length
      ? ds.steps.slice(0, 4).map((s) => String(s).trim()).filter(Boolean)
      : [String(ds?.title || seg.id || '执行桌面操作')];

    const preservedPath = ds?.cvcapPath || prev?.cvcapPath || null;
    const preservedStatus =
      (prev?.status === 'recorded' || prev?.status === 'approved') && preservedPath
        ? prev.status
        : 'pending';

    shots.push({
      shotId,
      title: String(ds?.title || seg.id || `Desktop Shot ${shots.length + 1}`).trim(),
      appHint: String(ds?.appHint || 'Desktop App').trim(),
      captureMode: ['window', 'region', 'display'].includes(ds?.captureMode) ? ds.captureMode : 'window',
      durationTargetSec: Math.max(2, Math.round((Number(ds?.durationTargetSec) || (seg.durationMs / 1000)) * 10) / 10),
      steps,
      expectedEndState: String(ds?.expectedEndState || '画面保持清晰最终状态 1 秒以上').trim(),
      teleprompter: ds?.teleprompter ?? (seg.narration || null),
      status: preservedStatus,
      cvcapPath: preservedPath,
    });
  }

  const shotlist = {
    schema: SHOTLIST_SCHEMA,
    projectId,
    projectTitle: String(script?.title || 'ClickMotion Production'),
    outputDir: String(outputDir || './captures'),
    shots,
  };

  if (shots.length > 0) {
    const check = validateShotlist(shotlist);
    if (!check.ok) {
      throw new Error(`Generated invalid shotlist.json: ${check.errors.join('; ')}`);
    }
  }
  return shotlist;
}
