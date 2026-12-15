import { CVCF_HEADER_BYTES, INDEX_RECORD_BYTES } from './constants.js';
import { source, httpSource } from './cvf-source.js';

const MAX_PART = 1024 * 1024;
const MAX_BUFFER = 512 * 1024 * 1024;
const INDEX = 0;
const STREAM = 1;
const MAGIC = 0x31535643; // CVS1, little endian

// The server advertises this transport on manifest.json. Never derive a socket
// address from a manifest track or probe unrelated HTTP mounts.
export function socketEndpoint(root, tracks) {
  if (tracks.framesIndex !== 'screen/frames.idx' || tracks.screenStream !== 'screen/screen.cvf') return null;
  const match = /^http:\/\/(127\.0\.0\.1:\d+)\/pkg\/([\w.-]+)$/.exec(root);
  return match && 'ws://' + match[1] + '/ws/cvcap/' + match[2];
}

function connect(url, factory) {
  const socket = factory(url);
  socket.binaryType = 'arraybuffer';
  const pending = new Map();
  let next = 0;
  let failure;
  let ready;
  const opened = new Promise((resolve) => { ready = resolve; });
  const timer = setTimeout(() => close('Connection timed out'), 3000);

  function close(reason = 'Reader closed') {
    if (failure) return;
    failure = new Error('CVF WebSocket: ' + reason);
    clearTimeout(timer);
    ready();
    for (const { reject, timeout } of pending.values()) {
      clearTimeout(timeout);
      reject(failure);
    }
    pending.clear();
    socket.onmessage = socket.onopen = socket.onclose = socket.onerror = null;
    socket.close();
  }

  socket.onopen = () => { clearTimeout(timer); ready(); };
  socket.onclose = socket.onerror = () => close('Disconnected');
  socket.onmessage = ({ data }) => {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 32) return close('Invalid response');
    const view = new DataView(data);
    const id = view.getUint32(4, true);
    const item = pending.get(id);
    if (!item || !item.request.every((byte, i) => byte === view.getUint8(i))) return close('Unexpected range');
    const size = Number(view.getBigUint64(24, true));
    const length = item.length || Math.min(size, MAX_PART);
    if (!Number.isSafeInteger(size) || (item.size !== undefined && size !== item.size) ||
        length > size - item.offset || data.byteLength !== 32 + length) return close('Invalid length');
    pending.delete(id);
    clearTimeout(item.timeout);
    item.resolve({ size, bytes: new Uint8Array(data, 32) });
  };

  async function part(track, offset, length, size) {
    await opened;
    if (failure) throw failure;
    const id = next++ >>> 0;
    const request = new Uint8Array(24);
    const view = new DataView(request.buffer);
    view.setUint32(0, MAGIC, true);
    view.setUint32(4, id, true);
    view.setUint32(8, track, true);
    view.setUint32(12, length, true);
    view.setBigUint64(16, BigInt(offset), true);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => close('Read timed out'), 5000);
      pending.set(id, { request, offset, length, size, resolve, reject, timeout });
      try { socket.send(request); } catch { close('Send failed'); }
    });
  }

  // Keep at most one outstanding part per seek. Different seeks can interleave.
  async function read(track, offset, length, size, first) {
    const out = new Uint8Array(length);
    if (first) out.set(first);
    for (let pos = first?.length || 0; pos < length; pos += MAX_PART) {
      const count = Math.min(MAX_PART, length - pos);
      const { bytes } = await part(track, offset + pos, count, size);
      out.set(bytes, pos);
    }
    return out;
  }

  return { part, read, close };
}

export async function socketSource(url, streamUrl, fetchImpl, factory = (url) => new WebSocket(url)) {
  const socket = connect(url, factory);
  try {
    const [index, { bytes: header, size }] = await Promise.all([
      socket.part(INDEX, 0, 0),
      socket.part(STREAM, 0, CVCF_HEADER_BYTES),
    ]);
    if (index.size > MAX_BUFFER || index.size % INDEX_RECORD_BYTES) throw new Error('Invalid CVF index size');
    const framesIdx = await socket.read(INDEX, 0, index.size, index.size, index.bytes);
    const controller = new AbortController();
    let recovery;
    async function read(offset, length) {
      if (length > MAX_BUFFER) throw new RangeError('Oversized CVF read');
      if (!recovery) {
        try {
          return await socket.read(STREAM, offset, length, size);
        } catch (error) {
          if (controller.signal.aborted) throw error;
          socket.close();
          // Share a single HTTP header check across all interrupted seeks.
          recovery ??= httpSource(streamUrl, fetchImpl, controller).then((fallback) => {
            if (size !== fallback.size || !header.every((b, i) => fallback.header[i] === b)) {
              throw new Error('CVF stream changed during WebSocket recovery.');
            }
            return fallback;
          });
        }
      }
      return (await recovery).readChunkBytes(offset, length);
    }
    const stream = source(header, size, read, () => {
      controller.abort();
      socket.close();
    });
    return { framesIdx, stream };
  } catch (error) {
    socket.close();
    throw error;
  }
}
