import {
  CODEC_QOI,
  CODEC_WEBP,
  CODEC_ZPNG,
  CODEC_LZ4,
  DEFAULT_TILE_SIZE,
  FRAME_DELTA_TILES,
  FRAME_KEYFRAME,
  FRAME_SKIP,
} from './constants.js';
import { decodeQoi } from './codecs/qoi.js';
import { decodeWebp } from './codecs/webp.js';
import { decodeZpng } from './codecs/zpng.js';
import { decodeLz4 } from './codecs/lz4.js';
import { blitTileRgba, decodeChunk, findFrameIndexAt } from './tile-diff.js';

export class FrameLruCache {
  constructor(maxEntries = 64) {
    this.maxEntries = Math.max(4, Math.trunc(maxEntries) || 64);
    this.map = new Map();
  }

  has(key) {
    return this.map.has(key);
  }

  get(key) {
    if (!this.map.has(key)) return null;
    const val = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key, val) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, val);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      this.map.delete(oldestKey);
    }
  }

  clear() {
    this.map.clear();
  }
}

/**
 * Deterministic tiled frame restorer shared by Node CvcapReader and BrowserCvcapReader.
 */
export class CvcapFrameDecoder {
  /**
   * @param {object} opts
   * @param {number} opts.width
   * @param {number} opts.height
   * @param {number} opts.tileSize
   * @param {number} opts.codec
   * @param {Array<{tMs:number, kind:number, keyframeIndex:number, offset:number, length:number}>} opts.entries
   * @param {(offset: number, length: number) => Promise<Uint8Array>} opts.readChunkBytes
   * @param {number} [opts.cacheFrames=64]
   * @param {Function} [opts.wasmDecode] Synchronous tile decoder owned by the worker.
   */
  constructor({ width, height, tileSize = DEFAULT_TILE_SIZE, codec, entries, readChunkBytes, cacheFrames = 64, wasmDecode, readMkv }) {
    this.readMkv = readMkv;
    this.width = width;
    this.height = height;
    this.tileSize = tileSize || DEFAULT_TILE_SIZE;
    this.codec = codec;
    this.wasmDecode = wasmDecode;
    this.entries = entries;
    this.readChunkBytes = readChunkBytes;
    this.cache = new FrameLruCache(cacheFrames);
    this.dirtyTiles = null;
    this.cols = Math.ceil(width / this.tileSize);
    this.rows = Math.ceil(height / this.tileSize);
    this.inFlight = new Map();
  }

  async decodeTilePayload(bytes, width = this.width, height = this.height) {
    if (this.wasmDecode) {
      try {
        return this.wasmDecode(this.codec, bytes, width, height);
      } catch (error) {
        // A trapped instance cannot be reused. Format errors must still reach the caller.
        if (!(error instanceof WebAssembly.RuntimeError)) throw error;
        this.wasmDecode = null;
      }
    }
    if (this.codec === CODEC_QOI) {
      return decodeQoi(bytes);
    }
    if (this.codec === CODEC_WEBP) {
      return decodeWebp(bytes);
    }
    if (this.codec === CODEC_ZPNG) {
      return decodeZpng(bytes);
    }
    if (this.codec === CODEC_LZ4) {
      return decodeLz4(bytes);
    }
    throw new Error(`Unsupported CVF codec id: ${this.codec}`);
  }

  /** Resolves SKIP frames back to the last non-SKIP entry that mutated the framebuffer. */
  effectiveFrameIndex(targetIdx) {
    let idx = targetIdx;
    while (idx > 0 && this.entries[idx].kind === FRAME_SKIP) {
      idx -= 1;
    }
    return idx;
  }

  async getFrameAt(timeMs) {
    if (!this.entries.length) {
      throw new Error('Cannot decode frame: frames.idx is empty.');
    }
    const rawIdx = findFrameIndexAt(this.entries, timeMs);
    const targetEntry = this.entries[rawIdx];
    const renderIdx = this.effectiveFrameIndex(rawIdx);

    const cached = this.cache.get(renderIdx);
    if (cached) {
      return {
        tMs: targetEntry.tMs,
        requestedMs: Math.max(0, Number(timeMs) || 0),
        frameIndex: rawIdx,
        width: this.width,
        height: this.height,
        data: cached,
      };
    }

    if (this.inFlight.has(renderIdx)) {
      const data = await this.inFlight.get(renderIdx);
      return {
        tMs: targetEntry.tMs,
        requestedMs: Math.max(0, Number(timeMs) || 0),
        frameIndex: rawIdx,
        width: this.width,
        height: this.height,
        data,
      };
    }

    const work = this._restoreFrame(renderIdx);
    this.inFlight.set(renderIdx, work);
    try {
      const data = await work;
      return {
        tMs: targetEntry.tMs,
        requestedMs: Math.max(0, Number(timeMs) || 0),
        frameIndex: rawIdx,
        width: this.width,
        height: this.height,
        data,
      };
    } finally {
      this.inFlight.delete(renderIdx);
    }
  }

  // The caller supplies the index actually presented, never the last requested index.
  // Missing history (e.g. eviction, switching decoders) always requires a full refresh.
  _updateRegions(base, target) {
    const full = [{ x: 0, y: 0, w: this.width, h: this.height }];
    if (!Number.isInteger(base) || base < 0 || base > target) return full;
    const tiles = new Map();
    for (let i = base + 1; i <= target; i++) {
      if (this.entries[i].kind === FRAME_SKIP) continue;
      const dirty = this.dirtyTiles.get(i);
      if (!dirty) return full;
      for (const tile of dirty) tiles.set(tile.y * this.width + tile.x, tile);
    }
    return [...tiles.values()];
  }

  /** Pack only the changed RGBA rectangles, each with tightly packed rows. */
  async getFrameUpdateAt(timeMs, baseFrameIndex, allocate = (size) => new Uint8Array(size)) {
    this.dirtyTiles ??= new FrameLruCache(this.cache.maxEntries);
    const frame = await this.getFrameAt(timeMs);
    let size = 0;
    const regions = this._updateRegions(baseFrameIndex, frame.frameIndex).map((tile) => {
      const offset = size;
      size += tile.w * tile.h * 4;
      return { ...tile, offset };
    });
    const data = allocate(size);
    for (const { x, y, w, h, offset } of regions) {
      const start = (y * this.width + x) * 4;
      if (w === this.width) {
        data.set(frame.data.subarray(start, start + w * h * 4), offset);
        continue;
      }
      for (let dy = 0; dy < h; dy++) {
        const row = start + dy * this.width * 4;
        data.set(frame.data.subarray(row, row + w * 4), offset + dy * w * 4);
      }
    }
    return { ...frame, regions, data };
  }

  async _restoreFrame(renderIdx) {
    const entry = this.entries[renderIdx];
    if (this.readMkv && entry.kind === FRAME_KEYFRAME && entry.length === 0) {
      const frame = await this.readMkv(entry.offset);
      this.cache.set(renderIdx, frame);
      return frame;
    }
    const kfIdx = entry.kind === FRAME_KEYFRAME ? renderIdx : entry.keyframeIndex;

    // Look backward within [kfIdx .. renderIdx] for the nearest cached frame to minimize replay work.
    let baseIdx = -1;
    let workBuf = null;
    for (let j = renderIdx; j >= kfIdx; j -= 1) {
      const hit = this.cache.get(j);
      if (hit) {
        baseIdx = j;
        workBuf = new Uint8Array(hit);
        break;
      }
    }

    if (baseIdx === -1) {
      const kfEntry = this.entries[kfIdx];
      if (!kfEntry || kfEntry.kind !== FRAME_KEYFRAME) {
        throw new Error(`Invalid keyframe anchor ${kfIdx} for frame ${renderIdx}`);
      }
      const chunkBytes = await this.readChunkBytes(kfEntry.offset, kfEntry.length);
      const chunk = decodeChunk(chunkBytes);
      if (chunk.chunkType !== FRAME_KEYFRAME) {
        throw new Error(`Expected KEYFRAME chunk at index ${kfIdx}`);
      }
      const decoded = await this.decodeTilePayload(chunk.payload);
      if (decoded.width !== this.width || decoded.height !== this.height) {
        throw new Error(
          `Keyframe dimensions ${decoded.width}x${decoded.height} mismatch stream ${this.width}x${this.height}`,
        );
      }
      this.cache.set(kfIdx, decoded.rgba);
      if (kfIdx === renderIdx) return decoded.rgba;
      workBuf = new Uint8Array(decoded.rgba);
      baseIdx = kfIdx;
    }

    for (let i = baseIdx + 1; i <= renderIdx; i += 1) {
      const cur = this.entries[i];
      if (cur.kind === FRAME_SKIP) continue;
      if (cur.kind === FRAME_KEYFRAME) {
        const chunkBytes = await this.readChunkBytes(cur.offset, cur.length);
        const chunk = decodeChunk(chunkBytes);
        const decoded = await this.decodeTilePayload(chunk.payload);
        workBuf = new Uint8Array(decoded.rgba);
        this.cache.set(i, new Uint8Array(workBuf));
        continue;
      }
      if (cur.kind === FRAME_DELTA_TILES) {
        const chunkBytes = await this.readChunkBytes(cur.offset, cur.length);
        const chunk = decodeChunk(chunkBytes);
        if (chunk.chunkType !== FRAME_DELTA_TILES) {
          throw new Error(`Expected DELTA_TILES chunk at index ${i}`);
        }
        // Decode dirty tiles concurrently (helps WebP Canvas/async decode; instant for QOI).
        const decodedTiles = await Promise.all(
          chunk.tiles.map(async (tile) => {
            const x = tile.col * this.tileSize;
            const y = tile.row * this.tileSize;
            const expectedW = Math.min(this.tileSize, this.width - x);
            const expectedH = Math.min(this.tileSize, this.height - y);
            if (expectedW <= 0 || expectedH <= 0) throw new Error('Tile outside the CVF frame.');
            const decoded = await this.decodeTilePayload(tile.bytes, expectedW, expectedH);
            if (decoded.width !== expectedW || decoded.height !== expectedH) {
              throw new Error(
                `Tile (${tile.col},${tile.row}) size ${decoded.width}x${decoded.height} != ${expectedW}x${expectedH}`,
              );
            }
            return { rgba: decoded.rgba, x, y, w: expectedW, h: expectedH };
          }),
        );
        for (const t of decodedTiles) {
          blitTileRgba(workBuf, this.width, t.rgba, t.x, t.y, t.w, t.h);
        }
        this.dirtyTiles?.set(i, decodedTiles.map(({ x, y, w, h }) => ({ x, y, w, h })));
      }
    }

    this.cache.set(renderIdx, workBuf);
    return workBuf;
  }

  close() {
    this.wasmDecode = null;
    this.cache.clear();
    this.dirtyTiles?.clear();
    this.inFlight.clear();
  }
}
