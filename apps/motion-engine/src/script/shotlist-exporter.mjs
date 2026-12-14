import { SHOTLIST_SCHEMA, validateShotlist } from '../../../../packages/cvcap/index.js';

/**
 * Extracts all desktop-capture segments from `script.json` into a validated
 * `clickvideo.shotlist/1` task list for ClickCapture.
 */
export function exportShotlistFromScript(script, { outputDir = './captures' } = {}) {
  const segments = Array.isArray(script?.segments) ? script.segments : [];
  const shots = [];

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const ds = seg.desktopShot;
    if (!ds && seg.sourceKind !== 'desktop-capture') continue;

    const shotId = String(ds?.shotId || `shot_${String(shots.length + 1).padStart(2, '0')}`);
    const steps = Array.isArray(ds?.steps) && ds.steps.length
      ? ds.steps.slice(0, 4).map((s) => String(s).trim()).filter(Boolean)
      : [String(ds?.title || seg.id || '执行桌面操作')];

    shots.push({
      shotId,
      title: String(ds?.title || seg.id || `Desktop Shot ${shots.length + 1}`).trim(),
      appHint: String(ds?.appHint || 'Desktop App').trim(),
      captureMode: ['window', 'region', 'display'].includes(ds?.captureMode) ? ds.captureMode : 'window',
      durationTargetSec: Math.max(2, Math.round((Number(ds?.durationTargetSec) || (seg.durationMs / 1000)) * 10) / 10),
      steps,
      expectedEndState: String(ds?.expectedEndState || '画面保持清晰最终状态 1 秒以上').trim(),
      teleprompter: ds?.teleprompter ?? (seg.narration || null),
      status: 'pending',
      cvcapPath: ds?.cvcapPath || null,
    });
  }

  const shotlist = {
    schema: SHOTLIST_SCHEMA,
    projectId: String(script?.projectId || 'proj_motion'),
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
