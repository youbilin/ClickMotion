import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  CvcapWriter,
  decodeLz4,
  decodeZpng,
  encodeLz4,
  encodeZpng,
  openCvcap,
  validateCvcap,
} from '../packages/cvcap/index.js';
import { runCargo } from '../scripts/v2-rust.mjs';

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
