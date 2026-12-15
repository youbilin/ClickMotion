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

// Only pass small error codes through the provider's allowlist. Never propagate
// a message or JSON parse exception from a remote service.
async function errorHint(body, hint) {
  if (!body || !hint) {
    await body?.cancel();
    return '';
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of body) {
      if ((size += chunk.byteLength) > 8192) return '';
      chunks.push(chunk);
    }
    return hint(JSON.parse(Buffer.concat(chunks).toString('utf8'))?.code);
  } catch {
    return '';
  }
}

async function* requestChunks(url, { signal, body, apiKey, headers, json = false, hint } = {}) {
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
  if (!res.ok) {
    const detail = await errorHint(res.body, hint);
    throw new Error('TTS provider returned HTTP ' + res.status + '.' + detail);
  }
  if (truncated || Number(res.headers.get('content-length')) > MAX_BYTES) {
    await res.body?.cancel();
    throw new Error(truncated ? 'TTS provider truncated the audio.' : 'TTS response exceeds 64 MiB.');
  }
  if (!json && /^(?:application\/(?:[\w.+-]+\+)?json|text\/)/i.test(res.headers.get('content-type'))) {
    await res.body?.cancel();
    throw new Error('TTS provider returned text instead of audio.');
  }
  let size = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) throw new Error('TTS response exceeds 64 MiB.');
      yield chunk;
    }
  }
  if (!size) throw new Error('TTS provider returned an empty response.');
}

export async function requestBytes(url, options) {
  const chunks = [];
  for await (const chunk of requestChunks(url, options)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function parseJson(text) {
  try {
    const result = JSON.parse(text);
    if (result && typeof result === 'object') return result;
  } catch {
    // Discard the parse error, which can contain a portion of the provider response.
  }
  throw new Error('Invalid TTS JSON response.');
}

export async function requestJson(url, options) {
  const bytes = await requestBytes(url, { ...options, json: true });
  return parseJson(bytes.toString('utf8'));
}

// Process complete SSE records only. UTF-8 characters and CRLF boundaries can
// span network chunks. The total byte cap includes comments and metadata.
export async function* requestJsonEvents(url, options) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let data = [];
  for await (const chunk of requestChunks(url, { ...options, json: true })) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
    pending = lines.pop();
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      if (!line && data.length) {
        yield parseJson(data.join('\n'));
        data = [];
      }
    }
  }
  decoder.decode();
  if (pending.trim() || data.length) throw new Error('Incomplete TTS event stream.');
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
