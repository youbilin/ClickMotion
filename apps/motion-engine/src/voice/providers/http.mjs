// Cap each segment, including chunked bodies. Never include provider error bodies,
// bearer credentials or temporary download URLs in errors sent to MCP clients.
const MAX_BYTES = 64 * 1024 * 1024;

export function endpoint(baseUrl, suffix, root = '/v1') {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('Invalid TTS base URL.');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('TTS requires an HTTP(S) base URL without embedded credentials or fragments.');
  }
  const prefix = url.pathname.replace(/\/+$/, '') || root;
  url.pathname = prefix.endsWith(suffix) ? prefix : prefix + suffix;
  return url;
}

export async function requestBytes(url, { signal, body, apiKey, headers, json = false } = {}) {
  const options = { signal, redirect: 'error' };
  if (body) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json', ...headers };
    if (apiKey) options.headers.Authorization = `Bearer ${apiKey}`;
    options.body = JSON.stringify(body);
  }
  const res = await fetch(url, options).catch(() => {
    signal?.throwIfAborted();
    throw new Error('TTS request failed. Check the configured endpoint and network.');
  });
  const truncated = /^(true|1)$/i.test(res.headers.get('x-audio-truncated'));
  if (!res.ok || truncated || Number(res.headers.get('content-length')) > MAX_BYTES) {
    await res.body?.cancel();
    if (!res.ok) throw new Error(`TTS provider returned HTTP ${res.status}.`);
    throw new Error(truncated ? 'TTS provider truncated the audio.' : 'TTS response exceeds 64 MiB.');
  }
  if (!json && /^(?:application\/(?:[\w.+-]+\+)?json|text\/)/i.test(res.headers.get('content-type'))) {
    await res.body?.cancel();
    throw new Error('TTS provider returned text instead of audio.');
  }
  const chunks = [];
  let size = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) throw new Error('TTS response exceeds 64 MiB.');
      chunks.push(chunk);
    }
  }
  if (!size) throw new Error('TTS provider returned an empty response.');
  return Buffer.concat(chunks, size);
}

export async function requestJson(url, options) {
  const bytes = await requestBytes(url, { ...options, json: true });
  try {
    const result = JSON.parse(bytes.toString('utf8'));
    if (result && typeof result === 'object') return result;
  } catch {
    // Discard the parse error, which can contain a portion of the provider response.
  }
  throw new Error('Invalid TTS JSON response.');
}

export function decodeBase64(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9+/]+={0,2}$/.test(value) || value.length % 4 === 1) {
    throw new Error('Invalid base64 TTS audio.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length) throw new Error('TTS provider returned empty base64 audio.');
  return bytes;
}

export function decodeHex(value) {
  if (typeof value !== 'string' || !value.length || value.length % 2 || !/^[0-9a-f]+$/i.test(value)) {
    throw new Error('Invalid hexadecimal TTS audio.');
  }
  return Buffer.from(value, 'hex');
}
