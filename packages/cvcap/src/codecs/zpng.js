const HEADER_BYTES = 8;
const MAX_DECODE_BYTES = 512 * 1024 * 1024;

function asBytes(value) {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function filterRow(raw, previous, bpp, mode) {
  const out = new Uint8Array(raw.length);
  let score = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const left = i >= bpp ? raw[i - bpp] : 0;
    const up = previous ? previous[i] : 0;
    const ul = previous && i >= bpp ? previous[i - bpp] : 0;
    const predictor = mode === 1 ? left : mode === 2 ? up : mode === 4 ? paeth(left, up, ul) : 0;
    const residual = (raw[i] - predictor) & 0xff;
    out[i] = residual;
    score += Math.min(residual, 256 - residual);
  }
  return { out, score };
}

function unfilterRow(filtered, previous, bpp, mode) {
  const out = new Uint8Array(filtered.length);
  for (let i = 0; i < filtered.length; i += 1) {
    const left = i >= bpp ? out[i - bpp] : 0;
    const up = previous ? previous[i] : 0;
    const ul = previous && i >= bpp ? previous[i - bpp] : 0;
    const predictor = mode === 1 ? left : mode === 2 ? up : mode === 4 ? paeth(left, up, ul) : 0;
    out[i] = (filtered[i] + predictor) & 0xff;
  }
  return out;
}

let wasmCodecPromise;

async function getWasmCodec() {
  wasmCodecPromise ??= (async () => {
    const module = await import('zstd-codec');
    const ZstdCodec = module.ZstdCodec || module.default?.ZstdCodec;
    if (!ZstdCodec?.run) throw new Error('The zstd-codec package did not expose ZstdCodec.run().');
    return new Promise((resolve, reject) => {
      try {
        ZstdCodec.run((zstd) => resolve(new zstd.Streaming()));
      } catch (error) {
        reject(error);
      }
    });
  })();
  return wasmCodecPromise;
}

async function zstdCompress(bytes, level = 1) {
  const nativeAvailable = typeof process !== 'undefined' && process.versions?.node
    && !globalThis.__CVCAP_FORCE_WASM_ZSTD__;
  if (nativeAvailable) {
    const zlib = await import('node:zlib');
    if (typeof zlib.zstdCompressSync === 'function') {
      return new Uint8Array(zlib.zstdCompressSync(Buffer.from(bytes), { level }));
    }
  }
  const codec = await getWasmCodec();
  const compressed = codec.compress(bytes, level);
  if (!compressed) throw new Error('ZPNG WASM compression failed.');
  return asBytes(compressed);
}

async function zstdDecompress(bytes, expectedSize) {
  const nativeAvailable = typeof process !== 'undefined' && process.versions?.node
    && !globalThis.__CVCAP_FORCE_WASM_ZSTD__;
  if (nativeAvailable) {
    const zlib = await import('node:zlib');
    if (typeof zlib.zstdDecompressSync === 'function') {
      return new Uint8Array(zlib.zstdDecompressSync(Buffer.from(bytes), { maxOutputLength: expectedSize }));
    }
  }
  const codec = await getWasmCodec();
  const decompressed = codec.decompress(bytes, expectedSize);
  if (!decompressed) throw new Error('ZPNG WASM decompression failed.');
  return asBytes(decompressed);
}

export async function encodeZpng(rgba, width, height, { level = 1 } = {}) {
  const w = width | 0;
  const h = height | 0;
  const expected = w * h * 4;
  if (w <= 0 || h <= 0 || !rgba || rgba.length < expected) throw new Error(`Invalid ZPNG RGBA input ${w}x${h}`);
  const filtered = new Uint8Array(h * (1 + w * 4));
  let outPos = 0;
  let previous = null;
  for (let y = 0; y < h; y += 1) {
    const raw = rgba.subarray(y * w * 4, (y + 1) * w * 4);
    const candidates = [0, 1, 2, 4].map((mode) => ({ mode, ...filterRow(raw, previous, 4, mode) }));
    candidates.sort((a, b) => a.score - b.score || a.mode - b.mode);
    const best = candidates[0];
    filtered[outPos++] = best.mode;
    filtered.set(best.out, outPos);
    outPos += best.out.length;
    previous = raw;
  }
  const compressed = await zstdCompress(filtered, level);
  const out = new Uint8Array(HEADER_BYTES + compressed.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, w, true);
  view.setUint16(2, h, true);
  view.setUint8(4, 0);
  view.setUint8(5, Math.max(1, Math.min(3, level)));
  view.setUint16(6, 0, true);
  out.set(compressed, HEADER_BYTES);
  return out;
}

export async function decodeZpng(bytes) {
  if (!bytes || bytes.length < HEADER_BYTES) throw new Error('ZPNG payload too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(0, true);
  const height = view.getUint16(2, true);
  if (!width || !height) throw new Error('Invalid ZPNG dimensions');
  if (view.getUint16(6, true) !== 0) throw new Error('Unsupported ZPNG dictionary');
  const rowBytes = width * 4;
  const expectedSize = height * (rowBytes + 1);
  if (!Number.isSafeInteger(expectedSize) || expectedSize > MAX_DECODE_BYTES) {
    throw new Error(`ZPNG decoded size exceeds ${MAX_DECODE_BYTES} bytes.`);
  }
  const raw = await zstdDecompress(bytes.subarray(HEADER_BYTES), expectedSize);
  if (raw.length !== expectedSize) throw new Error('ZPNG filtered payload length mismatch');
  const rgba = new Uint8Array(width * height * 4);
  let pos = 0;
  let previous = null;
  for (let y = 0; y < height; y += 1) {
    const mode = raw[pos++];
    if (![0, 1, 2, 4].includes(mode)) throw new Error(`Unsupported ZPNG row filter ${mode}`);
    const row = unfilterRow(raw.subarray(pos, pos + rowBytes), previous, 4, mode);
    rgba.set(row, y * rowBytes);
    pos += rowBytes;
    previous = row;
  }
  return { rgba, width, height };
}
