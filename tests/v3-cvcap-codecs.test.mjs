import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  CvcapWriter,
  decodeLz4,
  decodeQoi,
  decodeZpng,
  encodeLz4,
  encodeQoi,
  encodeZpng,
  openCvcap,
  openCvcapFromBaseUrl,
  validateCvcap,
} from '../packages/cvcap/index.js';
import { runCargo } from '../scripts/v2-rust.mjs';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';

test('Rust automatic and forced FFV1 preserve irregular capture times in Node and the stage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cvcap-mixed-'));
  try {
    for (const mode of ['auto', 'ffv1']) {
      const pkg = join(root, mode + '.cvcap');
      const result = runCargo('run', 'packages/cvcap/rust/Cargo.toml',
        ['--bin', 'cvcap_cli', '--', 'generate-motion', pkg, mode], { stdio: 'pipe' });
      assert.equal(result.status, 0, result.stderr?.toString());
      assert.deepEqual(await validateCvcap(pkg), { ok: true, errors: [] });
      const reader = await openCvcap(pkg);
      const server = await startStageHost({ cvcapMounts: { sample: pkg } });
      const url = server.baseUrl + '/cvcap/sample';
      try {
        const stage = await openCvcapFromBaseUrl(url, {
          readNativeFrame: async ms => (await fetch(url + '/frame.rgba?ms=' + ms)).arrayBuffer(),
        });
        for (const i of [23, 8, 10, 12, 13, 0, 21, 9, 11, 22]) {
          const v = i === 12 || i === 13 ? 11 : i;
          const ms = i * 31 + (i >= 11 ? 200 : 0) + (i === 10 ? 199 : 7);
          const expected = Buffer.alloc(128 * 128 * 4, Buffer.from([v, 255 - v, 128, v + 1]));
          if (i === 13) expected[0] = 99;
          assert.equal(Buffer.compare((await reader.getFrameAt(ms)).data, expected), 0, 'Node frame ' + i);
          const frame = await stage.getFrameAt(ms);
          assert.equal(frame.frameIndex, i);
          assert.equal(Buffer.compare(frame.data, expected), 0, 'Stage frame ' + i);
        }
        await stage.close();
      } finally {
        await reader.close();
        await server.close();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(width, height) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = (y * width + x) * 4;
      rgba[p] = (x * 17 + y * 3) & 255;
      rgba[p + 1] = (x * 5 + y * 19) & 255;
      rgba[p + 2] = ((x ^ y) * 29) & 255;
      rgba[p + 3] = 255;
    }
  }
  return rgba;
}

test('V3 ZPNG and LZ4 payloads round-trip exact RGBA pixels', async () => {
  const rgba = fixture(37, 23);
  for (const [name, encode, decode] of [
    ['zpng', encodeZpng, decodeZpng],
    ['lz4', encodeLz4, decodeLz4],
  ]) {
    const payload = await encode(rgba, 37, 23);
    const decoded = await decode(payload);
    assert.equal(decoded.width, 37, name);
    assert.equal(decoded.height, 23, name);
    assert.deepEqual(decoded.rgba, rgba, name);
  }
});

test('V3 fallback decoders reject damaged tiles and oversized output declarations', async () => {
  const qoi = encodeQoi(Uint8Array.of(0, 0, 0, 255), 1, 1);
  qoi[14] = 0xc1;
  assert.throws(() => decodeQoi(qoi), /count mismatch/);
  for (const opcode of [0x80, 0xfe, 0xff]) {
    qoi[14] = opcode;
    assert.throws(() => decodeQoi(qoi), /Truncated/);
  }
  qoi.fill(255, 4, 12);
  assert.throws(() => decodeQoi(qoi), /Oversized/);
  const lz4 = await encodeLz4(fixture(1, 1), 1, 1);
  lz4.fill(255, 8, 12);
  assert.throws(() => decodeLz4(lz4), /length mismatch/);
  const zpng = await encodeZpng(fixture(2, 1), 2, 1);
  zpng.fill(255, 0, 4);
  await assert.rejects(decodeZpng(zpng), /exceeds/);
});

test('V3 ZPNG works through the bundled WASM backend without native Node Zstd', async () => {
  const rgba = fixture(257, 193);
  globalThis.__CVCAP_FORCE_WASM_ZSTD__ = true;
  try {
    const payload = await encodeZpng(rgba, 257, 193);
    const decoded = await decodeZpng(payload);
    assert.deepEqual(decoded.rgba, rgba);
  } finally {
    delete globalThis.__CVCAP_FORCE_WASM_ZSTD__;
  }
});

for (const encoding of ['cvf-tile-zpng', 'cvf-tile-lz4']) {
  test(`V3 ${encoding} Node package and Rust verifier parity`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'cvcap-v3-codec-'));
    const pkg = join(root, 'node.cvcap');
    try {
      const writer = new CvcapWriter(pkg, {
        id: `v3_${encoding}`,
        width: 160,
        height: 90,
        nominalFps: 30,
        encoding,
        tileSize: 64,
      });
      const a = fixture(160, 90);
      const b = new Uint8Array(a);
      b[(42 * 160 + 71) * 4] ^= 0x7f;
      await writer.writeFrame(0, a);
      await writer.writeFrame(33, a);
      await writer.writeFrame(66, b);
      await writer.finish({ durationMs: 100 });
      assert.deepEqual(await validateCvcap(pkg), { ok: true, errors: [] });
      const reader = await openCvcap(pkg);
      assert.deepEqual((await reader.getFrameAt(0)).data, a);
      assert.deepEqual((await reader.getFrameAt(66)).data, b);
      await reader.close();

      const rustVerify = runCargo('run', 'packages/cvcap/rust/Cargo.toml', ['--bin', 'cvcap_cli', '--', 'verify', pkg], { stdio: 'pipe' });
      assert.equal(rustVerify.status, 0, rustVerify.stderr?.toString());

      const rustPkg = join(root, `rust-${encoding}.cvcap`);
      const generated = runCargo('run', 'packages/cvcap/rust/Cargo.toml', ['--bin', 'cvcap_cli', '--', 'generate', rustPkg, encoding], { stdio: 'pipe' });
      assert.equal(generated.status, 0, generated.stderr?.toString());
      const rustReader = await openCvcap(rustPkg);
      const rustFrame = await rustReader.getFrameAt(500);
      assert.equal(rustFrame.data.length, 320 * 180 * 4);
      const knownPixel = (60 * 320 + 100) * 4;
      assert.deepEqual([...rustFrame.data.subarray(knownPixel, knownPixel + 4)], [240, 190, 60, 255]);
      await rustReader.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

function frameMd5(inputArgs, input) {
  const result = spawnSync(process.env.CLICKVIDEO_FFMPEG_PATH?.trim() || 'ffmpeg', [
    '-v', 'error', '-xerror', ...inputArgs, '-map', '0:v:0', '-fps_mode', 'passthrough',
    '-c:v', 'rawvideo', '-pix_fmt', 'rgba', '-f', 'framemd5', 'pipe:1',
  ], { input, windowsHide: true, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split(/\r?\n/)
    .filter(line => line && !line.startsWith('#'))
    .map(line => {
      const [stream, , , , size, hash] = line.split(',').map(field => field.trim());
      assert.equal(stream, '0', line);
      assert.match(hash, /^[a-f0-9]{32}$/, line);
      return { size: Number(size), hash };
    });
}

test('V3 mkv-ffv1 preserves boundary RGB values in every frame (framemd5 + seek)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cvcap-v3-ffv1-'));
  const pkg = join(root, 'ffv1.cvcap');
  try {
    const width = 13;
    const height = 7;
    const writer = new CvcapWriter(pkg, {
      id: 'v3_ffv1', width, height, nominalFps: 12, encoding: 'mkv-ffv1',
    });
    const frames = [];
    for (let frameIndex = 0; frameIndex < 4; frameIndex += 1) {
      const frame = new Uint8Array(width * height * 4);
      const values = [0, 1, 127, 128, 254, 255];
      for (let i = 0; i < frame.length; i += 4) {
        const value = values[(i / 4 + frameIndex) % values.length];
        frame[i] = value;
        frame[i + 1] = values[(i / 4 + 2 * frameIndex) % values.length];
        frame[i + 2] = values[(i / 4 + 3 * frameIndex) % values.length];
        frame[i + 3] = 255;
      }
      frames.push(frame);
      await writer.writeFrame(Math.round(frameIndex * 1000 / 12), frame);
    }
    await writer.finish({ durationMs: 334 });
    assert.deepEqual(await validateCvcap(pkg), { ok: true, errors: [] });
    const expected = frames.map(frame => ({
      size: frame.byteLength,
      hash: createHash('md5').update(frame).digest('hex'),
    }));
    const raw = frameMd5([
      '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${width}x${height}`,
      '-framerate', '12', '-i', 'pipe:0',
    ], Buffer.concat(frames));
    assert.deepEqual(raw, expected, 'input RGBA framemd5');
    assert.deepEqual(frameMd5(['-i', join(pkg, 'screen', 'screen.mkv')]), raw, 'decoded FFV1 framemd5');
    const reader = await openCvcap(pkg);
    for (let i = 0; i < frames.length; i += 1) {
      const restored = await reader.getFrameAt(Math.round(i * 1000 / 12));
      assert.deepEqual(restored.data, frames[i], `FFV1 frame ${i}`);
    }
    await reader.close();
    const rustVerify = runCargo('run', 'packages/cvcap/rust/Cargo.toml', ['--bin', 'cvcap_cli', '--', 'verify', pkg], { stdio: 'pipe' });
    assert.equal(rustVerify.status, 0, rustVerify.stderr?.toString());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
