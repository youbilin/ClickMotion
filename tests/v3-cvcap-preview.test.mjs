import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { launchBrowser } from '../apps/motion-engine/src/render/browser.mjs';
import { CvcapWriter } from '../packages/cvcap/index.js';

async function previewFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cvcap-gpu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = join(root, 'preview.cvcap');
  const writer = new CvcapWriter(pkg, {
    id: 'preview', width: 3840, height: 2160, nominalFps: 60, tileSize: 64,
    encoding: 'cvf-tile-qoi', keyframeIntervalMs: 250,
    edit: {
      frame: { padding: 0, radius: 0, shadow: 0 },
      redactions: [{ mode: 'solid', x: 0, y: 0, w: 1, h: 1, startMs: 240, endMs: 270 }],
    },
  });
  // Use solid 3x3 blocks so the 1280x720 output has an exact pixel reference.
  const expected = new Uint32Array(1280 * 720);
  const source = new Uint32Array(3840 * 2160);
  const hash = () => createHash('sha256').update(expected).digest('hex');
  function block(x, y, color) {
    expected[y * 1280 + x] = color;
    for (let row = 0; row < 3; row++) {
      const start = (y * 3 + row) * 3840 + x * 3;
      source.fill(color, start, start + 3);
    }
  }
  const write = (ms) => writer.writeFrame(ms, new Uint8Array(source.buffer));
  source.fill(0xff4c2163);
  expected.fill(source[0]);
  await write(0);
  const first = hash();
  block(3, 5, 0xff2b82aa);
  block(1279, 719, 0xffc12055);
  await write(100);
  await write(200);
  const delta = hash();
  source.fill(0xff36db43);
  expected.fill(source[0]);
  await write(300);
  await writer.finish({ durationMs: 400 });
  const last = hash();
  expected.fill(0xff16110f);
  return { pkg, first, delta, last, redacted: hash() };
}

test('Home and shotlist pass the selected recording resolution to the desktop selector', async (t) => {
  const ui = createRequire(new URL('../apps/capture-studio/ui/package.json', import.meta.url));
  const { preview } = await import(pathToFileURL(ui.resolve('vite')));
  const host = await preview({ root: 'apps/capture-studio/ui', preview: { port: 0 } });
  t.after(() => host.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    window.requests = [];
    window.__TAURI__ = { core: { invoke: async (cmd, args) => {
      if (cmd === 'capture_open_selector') window.requests.push(args);
      if (cmd === 'capture_pick_shotlist_file') {
        const shot = { shotId: 's1', title: 'Test', captureMode: 'region', steps: [], status: 'pending' };
        return { ok: true, loaded: { shotlist: { projectTitle: 'Test', shots: [shot] } } };
      }
      return { ok: true };
    } } };
  });
  await page.goto(host.resolvedUrls.local[0]);
  const click = (name) => page.getByRole('button', { name }).click();
  const native = () => page.getByRole('combobox', { name: '录制分辨率' }).evaluate((el) => {
    el.value = 'native';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('开始录制');
  await click('全屏');
  await native();
  await click('开始录制');
  await click('接单 shotlist.json');
  await native();
  await click('开始本镜');
  assert.deepEqual(await page.evaluate(() => window.requests), [
    { mode: 'window', resolution: 'standard', mic: false, systemAudio: true, shotId: null },
    { mode: 'display', resolution: 'native', mic: false, systemAudio: true, shotId: null },
    { mode: 'region', resolution: 'native', mic: false, systemAudio: true, shotId: 's1' },
  ]);
});

test('V3 isolated Chromium previews 4K shared tiles, restores lost textures and falls back safely', async (t) => {
  const fixture = await previewFixture(t);
  const ui = createRequire(new URL('../apps/capture-studio/ui/package.json', import.meta.url));
  const { preview } = await import(pathToFileURL(ui.resolve('vite')));
  const host = await preview({ root: 'apps/capture-studio/ui', preview: { port: 0 } });
  t.after(() => host.close());
  // Match Chromium's Vulkan SwiftShader pixel tests on headless Linux. The
  // WebGPU adapter alone can submit draws but yield a transparent 2D readback.
  const browser = await launchBrowser({ args: [
    '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader',
    ...(process.platform === 'linux'
      ? ['--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface']
      : []),
  ] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (msg) => {
    if (msg.type() === 'warning' && !msg.text().includes('Simulated upload failure')) t.diagnostic(msg.text());
    if (msg.text().includes('Using Canvas2D preview') && !msg.text().includes('Simulated upload failure')) {
      errors.push(msg.text());
    }
  });
  await page.goto(host.resolvedUrls.local[0]);
  assert.ok(await page.evaluate(() => crossOriginIsolated && typeof SharedArrayBuffer === 'function'));
  await page.evaluate(() => {
    window.writes = [];
    window.presented = 0;
    window.disposed = 0;
    window.readbacks = 0;
    const copy = GPUCommandEncoder.prototype.copyTextureToBuffer;
    GPUCommandEncoder.prototype.copyTextureToBuffer = function (...args) {
      window.readbacks++;
      return copy.apply(this, args);
    };
    const requestDevice = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await requestDevice.apply(this, args);
      window.device = device;
      return device;
    };
    const unconfigure = GPUCanvasContext.prototype.unconfigure;
    GPUCanvasContext.prototype.unconfigure = function () {
      window.disposed++;
      return unconfigure.call(this);
    };
    const write = GPUQueue.prototype.writeTexture;
    GPUQueue.prototype.writeTexture = function (dst, data, layout, size) {
      if (window.failUpload) throw new Error('Simulated upload failure');
      window.writes.push([dst.origin, size, layout.offset, data.byteLength,
        data.buffer instanceof SharedArrayBuffer, data.buffer.byteLength]);
      return write.call(this, dst, data, layout, size);
    };
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (window.blankProbe && this.canvas.width === 1) return;
      const result = drawImage.apply(this, args);
      if (this.canvas.classList.contains('stage-canvas')) window.presented++;
      return result;
    };
  });
  await page.locator('input[webkitdirectory]').setInputFiles(fixture.pkg);
  let count = 0;
  const check = async (time, expected, writes) => {
    if (count) {
      await page.locator('.track-lane').first().evaluate((lane, ms) => {
        const rect = lane.getBoundingClientRect();
        lane.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: rect.left + ms * rect.width / 400 }));
      }, time);
    }
    await page.waitForFunction((target) => window.presented >= target, ++count);
    const result = await page.evaluate(async () => {
      const ctx = document.querySelector('.stage-canvas').getContext('2d');
      const bytes = ctx.getImageData(0, 0, 1280, 720).data;
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return { hash: [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join(''),
        writes: window.writes.splice(0), lost: ctx.isContextLost(), pixel: [...bytes.slice(0, 4)],
        readbacks: window.readbacks };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(result.writes, writes, 'GPU uploads at ' + time);
    assert.equal(result.lost, false);
    assert.equal(result.hash, expected,
      'canvas pixels at ' + time + 'ms, first pixel ' + result.pixel + ', readbacks ' + result.readbacks);
  };
  const bytes = 3840 * 2160 * 4;
  const full = [[[0, 0], [3840, 2160], 0, bytes, true, bytes]];
  await check(0, fixture.first, full);
  await check(120, fixture.delta, [
    [[0, 0], [64, 64], 0, 28672, true, bytes],
    [[3776, 2112], [64, 48], 16384, 28672, true, bytes],
  ]);
  await check(215, fixture.delta, []);
  await check(250, fixture.redacted, []);
  await check(280, fixture.delta, []);
  await check(350, fixture.last, full);
  await check(5, fixture.first, full);
  await page.evaluate(async () => { window.device.destroy(); await window.device.lost; });
  await check(125, fixture.delta, full);
  await page.evaluate(() => { window.failUpload = true; });
  await check(360, fixture.last, []);
  assert.equal(await page.evaluate(() => window.disposed), 2);
  await check(10, fixture.first, []);
  await page.getByRole('button', { name: '←' }).click();

  // A new workbench must start with a clean texture and release it on close.
  await page.evaluate(() => {
    window.failUpload = false;
    window.presented = window.readbacks = 0;
    window.blankProbe = true;
  });
  count = 0;
  await page.locator('input[webkitdirectory]').setInputFiles(fixture.pkg);
  await check(0, fixture.first, full);
  await check(350, fixture.last, full);
  assert.equal(await page.evaluate(() => window.readbacks), 2);
  await page.getByRole('button', { name: '←' }).click();
  await page.waitForFunction(() => window.disposed === 3);
  assert.deepEqual(errors, []);
});
