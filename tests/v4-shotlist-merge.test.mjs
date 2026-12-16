import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportShotlistFromScript } from '../apps/motion-engine/src/script/shotlist-exporter.mjs';

test('V4-5 shotlist export preserves recorded bindings on re-export, disambiguates duplicates, and supports selective export', () => {
  const script = {
    projectId: 'proj_dayboard',
    title: 'Dayboard V4',
    segments: [
      { id: 's1', durationMs: 6000, desktopShot: { shotId: 'shot_intro', title: 'Intro', steps: ['Open app'] } },
      { id: 's3', durationMs: 20000, desktopShot: { shotId: 'shot_settings', title: 'Settings', steps: ['Toggle reminder'] } },
      // Accidental duplicate shotId from duplicating a segment
      { id: 's3_dup', durationMs: 8000, desktopShot: { shotId: 'shot_settings', title: 'Settings Copy', steps: ['Verify'] } },
    ],
  };

  const existingShotlist = {
    projectId: 'proj_dayboard',
    shots: [
      { shotId: 'shot_intro', status: 'recorded', cvcapPath: './captures/shot_intro.take-1.cvcap' },
      { shotId: 'shot_settings', status: 'recorded', cvcapPath: './captures/shot_settings.take-1.cvcap' },
    ],
  };

  // Full re-export merges existing recorded bindings and disambiguates duplicate shotId
  const merged = exportShotlistFromScript(script, { existingShotlist });
  assert.equal(merged.shots.length, 3);
  assert.equal(merged.shots[0].shotId, 'shot_intro');
  assert.equal(merged.shots[0].status, 'recorded');
  assert.equal(merged.shots[0].cvcapPath, './captures/shot_intro.take-1.cvcap');
  assert.equal(merged.shots[1].shotId, 'shot_settings');
  assert.equal(merged.shots[1].status, 'recorded');
  assert.equal(merged.shots[2].shotId, 'shot_settings_copy_2');
  assert.equal(merged.shots[2].status, 'pending');

  // Selective re-export only emits targeted shot
  const selective = exportShotlistFromScript(script, {
    existingShotlist,
    selectedShotIds: ['shot_settings'],
  });
  assert.equal(selective.shots.length, 1);
  assert.equal(selective.shots[0].shotId, 'shot_settings');
  assert.equal(selective.shots[0].cvcapPath, './captures/shot_settings.take-1.cvcap');
});
