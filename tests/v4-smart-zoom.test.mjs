import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSmartZooms, recalculateSmartZoomsWithProtection } from '../apps/capture-studio/ui/src/renderer/smart-zoom.js';
import { createMotionSampler } from '../apps/capture-studio/ui/src/renderer/motion.js';
import { defaultEditRecipe } from '../packages/cvcap/src/schema.js';

const idleCursor = () => ({ nx: 0.5, ny: 0.5, visible: true, down: false });

test('Z1: Same-region pauses (1.8s–4.2s) stay stably zoomed without dropping to 1.0x', () => {
  for (const gapMs of [1799, 1800, 2000, 2400, 4200]) {
    const events = [
      { t: 1000, kind: 'click', nx: 0.48, ny: 0.5 },
      { t: 1000 + gapMs, kind: 'click', nx: 0.50, ny: 0.5 },
    ];
    const zooms = planSmartZooms(events, 10_000);
    assert.equal(zooms.length, 1, `expected 1 stable zoom for gap ${gapMs}ms`);

    const sampler = createMotionSampler({ ...defaultEditRecipe(), zooms }, idleCursor);
    let minScale = Infinity;
    let maxScale = 0;
    for (let t = 1600; t <= 1000 + gapMs; t += 20) {
      const { scale } = sampler(t);
      if (scale < minScale) minScale = scale;
      if (scale > maxScale) maxScale = scale;
    }
    assert.ok(
      maxScale - minScale <= 0.02,
      `gap ${gapMs}ms scale drift ${(maxScale - minScale).toFixed(4)} exceeded 0.02x (min=${minScale.toFixed(4)}, max=${maxScale.toFixed(4)})`,
    );
    assert.ok(minScale >= 1.63, `gap ${gapMs}ms dropped too low: ${minScale}`);
  }

  // Pause > 5s exits cleanly into two separate zooms
  const longPauseEvents = [
    { t: 1000, kind: 'click', nx: 0.48, ny: 0.5 },
    { t: 6200, kind: 'click', nx: 0.50, ny: 0.5 },
  ];
  const longZooms = planSmartZooms(longPauseEvents, 10_000);
  assert.equal(longZooms.length, 2);
});

test('Z4: Cross-region click enters viewport >= 150ms before click via lookahead pan', () => {
  const events = [
    { t: 1000, kind: 'click', nx: 0.25, ny: 0.5 },
    { t: 2000, kind: 'click', nx: 0.85, ny: 0.5 },
  ];
  const zooms = planSmartZooms(events, 6000);
  assert.equal(zooms.length, 1);
  assert.ok(zooms[0].focusPoints?.length === 1);
  assert.ok(zooms[0].focusPoints[0].t < 2000, 'lookahead focusPoint must precede click');

  const sampler = createMotionSampler({ ...defaultEditRecipe(), zooms }, idleCursor);
  let firstVisibleMs = null;
  for (let t = 1000; t <= 2500; t += 5) {
    const pose = sampler(t);
    const rightEdge = pose.fx + 0.5 / pose.scale;
    if (rightEdge >= 0.85) {
      firstVisibleMs = t;
      break;
    }
  }
  assert.ok(firstVisibleMs !== null, 'target 0.85 never entered viewport');
  assert.ok(
    2000 - firstVisibleMs >= 150,
    `expected target visible >= 150ms before click, got ${2000 - firstVisibleMs}ms (firstVisibleMs=${firstVisibleMs})`,
  );
});

test('Z5 & Z6: Fast scroll is ignored and password targets never trigger auto-zoom', () => {
  const events = [
    { t: 500, kind: 'scroll', nx: 0.5, ny: 0.5 },
    { t: 700, kind: 'scroll', nx: 0.5, ny: 0.8 },
    { t: 1200, kind: 'click', nx: 0.4, ny: 0.4, target: { isPassword: true } },
    { t: 1500, kind: 'typing-burst', nx: 0.4, ny: 0.4, target: { isPassword: true } },
  ];
  const zooms = planSmartZooms(events, 5000);
  assert.deepEqual(zooms, []);
});

test('Z8: Recalculate preserves locked/manual zooms and respects deleted suppressedRanges', () => {
  const events = [
    { t: 1000, kind: 'click', nx: 0.2, ny: 0.2 },
    { t: 7000, kind: 'click', nx: 0.8, ny: 0.8 },
    { t: 13000, kind: 'click', nx: 0.5, ny: 0.5 },
  ];
  const existing = [
    { id: 'manual-1', startMs: 800, endMs: 2600, fx: 0.3, fy: 0.3, scale: 2.0, source: 'manual', locked: true },
    { id: 'old-auto', startMs: 6500, endMs: 8500, fx: 0.8, fy: 0.8, scale: 1.65, source: 'auto' },
  ];
  const suppressedRanges = [{ startMs: 6500, endMs: 8600 }];

  const result = recalculateSmartZoomsWithProtection(events, 16_000, existing, { suppressedRanges });
  assert.equal(result.length, 2);
  assert.equal(result[0].id, 'manual-1');
  assert.equal(result[0].scale, 2.0);
  // Second event (7000ms) was suppressed; third event (13000ms) was regenerated
  assert.ok(result[1].startMs >= 12_000 && result[1].source === 'auto');
});
