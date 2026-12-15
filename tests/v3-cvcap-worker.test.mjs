import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launchBrowser } from '../apps/motion-engine/src/render/browser.mjs';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';
import {
  CvcapWriter, decodeIndexRecords, openCvcap, openCvcapFromBaseUrl, openCvcapFromBlob, openCvcapFromBuffers,
} from '../packages/cvcap/index.js';
import { installCvcapDecodeWorker } from '../packages/cvcap/src/cvcap-decode.worker.js';
import { socketSource } from '../packages/cvcap/src/cvf-socket.js';
import { createWasmTileDecoder } from '../packages/cvcap/src/wasm-decoder.js';
import { runCargo } from '../scripts/v2-rust.mjs';

const wasmBytes = () => readFileSync(new URL('../packages/cvcap/dist/cvcap.wasm', import.meta.url));

class InlineDecodeWorker {
  constructor({ failInit = false, crashOnFrame = false, loadDecoder } = {}) {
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
        if (message.type === 'ready') this.backend = message.backend;
        const data = structuredClone(message, { transfer });
        queueMicrotask(() => this.dispatch('message', { data }));
      },
      close: () => {},
    };
    this.disposeRuntime = installCvcapDecodeWorker(this.scope, loadDecoder);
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
    if (data.type === 'init') this.cacheFrames = data.cacheFrames;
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

async function makePackage(encoding = 'cvf-tile-qoi', extraDelta = false) {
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
  fourth[fourth.length - 4] ^= 0xff; // Also cover the partial bottom-right tile.
  const writer = new CvcapWriter(pkgDir, {
    id: 'worker_fixture', width, height, nominalFps: 30, encoding, tileSize: 32,
    keyframeIntervalMs: 250,
  });
  await writer.writeFrame(0, first);
  await writer.writeFrame(33, second);
  await writer.writeFrame(300, third);
  await writer.writeFrame(333, fourth);
  await writer.writeFrame(366, fourth);
  if (extraDelta) {
    const fifth = new Uint8Array(fourth);
    fifth[40 * 4] ^= 0xff;
    fifth[0] ^= 0xff;
    await writer.writeFrame(399, fifth);
  }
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

test('V3 preview updates reconstruct skipped deltas, clipped edges, keyframes and reverse seeks', async (t) => {
  const fixture = await makePackage('cvf-tile-qoi', true);
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  for (const workerFactory of [() => new InlineDecodeWorker(), () => null, () => new InlineDecodeWorker({ failInit: true })]) {
    const reader = openCvcapFromBuffers({ ...fixture.options, workerFactory });
    t.after(() => reader.close());
    const pixels = new Uint8Array(fixture.first.length);
    let base = null;
    for (const [time, bytes] of [
      [0, pixels.length], [33, 4096], [300, pixels.length], [399, 9216], [300, pixels.length],
      [333, 5120], [366, 0], [366, 0], [399, 8192], [0, pixels.length],
    ]) {
      const update = await reader.getFrameUpdateAt(time, base);
      assert.equal(update.data.byteLength, bytes, String(time));
      assert.ok(update.data.buffer instanceof ArrayBuffer);
      for (const { x, y, w, h, offset } of update.regions) {
        for (let row = 0; row < h; row++) {
          const start = offset + row * w * 4;
          pixels.set(update.data.subarray(start, start + w * 4), ((y + row) * update.width + x) * 4);
        }
      }
      base = update.frameIndex;
      update.release();
      assert.deepEqual(pixels, (await reader.getFrameAt(time)).data);
    }
    assert.deepEqual((await reader.getFrameUpdateAt(366, null)).data, fixture.expected);
  }
});

test('V3 shared preview leases survive concurrent requests and fall back when sharing is rejected', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'crossOriginIsolated', previous);
    else delete globalThis.crossOriginIsolated;
  });
  const worker = new InlineDecodeWorker();
  worker.scope.crossOriginIsolated = true;
  const reader = openCvcapFromBuffers({ ...fixture.options, workerFactory: () => worker });
  t.after(() => reader.close());
  const first = await reader.getFrameUpdateAt(0);
  assert.ok(first.data.buffer instanceof SharedArrayBuffer);
  const concurrent = await reader.getFrameUpdateAt(333);
  assert.ok(concurrent.data.buffer instanceof ArrayBuffer);
  assert.deepEqual(concurrent.data, fixture.expected);
  assert.deepEqual(first.data.slice(), fixture.first);
  first.release();
  first.release();
  const delta = await reader.getFrameUpdateAt(333, 2);
  assert.ok(delta.data.buffer instanceof SharedArrayBuffer);
  assert.equal(delta.data.byteLength, 5120);
  assert.equal(delta.data.buffer.byteLength, fixture.first.length);
  assert.equal(delta.data.at(-4), fixture.expected.at(-4));
  assert.deepEqual((await reader.getFrameAt(333)).data, fixture.expected);
  delta.release();
  const send = worker.scope.postMessage;
  worker.scope.postMessage = (message, transfer) => {
    if (message.shared) throw new Error('Sharing blocked by host');
    send(message, transfer);
  };
  const transfer = await reader.getFrameUpdateAt(0);
  assert.ok(transfer.data.buffer instanceof ArrayBuffer);
  assert.deepEqual(transfer.data, fixture.first);
  assert.equal(worker.terminated, false);
  await reader.close();
  await assert.rejects(reader.getFrameUpdateAt(0), /closed/);
});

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

function packageFetch({ manifest, framesIdx }, streamResponse) {
  return async (url, options) => {
    if (url.endsWith('/manifest.json')) return new Response(manifest);
    if (url.endsWith('/frames.idx')) return new Response(framesIdx);
    if (url.endsWith('/screen.cvf')) return streamResponse(options);
    return new Response('', { status: 404 });
  };
}

test('V3 HTTP seeks read only the header and indexed keyframe/delta, including after worker fallback', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const { screenCvf, framesIdx } = fixture.options;
  const entries = decodeIndexRecords(framesIdx);
  const ranges = entries.map(({ offset, length }) => `bytes=${offset}-${offset + length - 1}`);
  for (const crashOnFrame of [false, true]) {
    const requests = [];
    const reader = await openCvcapFromBaseUrl('http://localhost/pkg/demo', {
      workerFactory: () => new InlineDecodeWorker({ crashOnFrame }),
      fetch: packageFetch(fixture.options, ({ headers }) => {
        requests.push(headers.Range);
        const [start, end] = headers.Range.slice(6).split('-').map(Number);
        return new Response(screenCvf.subarray(start, end + 1), {
          status: 206,
          headers: { 'Content-Range': `bytes ${start}-${end}/${screenCvf.length}` },
        });
      }),
    });
    assert.deepEqual(requests, ['bytes=0-15']);
    assert.deepEqual((await reader.getFrameAt(366)).data, fixture.expected);
    await reader.getFrameAt(333);
    assert.deepEqual(requests, ['bytes=0-15', ranges[2], ranges[3]]);
    await reader.close();
  }
});

test('V3 readers reuse an initial full 200 response and never rerequest the stream', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  let reads = 0;
  const reader = await openCvcapFromBaseUrl('http://localhost/pkg/demo', {
    fetch: packageFetch(fixture.options, () => {
      reads++;
      return new Response(fixture.options.screenCvf);
    }),
    workerFactory: () => new InlineDecodeWorker(),
  });
  assert.deepEqual((await reader.getFrameAt(333)).data, fixture.expected);
  assert.deepEqual((await reader.getFrameAt(0)).data, fixture.first);
  assert.equal(reads, 1);
  await reader.close();
});

test('V3 readers reject misaligned ranges, changed stream sizes, and truncated responses', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const { screenCvf } = fixture.options;
  const size = screenCvf.length;
  const entry = decodeIndexRecords(fixture.options.framesIdx)[0];
  const end = entry.offset + entry.length - 1;
  for (const [range, reason] of [
    [`bytes 15-${end}/${size}`, /Content-Range/],
    [`bytes 16-${end}/${size + 1}`, /Content-Range/],
    [`bytes 16-${end}/${size}`, /CVF chunk size mismatch/],
  ]) {
    const reader = await openCvcapFromBaseUrl('http://localhost/pkg/demo', {
      fetch: packageFetch(fixture.options, ({ headers }) => {
        const header = headers.Range === 'bytes=0-15';
        return new Response(header ? screenCvf.subarray(0, 16) : screenCvf.subarray(16, end), {
          status: 206, headers: { 'Content-Range': header ? `bytes 0-15/${size}` : range },
        });
      }),
      decodeInWorker: false,
    });
    await assert.rejects(reader.getFrameAt(0), reason);
    await reader.close();
  }
});

test('V3 closing a reader aborts the outstanding HTTP chunk request', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const { screenCvf } = fixture.options;
  let notifyRead;
  const started = new Promise((resolve) => { notifyRead = resolve; });
  const reader = await openCvcapFromBaseUrl('http://localhost/pkg/demo', {
    workerFactory: () => new InlineDecodeWorker(),
    fetch: packageFetch(fixture.options, ({ headers, signal }) => {
      if (headers.Range === 'bytes=0-15') {
        return new Response(screenCvf.subarray(0, 16), {
          status: 206, headers: { 'Content-Range': `bytes 0-15/${screenCvf.length}` },
        });
      }
      notifyRead(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    }),
  });
  const seek = reader.getFrameAt(0);
  const signal = await started;
  await reader.close();
  assert.equal(signal.aborted, true);
  await assert.rejects(seek, /closed/);
});

const localPackage = 'http://127.0.0.1:14000/pkg/demo';

function socketFixture(options, intercept) {
  const ranges = [];
  const requests = [];
  const socket = {
    closed: 0,
    close() { this.closed++; },
    send(req) {
      const view = new DataView(req.buffer);
      const track = view.getUint32(8, true);
      const offset = Number(view.getBigUint64(16, true));
      const length = view.getUint32(12, true);
      requests.push([track, offset, length]);
      const file = track === 0 ? options.framesIdx : options.screenCvf;
      const bytes = file.subarray(offset, offset + (length || 1024 * 1024));
      const response = new Uint8Array(32 + bytes.length);
      response.set(req);
      response.set(bytes, 32);
      new DataView(response.buffer).setBigUint64(24, BigInt(file.length), true);
      const reply = () => socket.onmessage?.({ data: response.buffer });
      if (offset && intercept) intercept({ reply, response, socket });
      else queueMicrotask(reply);
    },
  };
  const http = packageFetch(options, ({ headers }) => {
    ranges.push(headers.Range);
    const [start, end] = headers.Range.slice(6).split('-').map(Number);
    return new Response(options.screenCvf.subarray(start, end + 1), {
      status: 206, headers: { 'Content-Range': 'bytes ' + start + '-' + end + '/' + options.screenCvf.length },
    });
  });
  return { socket, requests, ranges, config: {
    async fetch(url, init) {
      const res = await http(url, init);
      res.headers.set('X-CVCap-WebSocket', '1');
      return res;
    },
    webSocketFactory(url) {
      assert.equal(url, 'ws://127.0.0.1:14000/ws/cvcap/demo');
      queueMicrotask(() => socket.onopen());
      return socket;
    },
    workerFactory: () => new InlineDecodeWorker(),
  } };
}

test('V3 WebSocket associates out-of-order seeks and cancels pending reads without HTTP retries', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const queue = [];
  let started;
  const waiting = new Promise((resolve) => { started = resolve; });
  const mock = socketFixture(fixture.options, ({ reply }) => {
    queue.push(reply);
    if (queue.length === 2) { queue[1](); queue[0](); }
    if (queue.length === 3) started();
  });
  const reader = await openCvcapFromBaseUrl(localPackage, mock.config);
  const [first, third] = await Promise.all([reader.getFrameAt(0), reader.getFrameAt(300)]);
  assert.deepEqual(first.data, fixture.first);
  assert.equal(third.frameIndex, 2);
  const seek = reader.getFrameAt(366);
  await waiting;
  await reader.close();
  await reader.close();
  await assert.rejects(seek, /closed/);
  assert.equal(mock.socket.closed, 1);
  assert.deepEqual(mock.ranges, []);
  assert.equal(mock.requests.length, 5);
});

test('V3 WebSocket recovers from disconnect or mismatched replies via a checked HTTP range', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  for (const pos of [null, 4, 16, 24]) {
    const mock = socketFixture(fixture.options, ({ socket, reply, response }) => {
      if (pos === null) return socket.onclose();
      response[pos] ^= 1;
      reply();
    });
    const reader = await openCvcapFromBaseUrl(localPackage, mock.config);
    assert.deepEqual((await reader.getFrameAt(366)).data, fixture.expected);
    assert.equal(mock.socket.closed, 1);
    assert.equal(mock.ranges.length, 3);
    assert.equal(mock.ranges[0], 'bytes=0-15');
    await reader.close();
  }
  const disabled = socketFixture(fixture.options);
  const reader = await openCvcapFromBaseUrl(localPackage, { ...disabled.config, webSocket: false });
  assert.deepEqual((await reader.getFrameAt(0)).data, fixture.first);
  assert.deepEqual(disabled.requests, []);
  await reader.close();
});

test('V3 WebSocket assembles large indexes and CVF chunks from bounded parts', async () => {
  const part = 1024 * 1024;
  const framesIdx = new Uint8Array(part + 8);
  const screenCvf = new Uint8Array(2 * part + 23);
  framesIdx[part] = 23;
  screenCvf[part + 15] = 42;
  screenCvf[part + 16] = 43;
  screenCvf[2 * part + 22] = 44;
  const mock = socketFixture({ framesIdx, screenCvf });
  const video = await socketSource('ws://127.0.0.1:14000/ws/cvcap/demo', '', null, mock.config.webSocketFactory);
  assert.deepEqual(video.framesIdx, framesIdx);
  assert.deepEqual(await video.stream.readChunkBytes(16, 2 * part + 7), screenCvf.subarray(16));
  assert.deepEqual(mock.requests.slice(2), [
    [0, part, 8], [1, 16, part], [1, part + 16, part], [1, 2 * part + 16, 7],
  ]);
  video.stream.close();
});

test('V3 Chromium reads only the CVF header, indexed anchor and delta from ClickMotion', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const host = await startStageHost({ cvcapMounts: { sample: fixture.pkgDir } });
  t.after(() => host.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const responses = [];
  page.on('response', (res) => {
    if (res.url().endsWith('/screen.cvf')) {
      const headers = res.headers();
      responses.push([res.status(), headers['content-range'], Number(headers['content-length'])]);
    }
  });
  await page.goto(host.stageUrl);
  const { data, workerCount } = await seekInChromium(page, host.baseUrl + '/cvcap/sample');
  const { framesIdx, screenCvf } = fixture.options;
  const chunks = [{ offset: 0, length: 16 }, ...decodeIndexRecords(framesIdx).slice(2, 4)];
  assert.deepEqual(responses, chunks.map(({ offset, length }) => [
    206, `bytes ${offset}-${offset + length - 1}/${screenCvf.length}`, length,
  ]));
  assert.equal(workerCount, 1);
  assert.deepEqual(new Uint8Array(data), fixture.expected);
});

test('V3 Chromium requests only the indexed anchor and delta over the real Rust socket', async (t) => {
  const fixture = await makePackage();
  const build = runCargo('build', 'apps/capture-studio/src-tauri/asset-server/Cargo.toml',
    ['--locked', '--example', 'serve_fixture', '--message-format=json'], { stdio: 'pipe' });
  assert.equal(build.status, 0, String(build.stderr));
  const executable = String(build.stdout).trim().split('\n').map((line) => JSON.parse(line))
    .find((entry) => entry.target?.name === 'serve_fixture' && entry.executable).executable;
  const server = spawn(executable, [fixture.pkgDir], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const ended = once(server, 'exit');
  t.after(async () => {
    server.stdin.end();
    await ended;
    rmSync(fixture.root, { recursive: true, force: true });
  });
  const lines = createInterface({ input: server.stdout });
  const [baseUrl] = await Promise.race([once(lines, 'line'), ended]);
  assert.match(baseUrl, /\/pkg\/fixture$/);
  const host = await startStageHost();
  t.after(() => host.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const http = [];
  page.on('request', (req) => { if (/\.(idx|cvf)$/.test(req.url())) http.push(req.url()); });
  await page.goto(host.stageUrl);
  const { data, reads, workerCount } = await seekInChromium(page, baseUrl);
  assert.deepEqual(http, []);
  assert.equal(workerCount, 1);
  assert.deepEqual(new Uint8Array(data), fixture.expected);
  const { framesIdx } = fixture.options;
  assert.deepEqual(reads, [[0, 0, framesIdx.length], [1, 0, 16],
    ...decodeIndexRecords(framesIdx).slice(2, 4).map(({ offset, length }) => [1, offset, length])]);
});

function seekInChromium(page, baseUrl) {
  return page.evaluate(async (url) => {
    const { openCvcapFromBaseUrl } = await import('/packages/cvcap/browser.js');
    const reads = [];
    let workerCount = 0;
    const reader = await openCvcapFromBaseUrl(url, {
      workerFactory() {
        const worker = new Worker('/packages/cvcap/src/cvcap-decode.worker.js', { type: 'module' });
        worker.addEventListener('message', ({ data }) => {
          if (data.type === 'frame') workerCount++;
        });
        return worker;
      },
      webSocketFactory(endpoint) {
        const socket = new WebSocket(endpoint);
        socket.addEventListener('message', ({ data }) => {
          const view = new DataView(data);
          reads.push([view.getUint32(8, true), Number(view.getBigUint64(16, true)), data.byteLength - 32]);
        });
        return socket;
      },
    });
    try {
      const frame = await reader.getFrameAt(366);
      return { data: Array.from(frame.data), reads, workerCount };
    } finally { await reader.close(); }
  }, baseUrl);
}

test('V3 folder imports slice a Blob without reading the complete CVF', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const reads = [];
  const blob = new Blob([fixture.options.screenCvf]);
  const reader = await openCvcapFromBlob({
    ...fixture.options,
    screenCvf: {
      size: blob.size,
      slice(start, end) {
        reads.push([start, end]);
        return blob.slice(start, end);
      },
    },
    workerFactory: () => new InlineDecodeWorker(),
  });
  assert.deepEqual(reads, [[0, 16]]);
  assert.deepEqual((await reader.getFrameAt(333)).data, fixture.expected);
  const needed = decodeIndexRecords(fixture.options.framesIdx).slice(2, 4);
  assert.deepEqual(reads.slice(1), needed.map(({ offset, length }) => [offset, offset + length]));
  await reader.close();
});

for (const codec of ['qoi', 'lz4', 'zpng']) {
  test(`V3 ${codec} Rust writer, WASM worker and JS agree on every frame`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'cvcap-wasm-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const pkg = join(root, 'rust.cvcap');
    const result = runCargo('run', 'packages/cvcap/rust/Cargo.toml',
      ['--bin', 'cvcap_cli', '--', 'generate', pkg, `cvf-tile-${codec}`], { stdio: 'pipe' });
    assert.equal(result.status, 0, result.stderr?.toString());
    const reference = await openCvcap(pkg);
    const worker = new InlineDecodeWorker({ loadDecoder: () => createWasmTileDecoder(wasmBytes()) });
    const reader = openCvcapFromBuffers({
      manifest: readFileSync(join(pkg, 'manifest.json'), 'utf8'),
      framesIdx: readFileSync(join(pkg, 'screen/frames.idx')),
      screenCvf: readFileSync(join(pkg, 'screen/screen.cvf')),
      workerFactory: () => worker,
    });
    try {
      const times = [500, 300, 100, 400, 200, 0];
      const frames = await Promise.all(times.map((time) => reader.getFrameAt(time)));
      assert.equal(worker.backend, 'rust-wasm');
      for (const [i, time] of times.entries()) {
        const expected = await reference.getFrameAt(time);
        assert.deepEqual(frames[i].data, expected.data, `${codec} at ${time}ms`);
        assert.equal(frames[i].frameIndex, time / 100);
      }
    } finally {
      await reader.close();
      await reference.close();
    }
  });
}

function makeRust4kPackage(t, codec = 'zpng') {
  const pkg = mkdtempSync(join(tmpdir(), 'cvcap-zpng-4k-'));
  t.after(() => rmSync(pkg, { recursive: true, force: true }));
  const result = runCargo('run', 'packages/cvcap/rust/Cargo.toml',
    ['--locked', '--bin', 'cvcap_cli', '--', 'generate', pkg, 'cvf-tile-' + codec, '--4k'], { stdio: 'pipe' });
  assert.equal(result.status, 0, result.stderr?.toString());
  return pkg;
}

function paintRust4kFrame(rgba, f) {
  rgba.fill(Buffer.from([24, 32, 48, 255]));
  if (f >= 3) {
    const pixel = Buffer.from([240, 90 + f * 20, 60, 255]);
    for (let y = 40; y < 90; y++) rgba.fill(pixel, (3840 * y + 80) * 4, (3840 * y + 130) * 4);
    rgba.set([17, 34, 51, f], rgba.length - 4);
  }
  return rgba;
}

for (const codec of ['zpng', 'lz4']) {
test(`V3 4K Rust ${codec.toUpperCase()} keyframes and bottom-edge deltas match original RGBA in Node and WASM`, async (t) => {
  const pkg = makeRust4kPackage(t, codec);
  const reference = await openCvcap(pkg, { cacheFrames: 4 });
  t.after(() => reference.close());
  const worker = new InlineDecodeWorker({ loadDecoder: () => createWasmTileDecoder(wasmBytes()) });
  const reader = openCvcapFromBuffers({
    manifest: readFileSync(join(pkg, 'manifest.json'), 'utf8'),
    framesIdx: readFileSync(join(pkg, 'screen/frames.idx')),
    screenCvf: readFileSync(join(pkg, 'screen/screen.cvf')),
    workerFactory: () => worker,
    cacheFrames: 4,
  });
  t.after(() => reader.close());
  const rgba = Buffer.alloc(3840 * 2160 * 4);
  for (const f of [5, 2, 4, 3, 1, 0]) {
    paintRust4kFrame(rgba, f);
    for (const source of [reference, reader]) {
      const frame = await source.getFrameAt(f * 100);
      assert.equal(Buffer.compare(frame.data, rgba), 0, `4K frame ${f}`);
    }
  }
  assert.equal(worker.backend, 'rust-wasm');
});
}

test('V3 4K WASM seek keeps independent snapshots with an eight-frame browser cache', async (t) => {
  const pkg = mkdtempSync(join(tmpdir(), 'cvcap-4k-'));
  t.after(() => rmSync(pkg, { recursive: true, force: true }));
  const width = 3840;
  const height = 2160;
  const rgba = new Uint8Array(width * height * 4).fill(255);
  const writer = new CvcapWriter(pkg, { id: 'wasm4k', width, height, encoding: 'cvf-tile-qoi', nominalFps: 60 });
  await writer.writeFrame(0, rgba);
  rgba.set([17, 34, 51, 68], rgba.length - 4);
  await writer.writeFrame(17, rgba);
  await writer.writeFrame(33, rgba);
  await writer.finish({ durationMs: 50 });
  const worker = new InlineDecodeWorker({ loadDecoder: () => createWasmTileDecoder(wasmBytes()) });
  const reader = openCvcapFromBuffers({
    manifest: readFileSync(join(pkg, 'manifest.json'), 'utf8'),
    framesIdx: readFileSync(join(pkg, 'screen/frames.idx')),
    screenCvf: readFileSync(join(pkg, 'screen/screen.cvf')),
    workerFactory: () => worker,
  });
  t.after(() => reader.close());
  const skip = await reader.getFrameAt(33);
  assert.equal(worker.backend, 'rust-wasm');
  assert.equal(worker.cacheFrames, 8);
  assert.equal(Buffer.compare(skip.data, rgba), 0);
  skip.data.fill(0);
  assert.equal(Buffer.compare((await reader.getFrameAt(17)).data, rgba), 0);
  rgba.fill(255);
  assert.equal(Buffer.compare((await reader.getFrameAt(0)).data, rgba), 0);
});

test('V3 trapped WASM instances fall back once inside the worker', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  let attempts = 0;
  const worker = new InlineDecodeWorker({
    loadDecoder: async () => () => {
      attempts++;
      throw new WebAssembly.RuntimeError('simulated trap');
    },
  });
  const reader = openCvcapFromBuffers({ ...fixture.options, workerFactory: () => worker });
  t.after(() => reader.close());
  assert.deepEqual((await reader.getFrameAt(366)).data, fixture.expected);
  assert.deepEqual((await reader.getFrameAt(0)).data, fixture.first);
  assert.equal(attempts, 1);
  assert.equal(worker.terminated, false);
});

test('V3 WASM reports corrupt tile errors without switching backend or poisoning later seeks', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const { framesIdx, screenCvf } = fixture.options;
  const entry = decodeIndexRecords(framesIdx)[2];
  screenCvf[entry.offset + entry.length - 1] = 0;
  const worker = new InlineDecodeWorker({ loadDecoder: () => createWasmTileDecoder(wasmBytes()) });
  const reader = openCvcapFromBuffers({ ...fixture.options, workerFactory: () => worker });
  await assert.rejects(reader.getFrameAt(333), /QOI end marker/);
  assert.equal(worker.backend, 'rust-wasm');
  assert.equal(worker.terminated, false);
  assert.deepEqual((await reader.getFrameAt(0)).data, fixture.first);
  await reader.close();
});

test('V3 built ClickCapture decodes CVF in Chromium workers and handles a missing WASM asset', async (t) => {
  const host = await startStageHost({ cvcapMounts: { ui: 'apps/capture-studio/dist-web' } });
  t.after(() => host.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const zstdRequests = [];
  const wasmRequests = [];
  page.on('request', (request) => {
    if (request.url().includes('/zstd-codec-')) zstdRequests.push(request.url());
    if (request.url().endsWith('.wasm')) wasmRequests.push(request.url());
  });
  // Observe the real worker response so a silent main-thread fallback cannot pass.
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        window.currentWorker = this;
        window.workerBackend = null;
        window.seekResult = null;
        window.workerResult = null;
        this.addEventListener('error', (event) => { window.workerResult = event.message || 'worker error'; });
        this.addEventListener('message', async ({ data }) => {
          if (data.error) window.workerResult = data.error.message;
          if (data.type === 'ready') window.workerBackend = data.backend;
          if (data.requestId === -1 && data.error) window.seekResult = data.error.message;
          if (data.type === 'frame') {
            // Keep the 4K buffer in Chromium. Only send the digest to the test.
            const pixels = new Uint8Array(data.frame.data, 0, data.frame.byteLength);
            const result = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', pixels.slice())));
            if (data.requestId === -1) window.seekResult = result;
            else window.workerResult = result;
          }
        });
      }
    };
  });
  await page.goto(`${host.baseUrl}/cvcap/ui/index.html`);
  const largePkg = makeRust4kPackage(t);
  const rgba = Buffer.alloc(3840 * 2160 * 4);
  const digest = (pixels) => [...createHash('sha256').update(pixels).digest()];
  for (const [codec, backend, large] of [
    ['qoi', 'rust-wasm'], ['lz4', 'rust-wasm'], ['webp', 'native-webp'], ['zpng', 'rust-wasm'],
    ['zpng', 'rust-wasm', true],
    ['qoi', 'js'], ['lz4', 'js'], ['zpng', 'js'],
    ['zpng', 'js', true],
  ]) {
    if (codec === 'qoi' && backend === 'js') await page.route('**/*.wasm', (route) => route.abort());
    const previousRequests = wasmRequests.length;
    const fixture = large ? { pkgDir: largePkg } : await makePackage(`cvf-tile-${codec}`);
    if (!large) t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
    const [worker] = await Promise.all([
      page.waitForEvent('worker'),
      page.locator('input[webkitdirectory]').setInputFiles(fixture.pkgDir),
    ]);
    assert.match(worker.url(), /cvcap-decode\.worker-.*\.js$/);
    await page.waitForFunction(() => window.workerResult != null);
    const result = await page.evaluate(() => window.workerResult);
    assert.ok(Array.isArray(result), `${codec}: ${typeof result === 'string' ? result : 'missing frame'}`);
    assert.deepEqual(result, digest(large ? paintRust4kFrame(rgba, 0) : fixture.first), codec);
    assert.equal(await page.evaluate(() => window.workerBackend), backend, codec);
    assert.equal(wasmRequests.length - previousRequests, codec === 'webp' ? 0 : 1);
    await page.evaluate((timeMs) => window.currentWorker.postMessage({ type: 'get-frame', requestId: -1, timeMs }), large ? 500 : 366);
    await page.waitForFunction(() => window.seekResult != null);
    const seek = await page.evaluate(() => window.seekResult);
    assert.ok(Array.isArray(seek), `${codec} seek: ${typeof seek === 'string' ? seek : 'missing frame'}`);
    assert.deepEqual(seek, digest(large ? paintRust4kFrame(rgba, 5) : fixture.expected), `${codec} ${backend} seek`);
    assert.equal(zstdRequests.length > 0, codec === 'zpng' && backend === 'js');
    await Promise.all([
      worker.waitForEvent('close', { timeout: 5000 }),
      page.getByRole('button', { name: '←' }).click(),
    ]);
  }
});
