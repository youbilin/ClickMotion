import { CVCF_HEADER_BYTES } from './constants.js';

/** Chunk reads are bounded by the opened stream, even for a malformed index. */
export function source(header, size, read, close) {
  return {
    header,
    size,
    close,
    async readChunkBytes(offset, length) {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
          offset < CVCF_HEADER_BYTES || length <= 0 || length > size - offset) {
        throw new RangeError(`CVF chunk range ${offset}+${length} is outside the stream.`);
      }
      const bytes = await read(offset, length);
      if (bytes.length !== length) throw new Error(`CVF chunk size mismatch at ${offset}: expected ${length}, got ${bytes.length}.`);
      return bytes;
    },
  };
}

export function bufferSource(bytes) {
  return source(bytes.subarray(0, CVCF_HEADER_BYTES), bytes.length,
    (offset, length) => bytes.subarray(offset, offset + length));
}

export async function blobSource(blob) {
  const read = async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
  return source(await read(0, CVCF_HEADER_BYTES), blob.size, read);
}

async function checkRange(response, start, end, expectedSize) {
  if (response.status !== 206) {
    await response.body?.cancel();
    throw new Error(`Expected CVF range response at ${start}, got ${response.status}.`);
  }
  const value = response.headers.get('Content-Range');
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(value || '');
  const size = Number(match?.[3]);
  if (!match || Number(match[1]) !== start || Number(match[2]) !== end ||
      !Number.isSafeInteger(size) || size <= end || (expectedSize !== undefined && size !== expectedSize)) {
    await response.body?.cancel();
    throw new Error(`Invalid CVF Content-Range for bytes ${start}-${end}: ${value}`);
  }
  return size;
}

export async function httpSource(url, fetchImpl, controller = new AbortController()) {
  const request = (start, end) => fetchImpl(url, {
    headers: { Range: `bytes=${start}-${end}` },
    signal: controller.signal,
  });
  const last = CVCF_HEADER_BYTES - 1;
  const initial = await request(0, last);
  // Legacy servers may ignore Range. Reuse their complete body without downloading it twice.
  if (initial.status === 200) return bufferSource(new Uint8Array(await initial.arrayBuffer()));
  const size = await checkRange(initial, 0, last);
  const header = new Uint8Array(await initial.arrayBuffer());
  if (header.length !== CVCF_HEADER_BYTES) throw new Error('Unexpected CVF header length.');

  return source(header, size, async (offset, length) => {
    const end = offset + length - 1;
    const response = await request(offset, end);
    await checkRange(response, offset, end, size);
    return new Uint8Array(await response.arrayBuffer());
  }, () => controller.abort());
}
