import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import { PRIMITIVES } from '../apps/motion-engine/src/script/choreography.mjs';
import { workerPlan } from '../apps/motion-engine/src/render/video-renderer.mjs';
import { benchmark, casesFor, compareFrames, shots, timings } from '../scripts/benchmark-motion.mjs';
import { treeSample } from '../scripts/motion-memory.mjs';

test('worker plan limits cold work by available memory, physical cores, requested cap and cache misses', () => {
  const uhd = { width: 3840, height: 2160 };
  const hd = { width: 1280, height: 720 };
  const host = { cores: 14, availableBytes: 4 * 2 ** 30 };
  assert.equal(workerPlan(uhd, 12, 8, host).concurrency, 1);
  assert.equal(workerPlan(uhd, 1, 8, host).threadsPerWorker, 4);
  assert.equal(workerPlan(uhd, 0, 8, host).threadsPerWorker, 0);
  assert.equal(workerPlan(uhd, 1, 8, { ...host, cores: 2 }).threadsPerWorker, 2);
  assert.equal(workerPlan(uhd, 12, 8, { ...host, availableBytes: 0 }).concurrency, 1);
  assert.equal(workerPlan(uhd, 0, 8, host).concurrency, 0);
  assert.ok(workerPlan(hd, 12, 8, host).concurrency > 1);
  assert.equal(workerPlan(hd, 12, 2, host).concurrency, 2);
  assert.equal(workerPlan(hd, 12, 8, { ...host, cores: 3 }).concurrency, 3);
  const large = { ...host, availableBytes: 48 * 2 ** 30 };
  assert.equal(workerPlan(uhd, 12, undefined, large).concurrency, 8);
  assert.equal(workerPlan(uhd, 3, 8, large).concurrency, 3);
  for (const n of [0, -1, 1.5, '2', true, null, NaN, 9]) assert.throws(() => workerPlan(hd, 1, n, host), /maxWorkers/);
});

test('motion benchmark covers all seven primitives with independent repeated shots and bounded options', () => {
  const configs = casesFor(['--matrix']);
  for (const [field, values] of Object.entries({ resolution: ['720p', '1080p', '4k'], fps: [30, 60],
    driver: ['cdp', 'seek'], workers: [1, 2], format: ['jpeg', 'png'], grain: [0, 0.025] })) {
    assert.deepEqual(new Set(configs.map((cfg) => cfg[field])), new Set(values));
  }
  const [config] = casesFor(['--cycles', '10', '--shot-ms', '900', '--resolution', '4k']);
  const segments = shots(config);
  assert.deepEqual(new Set(segments.map((s) => s.primitive)), new Set(PRIMITIVES));
  assert.equal(new Set(segments.map((s) => s.id)).size, 70);
  assert.notEqual(segments[0].props, segments[7].props);
  for (const args of [['--no'], ['--fps', '27'], ['--workers', '0'], ['--grain', 'NaN'],
    ['--cycles', '100', '--shot-ms', '60000'], ['--format', 'raw'], ['--shot-ms', '799']]) {
    assert.throws(() => casesFor(args));
  }
});

test('motion metrics use nearest-rank P95, reject stale edits and detect leaks outside an edited shot', () => {
  assert.deepEqual(timings(Array.from({ length: 20 }, (_, i) => 20 - i)), { mean: 10.5, p95: 19 });
  assert.equal(timings([]), null);
  const edit = { start: 1, end: 3 };
  assert.equal(compareFrames('1234', '1234'), 0);
  assert.equal(compareFrames('1234', '1ab4', edit), 2);
  assert.throws(() => compareFrames('1234', '1234', edit), /did not reach/);
  assert.throws(() => compareFrames('1234', '1abc', edit), /at frame 3/);
  assert.throws(() => compareFrames('1234', 'a234'), /at frame 0/);
});

test('RSS sampling includes nested browser and encoder processes and excludes the sampler and unrelated apps', () => {
  const row = (pid, parent, name, bytes) => ({ pid, parent, name, bytes });
  const rows = [row(100, 1, 'node', 10), row(101, 100, 'powershell.exe', 100), row(102, 101, 'helper', 200),
    row(103, 100, 'chrome-headless-shell.exe', 24), row(104, 103, 'utility', 5), row(105, 100, 'ffmpeg.exe', 7),
    row(106, 1, 'chrome', 60), row(107, 100, 'custom-encoder', 2)];
  assert.deepEqual(treeSample(rows.reverse(), 100, 101, 'custom-encoder'), { total: 48, node: 10, browser: 29, ffmpeg: 9 });
});

test('benchmark smoke decodes cold, warm and edited outputs without timing thresholds', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-benchmark-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  await assert.rejects(handleToolCall('render_master', { workspaceDir: dir, timeline: {}, maxWorkers: 0 }), /maxWorkers/);
  assert.deepEqual(fs.readdirSync(dir), []);
  const [smoke] = casesFor(['--smoke']);
  const report = await benchmark([smoke, { ...smoke, workers: 1 }], dir);
  const [cold, warm, edit] = report.cases[0].runs;
  assert.deepEqual([cold.frames, warm.frames, edit.frames], [32, 32, 32]);
  assert.deepEqual([cold.hits, warm.hits, edit.hits], [0, 7, 6]);
  assert.equal(cold.decodedSha256, warm.decodedSha256);
  assert.equal(cold.shotHashes.length, 7);
  assert.equal(warm.captureMs, null);
  assert.equal(warm.workers, 0);
  assert.equal(edit.shotHashes.length, 1);
  assert.ok(edit.changedFrames > 0);
  assert.ok(cold.samples > 0 && cold.peakRssBytes.total > 0);
  assert.equal(report.cases[1].runs[0].workers, 1);
  assert.equal(report.cases[1].comparison.identical, true);
});
