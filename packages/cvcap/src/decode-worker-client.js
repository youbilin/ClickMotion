const STARTUP_TIMEOUT_MS = 3000;

export class CvcapWorkerTransportError extends Error {}

function defaultWorkerFactory() {
  if (typeof Worker !== 'function') return null;
  return new Worker(new URL('./cvcap-decode.worker.js', import.meta.url), { type: 'module' });
}

/** Open on first seek. The owner can dispose the worker even during startup. */
export function createCvcapDecodeWorker({
  width, height, tileSize, codec, framesIdx, cacheFrames, readChunkBytes,
  workerFactory = defaultWorkerFactory,
}) {
  const worker = workerFactory?.();
  if (!worker) return null;

  let failure = null;
  let nextRequestId = 1;
  const pending = new Map();
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });
  const timer = setTimeout(() => stop('CVF decoder worker startup timed out.'), STARTUP_TIMEOUT_MS);

  function stop(message) {
    if (failure) return;
    failure = new CvcapWorkerTransportError(message);
    clearTimeout(timer);
    worker.removeEventListener?.('message', onMessage);
    worker.removeEventListener?.('error', onError);
    worker.removeEventListener?.('messageerror', onError);
    worker.terminate();
    markReady();
    for (const request of pending.values()) request.reject(failure);
    pending.clear();
  }

  function onError(event) {
    stop(event.message || 'CVF decoder worker stopped unexpectedly.');
  }

  function send(message, transfer = []) {
    if (failure) return;
    try {
      worker.postMessage(message, transfer);
    } catch (error) {
      stop(error.message);
    }
  }

  async function supplyChunk({ requestId, offset, length }) {
    try {
      const bytes = await readChunkBytes(offset, length);
      if (failure) return;
      // File and HTTP reads own their exact range. Never detach a shared CVF view.
      const buffer = bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer : new Uint8Array(bytes).buffer;
      send({ type: 'chunk', requestId, buffer }, [buffer]);
    } catch (error) {
      send({ type: 'chunk-error', requestId, error: { name: error.name, message: error.message } });
    }
  }

  function onMessage({ data: message }) {
    switch (message.type) {
      case 'ready':
        clearTimeout(timer);
        markReady();
        return;
      case 'init-error':
        stop(message.error.message);
        return;
      case 'read-chunk':
        void supplyChunk(message);
        return;
      case 'frame':
      case 'frame-error': {
        const request = pending.get(message.requestId);
        if (!request) return;
        pending.delete(message.requestId);
        if (message.type === 'frame-error') {
          const error = new Error(message.error.message);
          error.name = message.error.name;
          request.reject(error);
        } else {
          const frame = message.frame;
          const data = new Uint8Array(frame.data, 0, frame.byteLength);
          if (!frame.regions) {
            request.resolve({ ...frame, data });
            return;
          }
          let leased = message.shared;
          request.resolve({ ...frame, data, release() {
            if (!leased) return;
            leased = false;
            send({ type: 'release-frame', requestId: message.requestId });
          } });
        }
      }
    }
  }

  worker.addEventListener('message', onMessage);
  worker.addEventListener('error', onError);
  worker.addEventListener('messageerror', onError);
  const indexBuffer = new Uint8Array(framesIdx).buffer;
  const canShare = globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';
  send({ type: 'init', width, height, tileSize, codec, indexBuffer, cacheFrames, canShare }, [indexBuffer]);

  return {
    async getFrameAt(timeMs, baseFrameIndex) {
      await ready;
      if (failure) throw failure;
      const requestId = nextRequestId++;
      return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        const type = baseFrameIndex === undefined ? 'get-frame' : 'get-update';
        send({ type, requestId, timeMs, baseFrameIndex });
      });
    },
    close() {
      stop('CVF decoder worker closed.');
    },
  };
}
