import { DEFAULT_TILE_SIZE } from './constants.js';
import { blobSource, bufferSource, httpSource } from './cvf-source.js';
import { socketEndpoint, socketSource } from './cvf-socket.js';
import { interpolateCursorAt } from './cursor.js';
import { CvcapFrameDecoder } from './decoder.js';
import { CvcapWorkerTransportError, createCvcapDecodeWorker } from './decode-worker-client.js';
import { EditRecipeError, normalizeEditRecipe, readPackageEdit, validateManifest } from './schema.js';
import { codecIdFromEncoding, decodeCvfHeader, decodeIndexRecords, findFrameIndexAt } from './tile-diff.js';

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

function browserManifest(rawManifest, readNativeFrame) {
  const manifest = typeof rawManifest === 'string' ? JSON.parse(rawManifest) : rawManifest;
  const mCheck = validateManifest(manifest);
  if (!mCheck.ok) {
    throw new Error(`Invalid .cvcap manifest: ${mCheck.errors.join('; ')}`);
  }
  if (manifest.video.encoding === 'mkv-ffv1' && !readNativeFrame) {
    throw new Error('mkv-ffv1 packages require the Node/Rust FFmpeg reader and are not available in the browser buffer reader yet.');
  }
  return manifest;
}

/** Synchronous entry point for callers that already own the complete CVF bytes. */
export function openCvcapFromBuffers({ manifest, screenCvf, ...options } = {}) {
  return createBrowserReader(browserManifest(manifest), bufferSource(toUint8Array(screenCvf)), options);
}

/** Keep a browser File/Blob open and only materialize the header and requested chunks. */
export async function openCvcapFromBlob({ manifest, screenCvf, ...options }) {
  return createBrowserReader(browserManifest(manifest), await blobSource(screenCvf), options);
}

function createBrowserReader(manifest, stream, {
  framesIdx,
  cursorJsonl = '',
  eventsJsonl = '',
  editJson = null,
  strictEdit = false,
  mediaUrls = {},
  onSaveEdit = null,
  cacheFrames,
  decodeInWorker = true,
  workerFactory,
  readNativeFrame,
}) {
  const idxBytes = toUint8Array(framesIdx);
  const native = manifest.video.encoding === 'mkv-ffv1';
  const nativeFrames = native ? decodeIndexRecords(idxBytes) : [];
  const codec = native ? null : codecIdFromEncoding(decodeCvfHeader(stream.header).encoding);

  const cursorSamples = parseJsonLines(typeof cursorJsonl === 'string' ? cursorJsonl : new TextDecoder().decode(cursorJsonl))
    .sort((a, b) => a.t - b.t);
  const events = parseJsonLines(typeof eventsJsonl === 'string' ? eventsJsonl : new TextDecoder().decode(eventsJsonl))
    .sort((a, b) => a.t - b.t);

  // Frame-only callers can supply just the stream and index. Editors must
  // account for every declared edit before exposing a preview.
  let currentEdit = strictEdit
    ? readPackageEdit(manifest.tracks.edit, editJson)
    : normalizeEditRecipe(typeof editJson === 'string' && editJson.trim() ? JSON.parse(editJson) : editJson);

  // Budget 256 MiB for the browser LRU by default, retaining at least four frames.
  const frameBytes = manifest.video.width * manifest.video.height * 4;
  const defaultCacheFrames = Math.max(4, Math.min(64, Math.floor(256 * 1024 * 1024 / frameBytes)));
  const decoderOptions = {
    width: manifest.video.width,
    height: manifest.video.height,
    tileSize: manifest.video.tileSize || DEFAULT_TILE_SIZE,
    codec,
    cacheFrames: cacheFrames ?? defaultCacheFrames,
    readChunkBytes: stream.readChunkBytes,
  };
  let decoder = null;
  let worker = null;
  let tryWorker = decodeInWorker && (workerFactory || typeof Worker === 'function');
  let closed = false;

  const getMainThreadDecoder = () => {
    decoder ??= new CvcapFrameDecoder({ ...decoderOptions, entries: decodeIndexRecords(idxBytes) });
    return decoder;
  };
  if (!tryWorker && !native) getMainThreadDecoder();

  async function readFrame(timeMs, baseFrameIndex) {
    if (closed) throw new Error('CvcapReader is closed.');
    if (native) {
      const { width, height, frameCount, nominalFps } = manifest.video;
      const requestedMs = Math.max(0, Math.round(Number(timeMs) || 0));
      const frameIndex = nativeFrames.length ? findFrameIndexAt(nativeFrames, requestedMs)
        : Math.min(frameCount - 1, Math.floor((requestedMs * nominalFps + 500) / 1000));
      const tMs = nativeFrames[frameIndex]?.tMs ?? Math.round(frameIndex * 1000 / nominalFps);
      const data = toUint8Array(await readNativeFrame(requestedMs));
      if (closed || data.byteLength !== frameBytes) throw new Error('Invalid native FFV1 response');
      return {
        width, height, data, tMs, requestedMs, frameIndex,
        regions: [{ x: 0, y: 0, w: width, h: height, offset: 0 }], release() {},
      };
    }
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
        return await worker.getFrameAt(timeMs, baseFrameIndex);
      } catch (error) {
        if (closed) throw new Error('CvcapReader is closed.');
        if (!(error instanceof CvcapWorkerTransportError)) throw error;
        worker = null;
      }
    }
    const fallback = getMainThreadDecoder();
    if (baseFrameIndex === undefined) return fallback.getFrameAt(timeMs);
    const update = await fallback.getFrameUpdateAt(timeMs, baseFrameIndex);
    return { ...update, release() {} };
  }

  return {
    manifest,
    durationMs: manifest.video.durationMs,

    getFrameAt(timeMs) {
      return readFrame(timeMs);
    },

    /** Pass null for a new surface. Call release() once done reading the borrowed bytes. */
    getFrameUpdateAt(timeMs, baseFrameIndex = null) {
      return readFrame(timeMs, baseFrameIndex);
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
      stream.close?.();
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

  const fetchTextOptional = async (rel) => {
    if (!rel) return '';
    const res = await fetchImpl(`${root}/${rel}`);
    return res.ok ? res.text() : '';
  };
  const fetchEdit = async (rel) => {
    if (!options.strictEdit) return fetchTextOptional(rel);
    try {
      const res = await fetchImpl(`${root}/${rel}`, { cache: 'no-store' });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (error) {
      throw new EditRecipeError(`Failed to read edit.json track ${rel}: ${error.message}`);
    }
  };
  const fetchBytes = async (rel) => {
    const res = await fetchImpl(`${root}/${rel}`);
    if (!res.ok) throw new Error(`Failed to fetch ${rel}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };

  const res = await fetchImpl(`${root}/manifest.json`, options.strictEdit ? { cache: 'no-store' } : undefined);
  if (!res.ok) throw new Error(`Failed to fetch manifest.json: ${res.status}`);
  const manifest = browserManifest(await res.json(), options.readNativeFrame);
  const streamUrl = `${root}/${manifest.tracks.screenStream}`;
  const endpoint = options.webSocket !== false && res.headers?.get('X-CVCap-WebSocket') === '1'
    && socketEndpoint(root, manifest.tracks);

  async function openVideo() {
    if (manifest.video.encoding === 'mkv-ffv1') {
      const framesIdx = manifest.tracks.framesIndex ? await fetchBytes(manifest.tracks.framesIndex) : null;
      return { stream: {}, framesIdx };
    }
    if (endpoint && (options.webSocketFactory || typeof WebSocket === 'function')) {
      try {
        return await socketSource(endpoint, streamUrl, fetchImpl, options.webSocketFactory);
      } catch {
        // A blocked handshake or failed index transfer leaves HTTP available.
      }
    }
    const [framesIdx, stream] = await Promise.all([
      fetchBytes(manifest.tracks.framesIndex),
      httpSource(streamUrl, fetchImpl),
    ]);
    return { framesIdx, stream };
  }
  const video = openVideo();
  const [{ framesIdx, stream }, cursorJsonl, eventsJsonl, editText] = await Promise.all([
    video,
    fetchTextOptional(manifest.tracks.cursor),
    fetchTextOptional(manifest.tracks.events),
    fetchEdit(manifest.tracks.edit ?? 'edit.json'),
  ]).catch((error) => {
    video.then(({ stream }) => stream.close?.(), () => {});
    throw error;
  });

  const mediaUrls = {
    micAudio: manifest.tracks.micAudio ? `${root}/${manifest.tracks.micAudio}` : null,
    systemAudio: manifest.tracks.systemAudio ? `${root}/${manifest.tracks.systemAudio}` : null,
    camera: manifest.tracks.camera ? `${root}/${manifest.tracks.camera}` : null,
  };

  try {
    return createBrowserReader(manifest, stream, {
      framesIdx,
      cursorJsonl,
      eventsJsonl,
      editJson: editText,
      strictEdit: options.strictEdit,
      mediaUrls,
      cacheFrames: options.cacheFrames,
      decodeInWorker: options.decodeInWorker,
      workerFactory: options.workerFactory,
      readNativeFrame: options.readNativeFrame,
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
  } catch (error) {
    stream.close?.();
    throw error;
  }
}
