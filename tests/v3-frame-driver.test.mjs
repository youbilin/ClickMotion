import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  CdpBeginFrameDriver, FrameDriverError, launchFrameBrowser, withFrameDriver,
} from '../apps/motion-engine/src/render/frame-driver.mjs';
import { composeTimeline } from '../apps/motion-engine/src/render/master-renderer.mjs';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';

test('auto retries only driver failures and respects explicit choices and cancellation', async () => {
  const calls = [];
  const render = async (frameDriver) => {
    calls.push(frameDriver);
    if (frameDriver === 'cdp') throw new FrameDriverError('Unavailable');
    return { frameDriver };
  };
  assert.deepEqual(await withFrameDriver('auto', render), { frameDriver: 'seek', frameDriverFallback: 'Unavailable' });
  assert.deepEqual(calls, ['cdp', 'seek']);
  assert.deepEqual(await withFrameDriver('seek', render), { frameDriver: 'seek' });
  await assert.rejects(withFrameDriver('cdp', render), FrameDriverError);
  await assert.rejects(withFrameDriver('unknown', render), /CLICKMOTION_FRAME_DRIVER/);
  await assert.rejects(withFrameDriver('auto', async (mode) => {
    calls.push(mode);
    throw new Error('Invalid scene');
  }), /Invalid scene/);
  const stop = new AbortController();
  await assert.rejects(withFrameDriver('auto', async (mode) => {
    calls.push(mode);
    stop.abort();
    throw new FrameDriverError('Compositor closed');
  }, stop.signal), { name: 'AbortError' });
  assert.deepEqual(calls, ['cdp', 'seek', 'seek', 'cdp', 'cdp', 'cdp']);
});

test('CDP keeps fractional frame intervals after warmup and fails on missing pixels', async () => {
  const calls = [];
  const session = {
    async send(command, params) {
      assert.equal(command, 'HeadlessExperimental.beginFrame');
      calls.push(params);
      return [2, 3, 4].includes(calls.length) ? { screenshotData: 'AQID' } : {};
    },
  };
  const driver = new CdpBeginFrameDriver();
  driver.page = { context: () => ({ newCDPSession: async () => session }), evaluate: async () => {} };
  await driver.prepare(60);
  const screenshot = { format: 'jpeg', quality: 95 };
  assert.deepEqual(await driver.captureFrameAt(1000, screenshot), Buffer.from([1, 2, 3]));
  await driver.captureFrameAt(61 * 1000 / 60, screenshot);
  assert.ok(Math.abs(calls[3].frameTimeTicks - calls[2].frameTimeTicks - 1000 / 60) < 1e-9);
  assert.equal(calls[3].interval, 1000 / 60);
  assert.deepEqual(calls[3].screenshot, screenshot);
  await assert.rejects(driver.captureFrameAt(1100, screenshot), /no screenshot/);
  session.send = async () => { throw new Error('Protocol error'); };
  await assert.rejects(driver.captureFrameAt(1200, screenshot), FrameDriverError);
});

test('exact provider boundaries activate only the new caption and word', async t => {
  const host = await startStageHost();
  t.after(() => host.close());
  const browser = await launchFrameBrowser('cdp');
  t.after(() => browser.close());
  const driver = new CdpBeginFrameDriver(browser);
  const { timeline } = composeTimeline({
    script: { segments: [{ id: 'sample', durationMs: 4800, primitive: 'editorial-statement', props: { statement: 'Voice' } }] },
    resolution: '720p', fps: 25,
  });
  timeline.captions = [
    { startMs: 80, endMs: 2080, words: [{ word: '配音', startMs: 80, endMs: 2080 }] },
    { startMs: 2080, endMs: 3200, words: [{ word: '点击', startMs: 2080, endMs: 2720 },
      { word: 'API', startMs: 2720, endMs: 3200, emphasis: true }] },
  ];
  await driver.init(host.stageUrl, timeline, { width: timeline.width, height: timeline.height });
  for (const [ms, expected] of [[2040, ['配音']], [2080, ['点击']], [2720, ['API']], [3200, []]]) {
    await driver.captureFrameAt(ms, { format: 'png' });
    assert.deepEqual(await driver.page.locator('.caption-word.active').allTextContents(), expected);
  }
});

test('two fresh Headless Shell processes produce matching ordered stage frames at 60 fps', async (t) => {
  const host = await startStageHost();
  t.after(() => host.close());
  const { timeline } = composeTimeline({
    script: { segments: [{ id: 'test', durationMs: 1000, primitive: 'editorial-statement',
      props: { statement: 'Motion' } }] },
    fps: 60, resolution: '720p',
  });
  const { width, height, fps } = timeline;
  async function capture() {
    const browser = await launchFrameBrowser('cdp');
    const driver = new CdpBeginFrameDriver(browser);
    try {
      await driver.init(host.stageUrl, timeline, { width, height });
      const hashes = [];
      for (let frame = 0; frame < fps; frame++) {
        const png = await driver.captureFrameAt(frame * 1000 / fps, { format: 'png' });
        assert.equal(png.readUInt32BE(16), width);
        assert.equal(png.readUInt32BE(20), height);
        hashes.push(createHash('sha256').update(png).digest('hex'));
      }
      return hashes;
    } finally {
      await driver.close().catch(() => {});
      await browser.close();
    }
  }
  const first = await capture();
  assert.ok(new Set(first.slice(0, 24)).size >= 20, 'animation should advance');
  assert.equal(first[45], first[59], 'the settled pose must remain still');
  assert.deepEqual(await capture(), first);
});
