import { blurRegion } from '../apps/capture-studio/ui/src/renderer/blur.js';
import { createMotionSampler, framePoint, nextOutputStepMs } from '../apps/capture-studio/ui/src/renderer/motion.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clusterEventsToZooms } from '../packages/cvcap/src/cursor.js';
import { defaultEditRecipe, normalizeEditRecipe } from '../packages/cvcap/src/schema.js';

const fixture = JSON.parse(readFileSync(new URL('../packages/cvcap/fixtures/focus.json', import.meta.url)));

test('CVCap JS and Rust share dwell, dead zone, bbox and intra-zoom focus timing', () => {
  assert.deepEqual(clusterEventsToZooms(fixture.events, fixture.durationMs), fixture.zooms);
  assert.deepEqual(clusterEventsToZooms(fixture.events, 1399), []);
  const [tail] = clusterEventsToZooms([{ t: 4999, kind: 'click', nx: 1, ny: 0 }], 5000);
  assert.equal(tail.endMs - tail.startMs, 1400);
});

test('V2 edit defaults stay intact and V3 optional fields survive normalization', () => {
  const old = defaultEditRecipe();
  assert.deepEqual(normalizeEditRecipe(old), old);
  const recipe = { ...old, ...fixture.settings, zooms: fixture.zooms,
    cursor: { ...old.cursor, springOmega: 21, springZeta: 0.91, velocityTilt: false } };
  assert.deepEqual(normalizeEditRecipe(recipe), recipe);
});

test('Spring camera and cursor agree with Rust after arbitrary seeks and FPS changes', () => {
  const recipe = { ...defaultEditRecipe(), zooms: fixture.zooms };
  const cursorAt = (t) => ({ nx: t < 3000 ? 0.2 : 0.8, ny: 0.4, visible: true, down: t >= 3000 && t < 3200 });
  const expected = createMotionSampler(recipe, cursorAt)(3100);
  assert.ok(Math.abs(expected.fx - 0.5770931024460699) < 1e-10);
  assert.ok(Math.abs(expected.fy - 0.4229068975539298) < 1e-10);
  assert.ok(Math.abs(expected.cursor.nx - 0.6355654160688045) < 1e-10);
  assert.ok(Math.abs(expected.press - 0.8010057939467536) < 1e-10);
  for (const fps of [30, 60, 120]) {
    const sample = createMotionSampler(recipe, cursorAt);
    for (let i = 0; i < fps * 6; i++) {
      const pose = sample(i * 1000 / fps);
      const half = 0.5 / pose.scale;
      assert.ok(pose.fx >= half && pose.fx <= 1 - half && pose.fy >= half && pose.fy <= 1 - half);
    }
    assert.deepEqual(sample(3100), expected);
    assert.equal(sample(2500).cursor.visible, false);
    assert.deepEqual(sample(3100), expected);
    assert.equal(sample(0).scale, 1);
  }
});

test('Magnified selections use source coordinates and playback consumes remaining wall time', () => {
  const view = { x: 10, y: 20, w: 100, h: 100, fx: 0.75, fy: 0.25, scale: 2 };
  assert.deepEqual(framePoint(view, 10, 120), { nx: 0.5, ny: 0.5 });
  assert.deepEqual(framePoint(view, 110, 20), { nx: 1, ny: 0 });
  const recipe = {
    cuts: [{ startMs: 200, endMs: 350 }, { startMs: 150, endMs: 250 }],
    speedRamps: [{ startMs: 100, endMs: 400, rate: 2 }, { startMs: 400, endMs: 500, rate: 0.5 }],
  };
  assert.equal(nextOutputStepMs(recipe, 90, 35), 350);
  assert.equal(nextOutputStepMs(recipe, 90, 160), 450);
  assert.equal(nextOutputStepMs(recipe, 210, 235), 510);
});

test('Canvas Gaussian smooths edges symmetrically and preserves alpha', () => {
  const pixels = new Uint8ClampedArray(100 * 4);
  pixels.fill(255, 50 * 4);
  blurRegion(pixels, 100, 1);
  assert.ok(pixels[49 * 4] > 80 && pixels[49 * 4] < 128);
  assert.equal(pixels[49 * 4] + pixels[50 * 4], 255);
  assert.equal(pixels[49 * 4 + 3], 0);
  assert.equal(pixels[50 * 4 + 3], 255);
});

test('Desktop preview commands are registered and allowed on the main window', () => {
  const read = (file) => readFileSync(new URL('../apps/capture-studio/src-tauri/' + file, import.meta.url), 'utf8');
  const permissions = JSON.parse(read('capabilities/main.json')).permissions;
  for (const [module, name] of [
    ['gpu::preview', 'capture_preview_frame'], ['gpu::preview', 'capture_close_preview'],
    ['gpu::preview', 'capture_read_ffv1_frame'],
    ['portrait', 'capture_portrait_status'], ['portrait', 'capture_download_portrait_model'],
  ]) {
    assert.ok(read('build.rs').includes('"' + name + '"'));
    assert.ok(read('src/lib.rs').includes(module + '::' + name));
    assert.ok(permissions.includes('allow-' + name.replaceAll('_', '-')));
  }
});
