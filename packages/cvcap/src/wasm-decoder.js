/** One instance per worker. Each decode is synchronous until the result is copied. */
export async function createWasmTileDecoder(binary) {
  const { instance } = await WebAssembly.instantiate(binary);
  const { memory, cvcap_input, cvcap_decode, cvcap_output } = instance.exports;
  if (!(memory instanceof WebAssembly.Memory)
      || [cvcap_input, cvcap_decode, cvcap_output].some((fn) => typeof fn !== 'function')) {
    throw new Error('Incompatible CVCap WASM module.');
  }
  const text = new TextDecoder();
  return (codec, bytes, width, height) => {
    if (!bytes.length || bytes.length > 512 * 1024 * 1024) throw new Error('Invalid CVF tile length.');
    const input = cvcap_input(bytes.length) >>> 0;
    if (!input) throw new Error('Failed to reserve CVCap WASM input.');
    new Uint8Array(memory.buffer, input, bytes.length).set(bytes);
    const length = cvcap_decode(codec, width, height);
    // Both calls above can grow memory and detach earlier views.
    const output = new Uint8Array(memory.buffer, cvcap_output() >>> 0, Math.abs(length));
    if (length < 0) throw new Error(text.decode(output));
    if (length !== width * height * 4) throw new Error('Invalid CVCap WASM output length.');
    return { width, height, rgba: output.slice() };
  };
}

export async function loadWasmTileDecoder() {
  if (typeof WebAssembly === 'undefined') return null;
  const url = new URL('../dist/cvcap.wasm', import.meta.url);
  if (url.protocol === 'file:') return null;
  // Leave time for JS fallback within the worker client's 3s startup deadline.
  const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error(`CVCap WASM request failed (${response.status}).`);
  return createWasmTileDecoder(await response.arrayBuffer());
}
