import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import { PRIMITIVES } from '../apps/motion-engine/src/script/choreography.mjs';
import { launchFrameBrowser } from '../apps/motion-engine/src/render/frame-driver.mjs';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';
import { workerPlan } from '../apps/motion-engine/src/render/video-renderer.mjs';
import { benchmark, casesFor, compareFrames, shots, timings } from '../scripts/benchmark-motion.mjs';
import { treeSample } from '../scripts/motion-memory.mjs';
import { profileMotionSource, writeMotionSource } from '../scripts/motion-source.mjs';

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
  assert.equal(shots(casesFor(['--source', 'dynamic'])[0]).length, 7);
  assert.deepEqual(shots(casesFor(['--source', 'screen', '--cycles', '2'])[0]).map((s) => s.id), ['screen-0', 'screen-1']);
  assert.throws(() => casesFor(['--source', 'invalid']));
  for (const args of [['--no'], ['--fps', '27'], ['--workers', '0'], ['--grain', 'NaN'],
    ['--cycles', '100', '--shot-ms', '60000'], ['--format', 'raw'], ['--shot-ms', '799']]) {
    assert.throws(() => casesFor(args));
  }
});

test('moving screen uploads only changed pixels, refreshes after a failed write and keeps cursor timing on seek', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-screen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const { stats } = await writeMotionSource(dir, { width: 656, height: 370, fps: 30, shotMs: 900 });
  assert.ok(stats.keyframes > 1 && stats.deltas > 1 && stats.skips > 1);
  const profile = await profileMotionSource(dir);
  assert.equal(profile.full.bytes, stats.width * stats.height * 4 * 27);
  assert.ok(profile.partial.bytes < profile.full.bytes);
  assert.equal(profile.partial.skips, stats.skips);
  const host = await startStageHost({ cvcapMounts: { demo: dir } });
  t.after(() => host.close());
  const browser = await launchFrameBrowser('cdp');
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(host.stageUrl);
  const result = await page.evaluate(async () => {
    const { openCvcapFromBaseUrl } = await import('/packages/cvcap/browser.js');
    const { createSourceSurface, mount } = await import('/apps/motion-engine/src/primitives/cvcap-cinema-stage.js');
    const cvcapUrl = '/cvcap/demo';
    const reader = await openCvcapFromBaseUrl(cvcapUrl, { cacheFrames: 4 });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const sizes = [];
    let releases = 0;
    let fail = false;
    const upload = createSourceSurface({ manifest: reader.manifest, async getFrameUpdateAt(time, base) {
      const update = await reader.getFrameUpdateAt(time, base);
      sizes.push(update.data.byteLength);
      return { ...update, release() { releases++; update.release(); } };
    } }, canvas);
    const write = ctx.putImageData.bind(ctx);
    ctx.putImageData = (...args) => {
      write(...args);
      if (fail) throw new Error('Interrupted surface');
    };
    for (const time of [0, 0, 33, 200, 267, 400, 567, 800, 367, 100, 767]) {
      await upload(time);
      const frame = await reader.getFrameAt(time);
      const bytes = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!bytes.every((v, i) => v === frame.data[i])) throw new Error('Pixel mismatch at ' + time);
    }
    fail = true;
    await upload(867).then(() => { throw new Error('Write should fail'); }, (error) => {
      if (error.message !== 'Interrupted surface') throw error;
    });
    fail = false;
    await upload(767);
    await reader.close();

    // A doubled playback rate must move the cursor and click ripple along with
    // the pixels. Disable the separate, local-time zoom for this comparison.
    async function poses(playbackRate, times) {
      const root = document.createElement('div');
      const stage = await mount(root, { props: { cvcapUrl, playbackRate, zoomWindow: { startMs: 2000, endMs: 3000 } } },
        { width: 656, height: 450 });
      const images = [];
      for (const time of times) {
        await stage.render(time);
        images.push(root.querySelector('canvas').toDataURL());
      }
      stage.destroy();
      return images;
    }
    const normal = await poses(1, [0, 100, 300, 800, 300]);
    const fast = await poses(2, [0, 50, 150, 400, 150]);
    return { sizes, releases, moved: normal[0] !== normal[1], rewound: normal[2] === normal[4],
      aligned: normal.every((frame, i) => frame === fast[i]) };
  });
  const full = stats.width * stats.height * 4;
  assert.equal(result.sizes.length, 12);
  assert.equal(result.releases, result.sizes.length);
  assert.deepEqual(result.sizes.slice(0, 2), [full, 0]);
  assert.ok(result.sizes[2] > 0 && result.sizes[2] < full);
  assert.equal(result.sizes.at(-1), full);
  assert.ok(result.moved && result.rewound && result.aligned);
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
  const report = await benchmark([smoke, { ...smoke, workers: 1 }, { ...smoke, source: 'screen', fps: 10 }], dir);
  const [cold, warm, edit] = report.cases[0].runs;
  assert.deepEqual([cold.frames, warm.frames, edit.frames], [32, 32, 32]);
  assert.deepEqual([cold.hits, warm.hits, edit.hits], [0, 7, 6]);
  assert.deepEqual([cold.audioCacheHit, warm.audioCacheHit, edit.audioCacheHit], [false, true, true]);
  assert.equal(cold.decodedSha256, warm.decodedSha256);
  assert.equal(cold.shotHashes.length, 7);
  assert.equal(warm.captureMs, null);
  assert.equal(warm.workers, 0);
  assert.equal(edit.shotHashes.length, 1);
  assert.ok(edit.changedFrames > 0);
  assert.ok(cold.samples > 0 && cold.peakRssBytes.total > 0);
  assert.equal(report.cases[1].runs[0].workers, 1);
  assert.equal(report.cases[1].comparison.identical, true);
  const moving = report.cases[2];
  assert.equal(moving.sourceStats.width, 1280);
  assert.deepEqual(moving.runs.map((r) => r.captured), [9, 0, 9]);
  assert.ok(moving.runs[2].changedFrames > 0);
});
