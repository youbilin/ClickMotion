import { openSync, writeSync, closeSync, mkdirSync, writeFileSync, renameSync, copyFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  CODEC_QOI,
  CODEC_WEBP,
  CODEC_ZPNG,
  CODEC_LZ4,
  CVCAP_SCHEMA,
  DEFAULT_KEYFRAME_INTERVAL_MS,
  DEFAULT_TILE_SIZE,
  DELTA_TILE_RATIO_LIMIT,
  FRAME_DELTA_TILES,
  FRAME_KEYFRAME,
  FRAME_SKIP,
} from './constants.js';
import { encodeQoi } from './codecs/qoi.js';
import { encodeWebp } from './codecs/webp.js';
import { encodeZpng } from './codecs/zpng.js';
import { encodeLz4 } from './codecs/lz4.js';
import { startFfv1Encoder } from './ffv1.js';
import { clusterEventsToZooms } from './cursor.js';
import { defaultEditRecipe, normalizeEditRecipe } from './schema.js';
import {
  codecIdFromEncoding,
  computeDirtyTiles,
  encodeCvfHeader,
  encodeDeltaChunk,
  encodeIndexRecord,
  encodeKeyframeChunk,
  extractTileRgba,
} from './tile-diff.js';

function atomicWriteFile(targetPath, data) {
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, data);
  renameSync(tmpPath, targetPath);
}

/**
 * Streaming `.cvcap` lossless capture package writer (Node.js).
 */
export class CvcapWriter {
  /**
   * @param {string} packageDir
   * @param {object} options
   */
  constructor(packageDir, options = {}) {
    this.packageDir = resolve(packageDir);
    this.id = options.id || `cap_${Date.now()}`;
    this.shotId = options.shotId ?? null;
    this.createdAt = options.createdAt ?? Date.now();
    this.source = {
      mode: options.source?.mode || 'window',
      appName: options.source?.appName || '',
      windowTitle: options.source?.windowTitle || '',
      os: options.source?.os || 'windows',
    };
    this.width = Math.max(2, Math.trunc(Number(options.width) || 1920));
    this.height = Math.max(2, Math.trunc(Number(options.height) || 1080));
    this.dpiScale = Number(options.dpiScale) || 1;
    this.nominalFps = Math.max(1, Math.trunc(Number(options.nominalFps) || 60));
    this.encoding = options.encoding || 'cvf-tile-webp';
    this.codec = this.encoding === 'mkv-ffv1' ? null : codecIdFromEncoding(this.encoding);
    this.tileSize = Math.max(16, Math.trunc(Number(options.tileSize) || DEFAULT_TILE_SIZE));
    this.keyframeIntervalMs = Math.max(250, Math.trunc(Number(options.keyframeIntervalMs) || DEFAULT_KEYFRAME_INTERVAL_MS));
    this.editRecipe = normalizeEditRecipe(options.edit || defaultEditRecipe());

    mkdirSync(join(this.packageDir, 'screen'), { recursive: true });
    mkdirSync(join(this.packageDir, 'audio'), { recursive: true });

    this.cvfPath = join(this.packageDir, 'screen', 'screen.cvf');
    this.idxPath = join(this.packageDir, 'screen', 'frames.idx');
    this.cursorPath = join(this.packageDir, 'cursor.jsonl');
    this.eventsPath = join(this.packageDir, 'events.jsonl');

    this.mkvPath = join(this.packageDir, 'screen', 'screen.mkv');
    this.cvfFd = null;
    this.idxFd = null;
    this.ffv1 = null;
    if (this.encoding === 'mkv-ffv1') {
      this.ffv1 = startFfv1Encoder({ outputPath: this.mkvPath, width: this.width, height: this.height, nominalFps: this.nominalFps });
      this.cvfOffset = 0;
    } else {
      this.cvfFd = openSync(this.cvfPath, 'w');
      this.idxFd = openSync(this.idxPath, 'w');
      const header = encodeCvfHeader({ codec: this.codec, width: this.width, height: this.height });
      writeSync(this.cvfFd, header);
      this.cvfOffset = header.length;
    }

    this.prevRgba = null;
    this.frameCount = 0;
    this.lastKeyframeIdx = 0;
    this.lastKeyframeMs = -1;
    this.lastTMs = 0;
    this.cursorLines = [];
    this.eventRecords = [];
    this.micAudioRel = null;
    this.systemAudioRel = null;
    this.cameraRel = null;
    this.closed = false;
  }

  async _encodeRgba(rgba, width, height) {
    if (this.codec === CODEC_QOI) {
      return encodeQoi(rgba, width, height);
    }
    if (this.codec === CODEC_WEBP) {
      return encodeWebp(rgba, width, height);
    }
    if (this.codec === CODEC_ZPNG) {
      return encodeZpng(rgba, width, height);
    }
    if (this.codec === CODEC_LZ4) {
      return encodeLz4(rgba, width, height);
    }
    throw new Error(`Unsupported codec ${this.codec}`);
  }

  /**
   * Writes one RGBA frame at `tMs`. Returns frame classification & bytes written to `screen.cvf`.
   * @param {number} tMs
   * @param {Uint8Array | Uint8ClampedArray} rgba
   */
  async writeFrame(tMs, rgba) {
    if (this.closed) throw new Error('CvcapWriter is already finalized.');
    const t = Math.max(0, Math.round(Number(tMs) || 0));
    const expectedLen = this.width * this.height * 4;
    if (!rgba || rgba.length < expectedLen) {
      throw new Error(`Frame RGBA buffer too small: got ${rgba?.length || 0}, expected ${expectedLen}`);
    }
    const curr = rgba.length === expectedLen ? new Uint8Array(rgba) : new Uint8Array(rgba.subarray(0, expectedLen));

    if (this.encoding === 'mkv-ffv1') {
      await this.ffv1.writeFrame(curr, expectedLen);
      const frameIdx = this.frameCount;
      this.frameCount += 1;
      if (t > this.lastTMs) this.lastTMs = t;
      return { frameIndex: frameIdx, tMs: t, kind: FRAME_KEYFRAME, dirtyCount: 1, totalTiles: 1, bytesWritten: 0 };
    }

    const { dirtyTiles, totalTiles } = computeDirtyTiles(this.prevRgba, curr, this.width, this.height, this.tileSize);
    const frameIdx = this.frameCount;

    let kind;
    let offset = 0;
    let length = 0;

    if (this.prevRgba && dirtyTiles.length === 0) {
      kind = FRAME_SKIP;
      // 0 bytes written to screen.cvf!
    } else {
      const maxDeltaTiles = Math.floor(totalTiles * DELTA_TILE_RATIO_LIMIT);
      const needsKeyframe =
        !this.prevRgba ||
        dirtyTiles.length > maxDeltaTiles ||
        t - this.lastKeyframeMs >= this.keyframeIntervalMs;

      if (needsKeyframe) {
        kind = FRAME_KEYFRAME;
        const payload = await this._encodeRgba(curr, this.width, this.height);
        const chunk = encodeKeyframeChunk(payload);
        offset = this.cvfOffset;
        length = chunk.length;
        writeSync(this.cvfFd, chunk);
        this.cvfOffset += length;
        this.lastKeyframeIdx = frameIdx;
        this.lastKeyframeMs = t;
      } else {
        kind = FRAME_DELTA_TILES;
        const encodedTiles = await Promise.all(
          dirtyTiles.map(async (tile) => {
            const tileRgba = extractTileRgba(curr, this.width, tile.x, tile.y, tile.w, tile.h);
            const bytes = await this._encodeRgba(tileRgba, tile.w, tile.h);
            return { col: tile.col, row: tile.row, bytes };
          }),
        );
        const chunk = encodeDeltaChunk(encodedTiles);
        offset = this.cvfOffset;
        length = chunk.length;
        writeSync(this.cvfFd, chunk);
        this.cvfOffset += length;
      }
      this.prevRgba = curr;
    }

    const idxRec = encodeIndexRecord({
      tMs: t,
      kind,
      keyframeIndex: this.lastKeyframeIdx,
      offset,
      length,
    });
    writeSync(this.idxFd, idxRec);

    this.frameCount += 1;
    if (t > this.lastTMs) this.lastTMs = t;
    return { frameIndex: frameIdx, tMs: t, kind, dirtyCount: dirtyTiles.length, totalTiles, bytesWritten: length };
  }

  pushCursor(sample) {
    this.cursorLines.push(JSON.stringify({
      t: Math.max(0, Math.round(Number(sample.t) || 0)),
      nx: Number(sample.nx) || 0,
      ny: Number(sample.ny) || 0,
      visible: Boolean(sample.visible),
      shape: sample.shape || 'arrow',
      down: Boolean(sample.down),
    }));
  }

  pushEvent(event) {
    const rec = {
      t: Math.max(0, Math.round(Number(event.t) || 0)),
      kind: event.kind || 'click',
      nx: Number(event.nx) || 0,
      ny: Number(event.ny) || 0,
      ...(Array.isArray(event.keys) ? { keys: event.keys } : {}),
      ...(Number.isFinite(Number(event.deltaY)) ? { deltaY: Number(event.deltaY) } : {}),
      ...(event.target ? { target: event.target } : {}),
    };
    this.eventRecords.push(rec);
  }

  attachAudio({ micAudioPath = null, systemAudioPath = null } = {}) {
    if (micAudioPath && existsSync(micAudioPath)) {
      const dst = join(this.packageDir, 'audio', 'mic.wav');
      copyFileSync(micAudioPath, dst);
      this.micAudioRel = 'audio/mic.wav';
    }
    if (systemAudioPath && existsSync(systemAudioPath)) {
      const dst = join(this.packageDir, 'audio', 'system.wav');
      copyFileSync(systemAudioPath, dst);
      this.systemAudioRel = 'audio/system.wav';
    }
  }

  async finish({ durationMs, autoZoom = true } = {}) {
    if (this.closed) return null;
    this.closed = true;
    if (this.encoding === 'mkv-ffv1') {
      await this.ffv1.finish();
    } else {
      closeSync(this.cvfFd);
      closeSync(this.idxFd);
    }

    const frameStepMs = Math.round(1000 / this.nominalFps);
    const totalDurationMs = Math.max(0, Math.round(Number(durationMs) || (this.lastTMs + (this.frameCount > 0 ? frameStepMs : 0))));

    writeFileSync(this.cursorPath, this.cursorLines.length ? `${this.cursorLines.join('\n')}\n` : '', 'utf8');
    writeFileSync(
      this.eventsPath,
      this.eventRecords.length ? `${this.eventRecords.map((e) => JSON.stringify(e)).join('\n')}\n` : '',
      'utf8',
    );

    if (autoZoom && this.editRecipe.zooms.length === 0 && this.eventRecords.length > 0) {
      this.editRecipe.zooms = clusterEventsToZooms(this.eventRecords, totalDurationMs);
    }
    // Auto-add password redactions if any event targeted a password input
    for (const ev of this.eventRecords) {
      if (ev.target?.isPassword && ev.target?.bbox) {
        const b = ev.target.bbox;
        const already = this.editRecipe.redactions.some(
          (r) => Math.abs(r.x - b.x) < 0.01 && Math.abs(r.y - b.y) < 0.01,
        );
        if (!already) {
          this.editRecipe.redactions.push({
            id: `red_pwd_${this.editRecipe.redactions.length + 1}`,
            x: b.x,
            y: b.y,
            w: b.w,
            h: b.h,
            mode: 'blur',
            startMs: 0,
            endMs: totalDurationMs,
          });
        }
      }
    }

    const manifest = {
      schema: CVCAP_SCHEMA,
      id: this.id,
      shotId: this.shotId,
      createdAt: this.createdAt,
      source: this.source,
      video: {
        width: this.width,
        height: this.height,
        dpiScale: this.dpiScale,
        nominalFps: this.nominalFps,
        durationMs: totalDurationMs,
        encoding: this.encoding,
        tileSize: this.tileSize,
        keyframeIntervalMs: this.keyframeIntervalMs,
        frameCount: this.frameCount,
      },
      tracks: {
        framesIndex: this.encoding === 'mkv-ffv1' ? null : 'screen/frames.idx',
        screenStream: this.encoding === 'mkv-ffv1' ? null : 'screen/screen.cvf',
        ...(this.encoding === 'mkv-ffv1' ? { screenMkv: 'screen/screen.mkv' } : {}),
        cursor: 'cursor.jsonl',
        events: 'events.jsonl',
        micAudio: this.micAudioRel || (existsSync(join(this.packageDir, 'audio', 'mic.wav')) ? 'audio/mic.wav' : null),
        systemAudio: this.systemAudioRel || (existsSync(join(this.packageDir, 'audio', 'system.wav')) ? 'audio/system.wav' : null),
        camera: this.cameraRel,
        edit: 'edit.json',
      },
    };

    atomicWriteFile(join(this.packageDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    atomicWriteFile(join(this.packageDir, 'edit.json'), JSON.stringify(this.editRecipe, null, 2));

    return { manifest, edit: this.editRecipe, packageDir: this.packageDir };
  }
}
