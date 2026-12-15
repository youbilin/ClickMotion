import { CVCF_HEADER_BYTES, DEFAULT_TILE_SIZE } from './constants.js';
import { interpolateCursorAt } from './cursor.js';
import { CvcapFrameDecoder } from './decoder.js';
import { CvcapWorkerTransportError, createCvcapDecodeWorker } from './decode-worker-client.js';
import { defaultEditRecipe, normalizeEditRecipe, validateManifest } from './schema.js';
import { codecIdFromEncoding, decodeCvfHeader, decodeIndexRecords } from './tile-diff.js';

function parseJsonLines(text) {
  if (!text || !text.trim()) return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function toUint8Array(input) {
  if (!input) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Expected Uint8Array or ArrayBuffer');
}

/**
 * Creates a browser/WebView2-compatible `CvcapReader` from already-loaded buffers or HTTP URLs.
 */
export function openCvcapFromBuffers({
  manifest: rawManifest,
  framesIdx,
  screenCvf,
  cursorJsonl = '',
  eventsJsonl = '',
  editJson = null,
  mediaUrls = {},
  onSaveEdit = null,
  cacheFrames = 64,
  decodeInWorker = true,
  workerFactory,
} = {}) {
  const manifest = typeof rawManifest === 'string' ? JSON.parse(rawManifest) : rawManifest;
  const mCheck = validateManifest(manifest);
  if (!mCheck.ok) {
    throw new Error(`Invalid .cvcap manifest: ${mCheck.errors.join('; ')}`);
  }
  if (manifest.video.encoding === 'mkv-ffv1') {
    throw new Error('mkv-ffv1 packages require the Node/Rust FFmpeg reader and are not available in the browser buffer reader yet.');
  }

  const idxBytes = toUint8Array(framesIdx);
  const cvfBytes = toUint8Array(screenCvf);
  const header = decodeCvfHeader(cvfBytes.subarray(0, CVCF_HEADER_BYTES));
  const codec = codecIdFromEncoding(header.encoding);

  const cursorSamples = parseJsonLines(typeof cursorJsonl === 'string' ? cursorJsonl : new TextDecoder().decode(cursorJsonl))
    .sort((a, b) => a.t - b.t);
  const events = parseJsonLines(typeof eventsJsonl === 'string' ? eventsJsonl : new TextDecoder().decode(eventsJsonl))
    .sort((a, b) => a.t - b.t);

  let currentEdit = normalizeEditRecipe(
    typeof editJson === 'string' && editJson.trim()
      ? JSON.parse(editJson)
      : (editJson || defaultEditRecipe()),
  );

  const decoderOptions = {
    width: manifest.video.width,
    height: manifest.video.height,
    tileSize: manifest.video.tileSize || DEFAULT_TILE_SIZE,
    codec,
    cacheFrames,
    readChunkBytes(offset, length) {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
          offset < CVCF_HEADER_BYTES || length <= 0 || length > cvfBytes.length - offset) {
        throw new RangeError(`CVF chunk range ${offset}+${length} is outside the stream.`);
      }
      return cvfBytes.subarray(offset, offset + length);
    },
  };
  let decoder = null;
  let worker = null;
  let tryWorker = decodeInWorker && (workerFactory || typeof Worker === 'function');
  let closed = false;

  const getMainThreadDecoder = () => {
    decoder ??= new CvcapFrameDecoder({ ...decoderOptions, entries: decodeIndexRecords(idxBytes) });
    return decoder;
  };
  if (!tryWorker) getMainThreadDecoder();

  return {
    manifest,
    durationMs: manifest.video.durationMs,

    async getFrameAt(timeMs) {
      if (closed) throw new Error('CvcapReader is closed.');
      if (tryWorker) {
        tryWorker = false;
        try {
          worker = createCvcapDecodeWorker({ ...decoderOptions, framesIdx: idxBytes, workerFactory });
        } catch {
          // A browser policy can block Worker construction synchronously.
        }
      }
      if (worker) {
        try {
          return await worker.getFrameAt(timeMs);
        } catch (error) {
          if (closed) throw new Error('CvcapReader is closed.');
          if (!(error instanceof CvcapWorkerTransportError)) throw error;
          worker = null;
        }
      }
      return getMainThreadDecoder().getFrameAt(timeMs);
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
      return {
        micAudio: mediaUrls.micAudio || null,
        systemAudio: mediaUrls.systemAudio || null,
        camera: mediaUrls.camera || null,
      };
    },

    async getEditRecipe() {
      return currentEdit;
    },

    async saveEditRecipe(recipe) {
      currentEdit = normalizeEditRecipe(recipe);
      if (typeof onSaveEdit === 'function') {
        await onSaveEdit(currentEdit);
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      worker?.close();
      decoder?.close();
    },
  };
}

/**
 * Opens a `.cvcap` directory exposed over local loopback HTTP (e.g., ClickCapture WebView2 or ClickMotion Chromium stage).
 */
export async function openCvcapFromBaseUrl(baseUrl, options = {}) {
  const root = String(baseUrl || '').replace(/\/+$/, '');
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is required to open .cvcap from baseUrl');
  }

  const fetchJson = async (rel) => {
    const res = await fetchImpl(`${root}/${rel}`);
    if (!res.ok) throw new Error(`Failed to fetch ${rel}: ${res.status}`);
    return res.json();
  };
  const fetchTextOptional = async (rel) => {
    if (!rel) return '';
    const res = await fetchImpl(`${root}/${rel}`);
    if (!res.ok) return '';
    return res.text();
  };
  const fetchBytes = async (rel) => {
    const res = await fetchImpl(`${root}/${rel}`);
    if (!res.ok) throw new Error(`Failed to fetch ${rel}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };

  const manifest = await fetchJson('manifest.json');
  const [framesIdx, screenCvf, cursorJsonl, eventsJsonl, editText] = await Promise.all([
    fetchBytes(manifest.tracks.framesIndex),
    fetchBytes(manifest.tracks.screenStream),
    fetchTextOptional(manifest.tracks.cursor),
    fetchTextOptional(manifest.tracks.events),
    fetchTextOptional(manifest.tracks.edit || 'edit.json'),
  ]);

  const mediaUrls = {
    micAudio: manifest.tracks.micAudio ? `${root}/${manifest.tracks.micAudio}` : null,
    systemAudio: manifest.tracks.systemAudio ? `${root}/${manifest.tracks.systemAudio}` : null,
    camera: manifest.tracks.camera ? `${root}/${manifest.tracks.camera}` : null,
  };

  return openCvcapFromBuffers({
    manifest,
    framesIdx,
    screenCvf,
    cursorJsonl,
    eventsJsonl,
    editJson: editText ? JSON.parse(editText) : null,
    mediaUrls,
    cacheFrames: options.cacheFrames,
    decodeInWorker: options.decodeInWorker,
    workerFactory: options.workerFactory,
    onSaveEdit: options.onSaveEdit || (async (recipe) => {
      if (options.persistViaPut) {
        await fetchImpl(`${root}/${manifest.tracks.edit || 'edit.json'}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(recipe, null, 2),
        });
      }
    }),
  });
}
