import { SHOTLIST_SCHEMA, validateShotlist } from '../../../../packages/cvcap/index.js';

// Assign IDs once in script order, before filtering or resolving capture paths.
export function desktopShotIds(segments) {
  const ids = new Map();
  const seen = new Set();
  for (const seg of segments) {
    if (!seg.desktopShot && seg.sourceKind !== 'desktop-capture') continue;
    const base = String(seg.desktopShot?.shotId || `shot_${String(ids.size + 1).padStart(2, '0')}`);
    let id = base;
    let suffix = 2;
    while (seen.has(id)) id = `${base}_copy_${suffix++}`;
    seen.add(id);
    ids.set(seg, id);
  }
  return ids;
}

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

  const shots = [];
  for (const [seg, shotId] of desktopShotIds(segments)) {
    const ds = seg.desktopShot;

    if (selectedSet && !selectedSet.has(shotId)) continue;

    const prev = existingById.get(shotId);
    const steps = Array.isArray(ds?.steps) && ds.steps.length
      ? ds.steps.slice(0, 4).map((s) => String(s).trim()).filter(Boolean)
      : [String(ds?.title || seg.id || '执行桌面操作')];

    const preservedPath = prev?.cvcapPath || ds?.cvcapPath || null;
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
