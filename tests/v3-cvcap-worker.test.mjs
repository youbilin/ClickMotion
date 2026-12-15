import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launchBrowser } from '../apps/motion-engine/src/render/browser.mjs';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';
import { CvcapWriter, openCvcapFromBuffers } from '../packages/cvcap/index.js';
import { installCvcapDecodeWorker } from '../packages/cvcap/src/cvcap-decode.worker.js';

class InlineDecodeWorker {
  constructor({ failInit = false, crashOnFrame = false } = {}) {
    this.listeners = new Map();
    this.terminated = false;
    this.chunkBytesSent = 0;
    this.failInit = failInit;
    this.crashOnFrame = crashOnFrame;
    this.scopeListeners = new Map();
    this.scope = {
      addEventListener: (type, listener) => this.scopeListeners.set(type, listener),
      removeEventListener: (type) => this.scopeListeners.delete(type),
      postMessage: (message, transfer) => {
        const data = structuredClone(message, { transfer });
        queueMicrotask(() => this.dispatch('message', { data }));
      },
      close: () => {},
    };
    this.disposeRuntime = installCvcapDecodeWorker(this.scope);
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }

  dispatch(type, event) {
    for (const listener of this.listeners.get(type) || []) listener(event);
  }

  postMessage(message, transfer) {
    if (this.terminated) throw new Error('Worker is terminated.');
    const data = structuredClone(message, { transfer });
    if (data.type === 'chunk') this.chunkBytesSent += data.buffer.byteLength;
    if (data.type === 'init' && this.failInit) {
      queueMicrotask(() => this.dispatch('message', {
        data: { type: 'init-error', error: { message: 'test init failure' } },
      }));
      return;
    }
    if (data.type === 'get-frame' && this.crashOnFrame) {
      this.dispatch('error', { message: 'test runtime failure' });
      return;
    }
    queueMicrotask(() => this.scopeListeners.get('message')?.({ data }));
  }

  terminate() {
    this.terminated = true;
    this.disposeRuntime?.();
  }
}

async function makePackage(encoding = 'cvf-tile-qoi') {
  const root = mkdtempSync(join(tmpdir(), 'cvcap-worker-'));
  const pkgDir = join(root, 'sample.cvcap');
  const width = 80;
  const height = 48;
  const first = new Uint8Array(width * height * 4);
  for (let i = 0; i < first.length; i += 4) {
    first[i] = (i / 4) & 255;
    first[i + 1] = 70;
    first[i + 2] = 190;
    first[i + 3] = 255;
  }
  const second = new Uint8Array(first);
  second[(17 * width + 29) * 4 + 1] ^= 0xff;
  const third = Uint8Array.from(first, (value, index) => index % 4 === 3 ? 255 : 255 - value);
  const fourth = new Uint8Array(third);
  fourth[(21 * width + 31) * 4 + 2] ^= 0xff;
  const writer = new CvcapWriter(pkgDir, {
    id: 'worker_fixture', width, height, nominalFps: 30, encoding, tileSize: 32,
    keyframeIntervalMs: 250,
  });
  await writer.writeFrame(0, first);
  await writer.writeFrame(33, second);
  await writer.writeFrame(300, third);
  await writer.writeFrame(333, fourth);
  await writer.writeFrame(366, fourth);
  await writer.finish({ durationMs: 400 });

  return {
    root,
    pkgDir,
    first,
    expected: fourth,
    options: {
      manifest: readFileSync(join(pkgDir, 'manifest.json'), 'utf8'),
      framesIdx: readFileSync(join(pkgDir, 'screen', 'frames.idx')),
      screenCvf: readFileSync(join(pkgDir, 'screen', 'screen.cvf')),
    },
  };
}

test('V3 browser reader restores frames in a module-worker session and transfers only requested chunks', async () => {
  const fixture = await makePackage();
  let worker;
  try {
    const reader = openCvcapFromBuffers({
      ...fixture.options,
      workerFactory: () => (worker = new InlineDecodeWorker()),
    });
    const [frame, skip] = await Promise.all([reader.getFrameAt(333), reader.getFrameAt(370)]);
    assert.deepEqual(frame.data, fixture.expected);
    assert.deepEqual(skip.data, fixture.expected);
    assert.equal(skip.frameIndex, 4);
    assert.equal(skip.requestedMs, 370);
    assert.ok(worker.chunkBytesSent > 0);
    assert.ok(worker.chunkBytesSent < fixture.options.screenCvf.length);
    const transferred = worker.chunkBytesSent;
    frame.data.fill(0);
    assert.deepEqual((await reader.getFrameAt(333)).data, fixture.expected);
    assert.equal(worker.chunkBytesSent, transferred);
    assert.deepEqual((await reader.getFrameAt(0)).data, fixture.first);
    await reader.close();
    assert.equal(worker.terminated, true);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('V3 browser reader falls back to main-thread decode when worker initialization fails', async () => {
  const fixture = await makePackage();
  try {
    const reader = openCvcapFromBuffers({
      ...fixture.options,
      workerFactory: () => new InlineDecodeWorker({ failInit: true }),
    });
    assert.deepEqual((await reader.getFrameAt(333)).data, fixture.expected);
    await reader.close();
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('V3 browser reader falls back to main-thread decode when worker crashes during a seek', async () => {
  const fixture = await makePackage();
  try {
    const reader = openCvcapFromBuffers({
      ...fixture.options,
      workerFactory: () => new InlineDecodeWorker({ crashOnFrame: true }),
    });
    assert.deepEqual((await reader.getFrameAt(333)).data, fixture.expected);
    await reader.close();
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('V3 close cancels a pending seek without starting a fallback decoder', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const worker = new InlineDecodeWorker();
  const reader = openCvcapFromBuffers({ ...fixture.options, workerFactory: () => worker });
  const seek = reader.getFrameAt(333);
  await reader.close();
  assert.equal(worker.terminated, true);
  await assert.rejects(seek, /closed/);
  await assert.rejects(reader.getFrameAt(0), /closed/);
  assert.equal(worker.chunkBytesSent, 0);
});

test('V3 damaged chunks report a decode error and leave the worker available', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const worker = new InlineDecodeWorker();
  const reader = openCvcapFromBuffers({
    ...fixture.options,
    screenCvf: fixture.options.screenCvf.subarray(0, -1),
    workerFactory: () => worker,
  });
  await assert.rejects(reader.getFrameAt(333), /outside the stream/);
  assert.equal(worker.terminated, false);
  assert.deepEqual((await reader.getFrameAt(0)).data, fixture.first);
  await reader.close();
});

test('V3 built ClickCapture decodes all CVF formats in Chromium workers and releases each on exit', async (t) => {
  const host = await startStageHost({ cvcapMounts: { ui: 'apps/capture-studio/dist-web' } });
  t.after(() => host.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const zstdRequests = [];
  page.on('request', (request) => {
    if (request.url().includes('/zstd-codec-')) zstdRequests.push(request.url());
  });
  // Observe the real worker response so a silent main-thread fallback cannot pass.
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        window.workerResult = null;
        this.addEventListener('error', (event) => { window.workerResult = event.message || 'worker error'; });
        this.addEventListener('message', ({ data }) => {
          if (data.error) window.workerResult = data.error.message;
          if (data.type === 'frame') window.workerResult = Array.from(new Uint8Array(data.frame.data));
        });
      }
    };
  });
  await page.goto(`${host.baseUrl}/cvcap/ui/index.html`);
  for (const codec of ['qoi', 'lz4', 'webp', 'zpng']) {
    const fixture = await makePackage(`cvf-tile-${codec}`);
    t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
    const [worker] = await Promise.all([
      page.waitForEvent('worker'),
      page.locator('input[webkitdirectory]').setInputFiles(fixture.pkgDir),
    ]);
    assert.match(worker.url(), /cvcap-decode\.worker-.*\.js$/);
    await page.waitForFunction(() => window.workerResult != null);
    const result = await page.evaluate(() => window.workerResult);
    assert.ok(Array.isArray(result), `${codec}: ${typeof result === 'string' ? result : 'missing frame'}`);
    assert.equal(Buffer.compare(Buffer.from(result), fixture.first), 0, codec);
    assert.equal(zstdRequests.length > 0, codec === 'zpng');
    await Promise.all([
      worker.waitForEvent('close', { timeout: 5000 }),
      page.getByRole('button', { name: '←' }).click(),
    ]);
  }
});
