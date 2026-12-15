import {
  CODEC_QOI,
  CODEC_WEBP,
  CODEC_ZPNG,
  CODEC_LZ4,
  CVCF_HEADER_BYTES,
  CVCF_MAGIC,
  CVCF_VERSION,
  DEFAULT_TILE_SIZE,
  FRAME_DELTA_TILES,
  FRAME_KEYFRAME,
  FRAME_SKIP,
  INDEX_RECORD_BYTES,
} from './constants.js';

/**
 * Compares `currRgba` against `prevRgba` in `tileSize x tileSize` blocks using 32-bit pixel words.
 * Edge tiles are clipped to `(width - x, height - y)`.
 */
export function computeDirtyTiles(prevRgba, currRgba, width, height, tileSize = DEFAULT_TILE_SIZE) {
  const cols = Math.ceil(width / tileSize);
  const rows = Math.ceil(height / tileSize);
  const totalTiles = cols * rows;
  const dirtyTiles = [];

  if (!prevRgba) {
    for (let row = 0; row < rows; row += 1) {
      const y = row * tileSize;
      const h = Math.min(tileSize, height - y);
      for (let col = 0; col < cols; col += 1) {
        const x = col * tileSize;
        const w = Math.min(tileSize, width - x);
        dirtyTiles.push({ col, row, x, y, w, h });
      }
    }
    return { dirtyTiles, totalTiles, cols, rows };
  }

  const prev32 = new Uint32Array(prevRgba.buffer, prevRgba.byteOffset, Math.floor(prevRgba.byteLength / 4));
  const curr32 = new Uint32Array(currRgba.buffer, currRgba.byteOffset, Math.floor(currRgba.byteLength / 4));

  for (let row = 0; row < rows; row += 1) {
    const y0 = row * tileSize;
    const h = Math.min(tileSize, height - y0);
    for (let col = 0; col < cols; col += 1) {
      const x0 = col * tileSize;
      const w = Math.min(tileSize, width - x0);
      let dirty = false;

      for (let dy = 0; dy < h && !dirty; dy += 1) {
        const rowStart = (y0 + dy) * width + x0;
        const rowEnd = rowStart + w;
        for (let idx = rowStart; idx < rowEnd; idx += 1) {
          if (prev32[idx] !== curr32[idx]) {
            dirty = true;
            break;
          }
        }
      }

      if (dirty) {
        dirtyTiles.push({ col, row, x: x0, y: y0, w, h });
      }
    }
  }

  return { dirtyTiles, totalTiles, cols, rows };
}

export function extractTileRgba(rgba, fullWidth, x, y, w, h) {
  const out = new Uint8Array(w * h * 4);
  const rowBytes = w * 4;
  for (let dy = 0; dy < h; dy += 1) {
    const srcStart = ((y + dy) * fullWidth + x) * 4;
    out.set(rgba.subarray(srcStart, srcStart + rowBytes), dy * rowBytes);
  }
  return out;
}

export function blitTileRgba(dstRgba, dstWidth, tileRgba, x, y, w, h) {
  const rowBytes = w * 4;
  for (let dy = 0; dy < h; dy += 1) {
    const srcStart = dy * rowBytes;
    const dstStart = ((y + dy) * dstWidth + x) * 4;
    dstRgba.set(tileRgba.subarray(srcStart, srcStart + rowBytes), dstStart);
  }
}

export function codecIdFromEncoding(encoding) {
  if (encoding === 'cvf-tile-webp') return CODEC_WEBP;
  if (encoding === 'cvf-tile-qoi') return CODEC_QOI;
  if (encoding === 'cvf-tile-zpng') return CODEC_ZPNG;
  if (encoding === 'cvf-tile-lz4') return CODEC_LZ4;
  throw new Error(`Unsupported CVF tile encoding: ${encoding}`);
}

export function encodingFromCodecId(codecId) {
  if (codecId === CODEC_WEBP) return 'cvf-tile-webp';
  if (codecId === CODEC_QOI) return 'cvf-tile-qoi';
  if (codecId === CODEC_ZPNG) return 'cvf-tile-zpng';
  if (codecId === CODEC_LZ4) return 'cvf-tile-lz4';
  throw new Error(`Unsupported CVF codec id: ${codecId}`);
}

/**
 * Encodes 16-byte `screen.cvf` Little-Endian header:
 * Magic `"CVCF"` (4B) + Version `1` (u16) + Codec (u16) + Width (u32) + Height (u32).
 */
export function encodeCvfHeader({ codec, width, height }) {
  const buf = new Uint8Array(CVCF_HEADER_BYTES);
  buf[0] = 0x43; // C
  buf[1] = 0x56; // V
  buf[2] = 0x43; // C
  buf[3] = 0x46; // F
  const view = new DataView(buf.buffer);
  view.setUint16(4, CVCF_VERSION, true);
  view.setUint16(6, codec, true);
  view.setUint32(8, width >>> 0, true);
  view.setUint32(12, height >>> 0, true);
  return buf;
}

export function decodeCvfHeader(bytes) {
  if (!bytes || bytes.length < CVCF_HEADER_BYTES) {
    throw new Error('screen.cvf header too short.');
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== CVCF_MAGIC) {
    throw new Error(`Invalid screen.cvf magic: "${magic}"`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== CVCF_VERSION) {
    throw new Error(`Unsupported screen.cvf version: ${version}`);
  }
  const codec = view.getUint16(6, true);
  const width = view.getUint32(8, true);
  const height = view.getUint32(12, true);
  return { magic, version, codec, encoding: encodingFromCodecId(codec), width, height };
}

/**
 * Keyframe chunk: `[chunkType=2 (u8), tileCount=1 (u16), reserved=0 (u8), payloadBytes (u32)]` + payload.
 */
export function encodeKeyframeChunk(payloadBytes) {
  const chunk = new Uint8Array(8 + payloadBytes.length);
  const view = new DataView(chunk.buffer);
  chunk[0] = FRAME_KEYFRAME;
  view.setUint16(1, 1, true);
  chunk[3] = 0;
  view.setUint32(4, payloadBytes.length >>> 0, true);
  chunk.set(payloadBytes, 8);
  return chunk;
}

/**
 * Delta chunk: `[chunkType=1 (u8), tileCount (u16), reserved=0 (u8), payloadBytes (u32)]`
 * followed by `tileCount` records `[col: u16, row: u16, tileLen: u32, tileBytes...]`.
 */
export function encodeDeltaChunk(encodedTiles) {
  let payloadBytes = 0;
  for (const t of encodedTiles) {
    payloadBytes += 8 + t.bytes.length;
  }
  const chunk = new Uint8Array(8 + payloadBytes);
  const view = new DataView(chunk.buffer);
  chunk[0] = FRAME_DELTA_TILES;
  view.setUint16(1, encodedTiles.length, true);
  chunk[3] = 0;
  view.setUint32(4, payloadBytes >>> 0, true);

  let pos = 8;
  for (const t of encodedTiles) {
    view.setUint16(pos, t.col, true);
    view.setUint16(pos + 2, t.row, true);
    view.setUint32(pos + 4, t.bytes.length >>> 0, true);
    chunk.set(t.bytes, pos + 8);
    pos += 8 + t.bytes.length;
  }
  return chunk;
}

export function decodeChunk(chunkBytes) {
  return decodeChunkAt(chunkBytes, 0, chunkBytes.length, { allowOffsetZero: true });
}

export function decodeChunkAt(streamBytes, offset, length, { allowOffsetZero = false } = {}) {
  if ((!allowOffsetZero && offset < CVCF_HEADER_BYTES) || offset < 0 || offset + 8 > streamBytes.length || offset + length > streamBytes.length) {
    throw new Error(`Invalid CVF chunk bounds offset=${offset} length=${length}`);
  }
  const view = new DataView(streamBytes.buffer, streamBytes.byteOffset + offset, length);
  const chunkType = streamBytes[offset];
  const tileCount = view.getUint16(1, true);
  const payloadBytes = view.getUint32(4, true);
  if (8 + payloadBytes > length) {
    throw new Error(`Corrupt CVF chunk payload size: ${payloadBytes} > ${length - 8}`);
  }
  if (chunkType === FRAME_KEYFRAME) {
    return {
      chunkType,
      payload: streamBytes.subarray(offset + 8, offset + 8 + payloadBytes),
    };
  }
  if (chunkType === FRAME_DELTA_TILES) {
    const tiles = [];
    let pos = 8;
    const end = 8 + payloadBytes;
    for (let i = 0; i < tileCount; i += 1) {
      if (pos + 8 > end) throw new Error('Corrupt delta tile header in screen.cvf');
      const col = view.getUint16(pos, true);
      const row = view.getUint16(pos + 2, true);
      const tileLen = view.getUint32(pos + 4, true);
      pos += 8;
      if (pos + tileLen > end) throw new Error('Corrupt delta tile payload in screen.cvf');
      tiles.push({
        col,
        row,
        bytes: streamBytes.subarray(offset + pos, offset + pos + tileLen),
      });
      pos += tileLen;
    }
    return { chunkType, tiles };
  }
  throw new Error(`Unknown CVF chunkType: ${chunkType}`);
}

/**
 * Encodes one 24-byte LE `frames.idx` entry:
 * `tMs: u32 (@0), kind: u8 (@4), reserved[3] (@5), keyframeIndex: u32 (@8), offset: u64 (@12), length: u32 (@20)`
 */
export function encodeIndexRecord({ tMs, kind, keyframeIndex, offset, length }) {
  const buf = new Uint8Array(INDEX_RECORD_BYTES);
  const view = new DataView(buf.buffer);
  view.setUint32(0, Math.max(0, Math.round(tMs)) >>> 0, true);
  buf[4] = kind & 0xff;
  view.setUint32(8, keyframeIndex >>> 0, true);
  view.setBigUint64(12, BigInt(offset), true);
  view.setUint32(20, length >>> 0, true);
  return buf;
}

export function decodeIndexRecords(bytes) {
  if (!bytes || bytes.length === 0) return [];
  // Support optional JSONL index as specified in CVCAP_PROTOCOL.md Section 3.3
  let first = 0;
  while (first < bytes.length && (bytes[first] === 0x20 || bytes[first] === 0x09 || bytes[first] === 0x0a || bytes[first] === 0x0d)) {
    first += 1;
  }
  if (first < bytes.length && bytes[first] === 0x7b /* '{' */) {
    const text = new TextDecoder().decode(bytes);
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const obj = JSON.parse(line);
        const kind = typeof obj.kind === 'number'
          ? obj.kind
          : obj.kind === 'KEYFRAME'
            ? FRAME_KEYFRAME
            : obj.kind === 'DELTA_TILES'
              ? FRAME_DELTA_TILES
              : FRAME_SKIP;
        return {
          tMs: Number(obj.tMs),
          kind,
          keyframeIndex: Number(obj.keyframeIndex),
          offset: Number(obj.offset || 0),
          length: Number(obj.length || 0),
        };
      });
  }

  if (bytes.length % INDEX_RECORD_BYTES !== 0) {
    throw new Error(`Invalid frames.idx size ${bytes.length} (expected multiple of ${INDEX_RECORD_BYTES})`);
  }
  const count = bytes.length / INDEX_RECORD_BYTES;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const base = i * INDEX_RECORD_BYTES;
    entries[i] = {
      tMs: view.getUint32(base, true),
      kind: bytes[base + 4],
      keyframeIndex: view.getUint32(base + 8, true),
      offset: Number(view.getBigUint64(base + 12, true)),
      length: view.getUint32(base + 20, true),
    };
  }
  return entries;
}

export function findFrameIndexAt(entries, timeMs) {
  if (!entries || entries.length === 0) return -1;
  const target = Math.max(0, Number(timeMs) || 0);
  if (target <= entries[0].tMs) return 0;
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const t = entries[mid].tMs;
    if (t === target) {
      // Advance to the last frame matching tMs
      let idx = mid;
      while (idx + 1 < entries.length && entries[idx + 1].tMs <= target) idx += 1;
      return idx;
    }
    if (t < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(0, hi);
}

/**
 * Formats decoded `frames.idx` entries as readable JSON Lines for debugging/inspection.
 */
export function dumpFramesIndexJsonl(entries) {
  const kindLabel = (k) => (k === FRAME_KEYFRAME ? 'KEYFRAME' : k === FRAME_DELTA_TILES ? 'DELTA_TILES' : 'SKIP');
  return (Array.isArray(entries) ? entries : [])
    .map((e) => JSON.stringify({
      tMs: e.tMs,
      kind: kindLabel(e.kind),
      keyframeIndex: e.keyframeIndex,
      offset: e.offset,
      length: e.length,
    }))
    .join('\n') + (entries?.length ? '\n' : '');
}

