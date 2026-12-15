import { CODEC_LZ4, CODEC_QOI, CODEC_WEBP, CODEC_ZPNG } from './constants.js';
import { CvcapFrameDecoder } from './decoder.js';
import { decodeIndexRecords } from './tile-diff.js';
import { loadWasmTileDecoder } from './wasm-decoder.js';

function errorPayload(error) {
  return {
    name: error?.name || 'Error',
    message: error?.message || String(error),
  };
}

/** Installs the CVF decoder protocol on a Worker-like message scope. */
export function installCvcapDecodeWorker(scope, loadDecoder = loadWasmTileDecoder) {
  let decoder = null;
  let disposed = false;
  let nextChunkRequestId = 1;
  const chunkReads = new Map();
  let canShare = false;
  let shared = null;
  let leasedTo = null;

  // One slot per reader. The release message orders the next write after the
  // consumer's last read. Concurrent seeks get independent transferables.
  function allocate(requestId, size) {
    if (canShare && size && leasedTo === null) {
      try {
        if (!shared || shared.byteLength < size) shared = new SharedArrayBuffer(size);
        leasedTo = requestId;
        return new Uint8Array(shared, 0, size);
      } catch {
        canShare = false;
      }
    }
    return new Uint8Array(size);
  }

  const onMessage = async (event) => {
    const message = event?.data || {};

    if (message.type === 'init') {
      try {
        canShare = message.canShare && scope.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';
        if (message.codec === CODEC_WEBP && (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function')) {
          throw new Error('Native WebP decoding is unavailable in this worker.');
        }
        let wasmDecode = null;
        if ([CODEC_QOI, CODEC_LZ4, CODEC_ZPNG].includes(message.codec)) {
          try {
            wasmDecode = await loadDecoder();
          } catch {
            // A missing asset or blocked WebAssembly still permits JS decoding in this worker.
          }
          if (disposed) return;
        }
        decoder = new CvcapFrameDecoder({
          wasmDecode,
          width: message.width,
          height: message.height,
          tileSize: message.tileSize,
          codec: message.codec,
          entries: decodeIndexRecords(new Uint8Array(message.indexBuffer)),
          cacheFrames: message.cacheFrames,
          readChunkBytes: (offset, length) => new Promise((resolve, reject) => {
            const requestId = nextChunkRequestId++;
            chunkReads.set(requestId, { resolve, reject });
            scope.postMessage({ type: 'read-chunk', requestId, offset, length });
          }),
        });
        scope.postMessage({
          type: 'ready',
          backend: wasmDecode ? 'rust-wasm' : message.codec === CODEC_WEBP ? 'native-webp' : 'js',
        });
      } catch (error) {
        scope.postMessage({ type: 'init-error', error: errorPayload(error) });
      }
      return;
    }

    if (message.type === 'chunk' || message.type === 'chunk-error') {
      const pending = chunkReads.get(message.requestId);
      if (!pending) return;
      chunkReads.delete(message.requestId);
      if (message.type === 'chunk-error') {
        const error = new Error(message.error?.message || 'Failed to read CVF chunk.');
        error.name = message.error?.name || 'Error';
        pending.reject(error);
      } else {
        pending.resolve(new Uint8Array(message.buffer));
      }
      return;
    }

    if (message.type === 'release-frame') {
      if (leasedTo === message.requestId) leasedTo = null;
      return;
    }

    if (message.type === 'get-frame' || message.type === 'get-update') {
      if (!decoder) {
        scope.postMessage({
          type: 'frame-error',
          requestId: message.requestId,
          error: { name: 'Error', message: 'CVF decoder worker is not initialized.' },
        });
        return;
      }
      try {
        const update = message.type === 'get-update';
        const frame = update
          ? await decoder.getFrameUpdateAt(message.timeMs, message.baseFrameIndex,
            (size) => allocate(message.requestId, size))
          : await decoder.getFrameAt(message.timeMs);
        if (disposed) return;
        // Full snapshot requests must never expose or detach an LRU entry.
        let data = update ? frame.data : frame.data.slice();
        if (data.buffer === shared) {
          try {
            scope.postMessage({ type: 'frame', requestId: message.requestId, shared: true,
              frame: { ...frame, data: shared, byteLength: data.byteLength } });
            return;
          } catch {
            // Some hosts expose the constructor but reject sharing across contexts.
            canShare = false;
            leasedTo = null;
            shared = null;
            data = data.slice();
          }
        }
        scope.postMessage({
          type: 'frame',
          requestId: message.requestId,
          frame: { ...frame, data: data.buffer },
        }, [data.buffer]);
      } catch (error) {
        if (leasedTo === message.requestId) leasedTo = null;
        scope.postMessage({ type: 'frame-error', requestId: message.requestId, error: errorPayload(error) });
      }
    }
  };

  scope.addEventListener('message', onMessage);
  return () => {
    disposed = true;
    scope.removeEventListener?.('message', onMessage);
    decoder?.close();
    decoder = null;
    shared = null;
    for (const pending of chunkReads.values()) pending.reject(new Error('CVF decoder worker disposed.'));
    chunkReads.clear();
  };
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof document === 'undefined') {
  installCvcapDecodeWorker(self);
}
