import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { DEFAULT_TILE_SIZE, FRAME_KEYFRAME } from './constants.js';
import { interpolateCursorAt } from './cursor.js';
import { CvcapFrameDecoder } from './decoder.js';
import {
  defaultEditRecipe,
  normalizeEditRecipe,
  validateCursorSample,
  validateEditRecipe,
  validateEventRecord,
  validateManifest,
} from './schema.js';
import { codecIdFromEncoding, decodeCvfHeader, decodeIndexRecords } from './tile-diff.js';

function parseJsonLines(text) {
  if (!text || !text.trim()) return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function resolveInsidePackage(packageDir, relPath) {
  if (!relPath || typeof relPath !== 'string') return null;
  const full = resolve(packageDir, relPath);
  const root = resolve(packageDir);
  if (full !== root && !full.startsWith(`${root}/`) && !full.startsWith(`${root}\\`)) {
    throw new Error(`Invalid package-relative track path: ${relPath}`);
  }
  return full;
}

async function decodeMkvFfv1Frame(mkvPath, timeMs, width, height) {
  const ffmpeg = process.env.CLICKVIDEO_FFMPEG_PATH?.trim() || 'ffmpeg';
  const sec = (Math.max(0, Number(timeMs) || 0) / 1000).toFixed(3);
  return new Promise((resolveFrame, reject) => {
    const child = spawn(
      ffmpeg,
      ['-v', 'error', '-ss', sec, '-i', mkvPath, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    const out = [];
    let err = '';
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => { err += c.toString(); });
    child.on('error', (e) => reject(e));
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg mkv-ffv1 seek failed (${code}): ${err.trim()}`));
      const buf = Buffer.concat(out);
      const data = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      if (data.length < width * height * 4) {
        return reject(new Error(`Incomplete FFV1 frame buffer: ${data.length}`));
      }
      resolveFrame({
        tMs: Math.round(Number(timeMs) || 0),
        requestedMs: Math.max(0, Number(timeMs) || 0),
        frameIndex: 0,
        width,
        height,
        data: data.subarray(0, width * height * 4),
      });
    });
  });
}

/**
 * Validates the structure and headers of a `.cvcap` directory package.
 * @param {string} packageDir
 * @returns {Promise<{ ok: boolean, errors: string[] }>}
 */
export async function validateCvcap(packageDir) {
  const errors = [];
  const dir = resolve(String(packageDir || ''));
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { ok: false, errors: [`Package directory does not exist: ${dir}`] };
  }

  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return { ok: false, errors: ['Missing manifest.json'] };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return { ok: false, errors: [`Invalid JSON in manifest.json: ${err.message}`] };
  }

  const mCheck = validateManifest(manifest);
  errors.push(...mCheck.errors);
  if (!mCheck.ok) return { ok: false, errors };

  if (manifest.video.encoding === 'mkv-ffv1') {
    const mkvPath = resolveInsidePackage(dir, manifest.tracks?.screenStream || 'screen/screen.mkv');
    if (!mkvPath || !existsSync(mkvPath)) errors.push('Missing mkv-ffv1 screen stream file');
  } else {
    const idxPath = resolveInsidePackage(dir, manifest.tracks.framesIndex);
    const cvfPath = resolveInsidePackage(dir, manifest.tracks.screenStream);
    if (!idxPath || !existsSync(idxPath)) {
      errors.push(`Missing frames index: ${manifest.tracks.framesIndex}`);
    }
    if (!cvfPath || !existsSync(cvfPath)) {
      errors.push(`Missing screen stream: ${manifest.tracks.screenStream}`);
    }
    if (idxPath && cvfPath && existsSync(idxPath) && existsSync(cvfPath)) {
      try {
        const cvfStats = statSync(cvfPath);
        const fh = await openFile(cvfPath, 'r');
        try {
          const headerBuf = new Uint8Array(16);
          await fh.read(headerBuf, 0, 16, 0);
          const header = decodeCvfHeader(headerBuf);
          if (header.width !== manifest.video.width || header.height !== manifest.video.height) {
            errors.push(`screen.cvf dimensions (${header.width}x${header.height}) != manifest (${manifest.video.width}x${manifest.video.height})`);
          }
          if (header.encoding !== manifest.video.encoding) {
            errors.push(`screen.cvf encoding "${header.encoding}" != manifest "${manifest.video.encoding}"`);
          }
        } finally {
          await fh.close();
        }

        const entries = decodeIndexRecords(readFileSync(idxPath));
        if (entries.length !== manifest.video.frameCount) {
          errors.push(`frames.idx entry count (${entries.length}) != manifest.video.frameCount (${manifest.video.frameCount})`);
        }
        let prevT = -1;
        for (let i = 0; i < entries.length; i += 1) {
          const e = entries[i];
          if (e.tMs < prevT) {
            errors.push(`frames.idx timestamp not monotonic at index ${i} (${e.tMs} < ${prevT})`);
            break;
          }
          prevT = e.tMs;
          if (e.keyframeIndex >= entries.length || entries[e.keyframeIndex].kind !== FRAME_KEYFRAME) {
            errors.push(`frames.idx entry ${i} points to invalid keyframeIndex ${e.keyframeIndex}`);
            break;
          }
          if (e.offset + e.length > cvfStats.size) {
            errors.push(`frames.idx entry ${i} exceeds screen.cvf size (${e.offset + e.length} > ${cvfStats.size})`);
            break;
          }
        }
      } catch (err) {
        errors.push(`Stream validation failed: ${err.message}`);
      }
    }
  }

  if (manifest.tracks.cursor) {
    const cursorPath = resolveInsidePackage(dir, manifest.tracks.cursor);
    if (!existsSync(cursorPath)) {
      errors.push(`Missing cursor track: ${manifest.tracks.cursor}`);
    } else {
      try {
        const samples = parseJsonLines(readFileSync(cursorPath, 'utf8'));
        for (let i = 0; i < samples.length; i += 1) {
          const res = validateCursorSample(samples[i]);
          if (!res.ok) {
            errors.push(`cursor.jsonl line ${i + 1}: ${res.errors.join('; ')}`);
            break;
          }
        }
      } catch (err) {
        errors.push(`Invalid cursor.jsonl: ${err.message}`);
      }
    }
  }

  if (manifest.tracks.events) {
    const eventsPath = resolveInsidePackage(dir, manifest.tracks.events);
    if (!existsSync(eventsPath)) {
      errors.push(`Missing events track: ${manifest.tracks.events}`);
    } else {
      try {
        const events = parseJsonLines(readFileSync(eventsPath, 'utf8'));
        for (let i = 0; i < events.length; i += 1) {
          const res = validateEventRecord(events[i]);
          if (!res.ok) {
            errors.push(`events.jsonl line ${i + 1}: ${res.errors.join('; ')}`);
            break;
          }
        }
      } catch (err) {
        errors.push(`Invalid events.jsonl: ${err.message}`);
      }
    }
  }

  if (manifest.tracks.edit) {
    const editPath = resolveInsidePackage(dir, manifest.tracks.edit);
    if (existsSync(editPath)) {
      try {
        const editObj = JSON.parse(readFileSync(editPath, 'utf8'));
        const eCheck = validateEditRecipe(editObj);
        errors.push(...eCheck.errors);
      } catch (err) {
        errors.push(`Invalid edit.json: ${err.message}`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Opens a `.cvcap` package directory and returns a deterministic `CvcapReader`.
 * @param {string} packageDir
 * @param {{ cacheFrames?: number }} [options]
 */
export async function openCvcap(packageDir, options = {}) {
  const dir = resolve(String(packageDir || ''));
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`Invalid .cvcap package (missing manifest.json): ${dir}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const mCheck = validateManifest(manifest);
  if (!mCheck.ok) {
    throw new Error(`Invalid .cvcap manifest: ${mCheck.errors.join('; ')}`);
  }

  const cursorPath = manifest.tracks.cursor ? resolveInsidePackage(dir, manifest.tracks.cursor) : null;
  const cursorSamples = cursorPath && existsSync(cursorPath)
    ? parseJsonLines(readFileSync(cursorPath, 'utf8')).sort((a, b) => a.t - b.t)
    : [];

  const eventsPath = manifest.tracks.events ? resolveInsidePackage(dir, manifest.tracks.events) : null;
  const events = eventsPath && existsSync(eventsPath)
    ? parseJsonLines(readFileSync(eventsPath, 'utf8')).sort((a, b) => a.t - b.t)
    : [];

  const editPath = resolveInsidePackage(dir, manifest.tracks.edit || 'edit.json');

  let decoder = null;
  let cvfHandle = null;
  const isFfv1 = manifest.video.encoding === 'mkv-ffv1';
  const mkvPath = isFfv1 ? resolveInsidePackage(dir, manifest.tracks.screenStream || 'screen/screen.mkv') : null;

  if (!isFfv1) {
    const idxPath = resolveInsidePackage(dir, manifest.tracks.framesIndex);
    const cvfPath = resolveInsidePackage(dir, manifest.tracks.screenStream);
    const entries = decodeIndexRecords(readFileSync(idxPath));
    cvfHandle = await openFile(cvfPath, 'r');

    const headerBuf = new Uint8Array(16);
    await cvfHandle.read(headerBuf, 0, 16, 0);
    const header = decodeCvfHeader(headerBuf);
    const codec = codecIdFromEncoding(header.encoding);

    decoder = new CvcapFrameDecoder({
      width: manifest.video.width,
      height: manifest.video.height,
      tileSize: manifest.video.tileSize || DEFAULT_TILE_SIZE,
      codec,
      entries,
      cacheFrames: options.cacheFrames ?? 64,
      readChunkBytes: async (offset, length) => {
        const out = new Uint8Array(length);
        let filled = 0;
        while (filled < length) {
          const { bytesRead } = await cvfHandle.read(out, filled, length - filled, offset + filled);
          if (bytesRead === 0) {
            throw new Error(`Unexpected EOF reading screen.cvf at offset=${offset + filled}`);
          }
          filled += bytesRead;
        }
        return out;
      },
    });
  }

  return {
    manifest,
    durationMs: manifest.video.durationMs,

    async getFrameAt(timeMs) {
      if (isFfv1) {
        return decodeMkvFfv1Frame(mkvPath, timeMs, manifest.video.width, manifest.video.height);
      }
      return decoder.getFrameAt(timeMs);
    },

    getCursorAt(timeMs) {
      return interpolateCursorAt(cursorSamples, timeMs);
    },

    async getEvents(range = {}) {
      const startMs = Number.isFinite(Number(range?.startMs)) ? Number(range.startMs) : -Infinity;
      const endMs = Number.isFinite(Number(range?.endMs)) ? Number(range.endMs) : Infinity;
      return events.filter((ev) => ev.t >= startMs && ev.t <= endMs);
    },

    getMediaPaths() {
      const resolveExisting = (rel) => {
        const abs = resolveInsidePackage(dir, rel);
        return abs && existsSync(abs) ? abs : null;
      };
      return {
        micAudio: resolveExisting(manifest.tracks.micAudio),
        systemAudio: resolveExisting(manifest.tracks.systemAudio),
        camera: resolveExisting(manifest.tracks.camera),
      };
    },

    async getEditRecipe() {
      if (!editPath || !existsSync(editPath)) {
        return defaultEditRecipe();
      }
      const parsed = JSON.parse(readFileSync(editPath, 'utf8'));
      return normalizeEditRecipe(parsed);
    },

    async saveEditRecipe(recipe) {
      const normalized = normalizeEditRecipe(recipe);
      const tmpPath = `${editPath}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8');
      renameSync(tmpPath, editPath);
    },

    async close() {
      decoder?.close();
      if (cvfHandle) {
        await cvfHandle.close();
        cvfHandle = null;
      }
    },
  };
}
