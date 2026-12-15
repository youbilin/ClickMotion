function readU32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

const MAX_DECODE_BYTES = 512 * 1024 * 1024;

function writeU32(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

export function compressLz4Block(input) {
  const src = input instanceof Uint8Array ? input : new Uint8Array(input);
  const out = [];
  const hash = new Int32Array(1 << 16);
  hash.fill(-1);
  let anchor = 0;
  let i = 0;
  const emitLength = (value) => {
    let n = value;
    while (n >= 255) { out.push(255); n -= 255; }
    out.push(n);
  };
  while (i + 4 <= src.length) {
    const seq = readU32(src, i);
    const h = Math.imul(seq, 2654435761) >>> 16;
    const ref = hash[h];
    hash[h] = i;
    if (ref < 0 || i - ref > 0xffff || readU32(src, ref) !== seq) { i += 1; continue; }
    let match = 4;
    while (i + match < src.length && src[ref + match] === src[i + match]) match += 1;
    const literalLength = i - anchor;
    const matchLength = match - 4;
    const tokenPos = out.length;
    out.push(0);
    out[tokenPos] = (Math.min(literalLength, 15) << 4) | Math.min(matchLength, 15);
    if (literalLength >= 15) emitLength(literalLength - 15);
    for (let p = anchor; p < i; p += 1) out.push(src[p]);
    out.push((i - ref) & 0xff, (i - ref) >>> 8);
    if (matchLength >= 15) emitLength(matchLength - 15);
    i += match;
    anchor = i;
  }
  const literalLength = src.length - anchor;
  const tokenPos = out.length;
  out.push(Math.min(literalLength, 15) << 4);
  if (literalLength >= 15) emitLength(literalLength - 15);
  for (let p = anchor; p < src.length; p += 1) out.push(src[p]);
  const block = Uint8Array.from(out);
  const framed = new Uint8Array(4 + block.length);
  writeU32(framed, 0, src.length);
  framed.set(block, 4);
  return framed;
}

export function decompressLz4Block(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (input.length < 4) throw new Error('LZ4 payload too short');
  const expected = readU32(input, 0);
  if (expected > MAX_DECODE_BYTES) throw new Error(`LZ4 decoded size exceeds ${MAX_DECODE_BYTES} bytes.`);
  const src = input.subarray(4);
  const out = new Uint8Array(expected);
  let si = 0;
  let oi = 0;
  const readLength = (base) => {
    let len = base;
    if (base === 15) {
      let b;
      do { if (si >= src.length) throw new Error('Truncated LZ4 length'); b = src[si++]; len += b; } while (b === 255);
    }
    return len;
  };
  while (si < src.length) {
    const token = src[si++];
    const literalLength = readLength(token >>> 4);
    if (si + literalLength > src.length || oi + literalLength > out.length) throw new Error('Invalid LZ4 literals');
    out.set(src.subarray(si, si + literalLength), oi);
    si += literalLength;
    oi += literalLength;
    if (si >= src.length) break;
    if (si + 2 > src.length) throw new Error('Truncated LZ4 offset');
    const offset = src[si] | (src[si + 1] << 8); si += 2;
    if (!offset || offset > oi) throw new Error('Invalid LZ4 match offset');
    const matchLength = readLength(token & 0x0f) + 4;
    if (oi + matchLength > out.length) throw new Error('Invalid LZ4 match length');
    for (let n = 0; n < matchLength; n += 1) out[oi + n] = out[oi - offset + n];
    oi += matchLength;
  }
  if (oi !== expected) throw new Error(`LZ4 size mismatch ${oi} != ${expected}`);
  return out;
}

export async function encodeLz4(rgba, width, height) {
  const w = width | 0; const h = height | 0;
  const expected = w * h * 4;
  if (w <= 0 || h <= 0 || !rgba || rgba.length < expected) throw new Error(`Invalid LZ4 RGBA input ${w}x${h}`);
  const compressed = compressLz4Block(rgba.subarray(0, expected));
  const out = new Uint8Array(8 + compressed.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, w, true); view.setUint16(2, h, true); view.setUint8(4, 0); view.setUint8(5, 0); view.setUint16(6, 0, true);
  out.set(compressed, 8);
  return out;
}

export function decodeLz4(bytes) {
  if (!bytes || bytes.length < 12) throw new Error('LZ4 payload too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(0, true); const height = view.getUint16(2, true);
  if (!width || !height) throw new Error('Invalid LZ4 dimensions');
  if (bytes[4] !== 0 && bytes[4] !== 2) throw new Error('Unsupported LZ4 flags');
  if (readU32(bytes, 8) !== width * height * 4) throw new Error('LZ4 RGBA length mismatch');
  if (bytes[4] === 2) {
    const length = width * height * 4;
    if (length > MAX_DECODE_BYTES) throw new Error('LZ4 decoded size exceeds limit');
    const rgba = new Uint8Array(length);
    const part = 1024 * 1024;
    let pos = 12;
    for (let start = 0; start < length; start += part) {
      if (bytes.length - pos < 8) throw new Error('Truncated LZ4 block');
      const size = readU32(bytes, pos);
      pos += 4;
      if (size <= 4 || size > bytes.length - pos || readU32(bytes, pos) !== Math.min(part, length - start)) {
        throw new Error('Invalid LZ4 block size');
      }
      rgba.set(decompressLz4Block(bytes.subarray(pos, pos + size)), start);
      pos += size;
    }
    if (pos !== bytes.length) throw new Error('Unexpected trailing LZ4 data');
    return { rgba, width, height };
  }
  const rgba = decompressLz4Block(bytes.subarray(8));
  return { rgba, width, height };
}
