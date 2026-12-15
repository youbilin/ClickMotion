import test from 'node:test';
import assert from 'node:assert/strict';
import { composeTimeline, captureStageFrames } from '../apps/motion-engine/src/render/master-renderer.mjs';
import { auditGeometry } from '../apps/motion-engine/src/render/geometry-audit.mjs';

const benchmark = {
  title: 'Encoding throughput', unit: 'MB/s', baselineValue: 5, baselineLabel: 'Reference',
  series: [
    { id: 'a', label: 'Reference', value: 5, muted: true },
    { id: 'b', label: 'Parallel', value: 55, accent: true, badge: '11×' },
    { id: 'c', label: 'Peak', value: 100 },
  ],
};
const sequence = {
  title: 'Capture pipeline', timeRangeMs: [0, 100],
  lanes: [{ id: 'wgc', label: 'WGC Thread' }, { id: 'pool', label: 'Rayon', accent: true }, { id: 'disk', label: 'I/O' }],
  events: [
    { atMs: 0, durationMs: 8, lane: 'wgc', kind: 'block', label: 'Acquire DirtyRegions' },
    { atMs: 8, durationMs: 2, fromLane: 'wgc', toLane: 'pool', kind: 'packet', label: 'BGRA Tiles' },
    { atMs: 10, durationMs: 22, lane: 'pool', kind: 'block', label: 'Parallel Filter + Zstd', highlight: true },
    { atMs: 32, durationMs: 16, fromLane: 'pool', toLane: 'disk', kind: 'packet', label: 'Send' },
  ],
};
const scene = (id, primitive, props) => ({ id, primitive, props, durationMs: 2000 });

test('data scenes reject invalid scales, zero divisors and unresolved lanes before rendering', () => {
  const build = (type, props) => composeTimeline({ script: { segments: [scene('invalid', type, props)] } });
  assert.throws(() => build('benchmark-motion', { ...benchmark, baselineValue: 0 }), /positive baseline/);
  assert.throws(() => build('benchmark-motion', { ...benchmark, scale: 'log',
    series: [{ id: 'x', label: 'Zero', value: 0 }] }), /log scales/);
  assert.throws(() => build('sequence-lane', { ...sequence, lanes: sequence.lanes.slice(1) }), /unknown lane/);
  assert.throws(() => build('sequence-lane', { ...sequence, timeRangeMs: [0, 10] }), /outside/);
});

test('benchmark variants and packet lanes render, rewind identically and clear the geometry audit', async () => {
  const segments = ['bar', 'line', 'speedup-ruler'].map((chartType) =>
    scene(chartType, 'benchmark-motion', { ...benchmark, chartType, scale: chartType === 'bar' ? 'linear' : 'log' }));
  segments.push(scene('lanes', 'sequence-lane', sequence));
  const { timeline } = composeTimeline({ script: { segments }, resolution: '720p' });
  const timestampsMs = timeline.segments.flatMap(({ startMs }) => [startMs + 120, startMs + 1800, startMs + 120]);
  const { frames, pageErrors, failedUrls } = await captureStageFrames({ timeline, timestampsMs });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(failedUrls, []);
  for (let i = 0; i < timestampsMs.length; i += 3) {
    assert.ok(frames[i + 1].png.length > 5000);
    assert.ok(!frames[i].png.equals(frames[i + 1].png));
    assert.ok(frames[i].png.equals(frames[i + 2].png));
  }
  const { geometryAudit } = await auditGeometry(timeline, null, { generateContactSheet: false });
  assert.deepEqual(geometryAudit.errors, []);
});
