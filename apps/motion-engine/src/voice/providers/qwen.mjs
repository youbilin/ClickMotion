import { endpoint, requestBytes, requestJson, requestJsonEvents, decodeBase64 } from './http.mjs';

const languages = {
  zh: 'Chinese', en: 'English', ja: 'Japanese', ko: 'Korean', de: 'German',
  it: 'Italian', pt: 'Portuguese', es: 'Spanish', fr: 'French', ru: 'Russian',
};

function audioUrl(value, service) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('DashScope returned an invalid audio URL.');
  }
  // Accept a self-hosted service's own URLs and signed Alibaba OSS results.
  const oss = url.hostname.endsWith('.aliyuncs.com') && !url.port;
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || (!oss && url.origin !== service.origin)) {
    throw new Error('DashScope returned an unexpected audio host.');
  }
  if (oss) url.protocol = 'https:';
  return url;
}

// Qwen Audio leaves these streaming size placeholders even in completed OSS
// downloads. Repair only its canonical 24 kHz PCM header after transport EOF.
// Keep FFmpeg's strict decoding for every other header and corrupt payload.
function finalizeWav(bytes) {
  if (bytes.length < 44 || bytes.toString('latin1', 0, 4) !== 'RIFF'
    || bytes.readUInt32LE(4) !== 0x7fffffbf || bytes.readUInt32LE(40) !== 0x7fffff9b
    || bytes.toString('latin1', 8, 16) !== 'WAVEfmt ' || bytes.readUInt32LE(16) !== 16
    || bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 || bytes.readUInt32LE(24) !== 24000
    || bytes.readUInt32LE(28) !== 48000 || bytes.readUInt16LE(32) !== 2 || bytes.readUInt16LE(34) !== 16
    || bytes.toString('latin1', 36, 40) !== 'data') return bytes;
  if (bytes.length === 44 || bytes.length % 2) throw new Error('Incomplete DashScope PCM data.');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

function hint(code) {
  return code === 'Arrearage' ? ' DashScope Arrearage. Check account billing before retrying.' : '';
}

function checkedOutput(result, streaming = false) {
  const output = result.output;
  const reason = output?.finish_reason;
  if (result.code || (result.status_code != null && result.status_code !== 200) || !output
    || (reason && reason !== 'stop' && !(streaming && reason === 'null'))) {
    throw new Error('DashScope synthesis failed or was incomplete.' + hint(result.code));
  }
  return output;
}

function reportedUsage(result) {
  const characters = result.usage?.characters;
  return Number.isSafeInteger(characters) && characters >= 0 ? { characters } : undefined;
}

async function timedSpeech(url, request) {
  const audio = [];
  const sentences = new Map();
  let complete = false, usage;
  const headers = { 'X-DashScope-SSE': 'enable' };
  for await (const event of requestJsonEvents(url, { ...request, headers })) {
    if (complete) throw new Error('Unexpected data after DashScope completion.');
    const output = checkedOutput(event, true);
    if (output.audio?.data) audio.push(decodeBase64(output.audio.data));
    const { index, words } = output.sentence ?? {};
    // Audio is incremental, but each sentence's word list is a cumulative
    // snapshot. Take the final nonempty revision, including corrected times.
    if (words?.length) {
      if (!Number.isSafeInteger(index) || index < 0 || !Array.isArray(words)) {
        throw new Error('Invalid DashScope sentence.');
      }
      sentences.set(index, words.map(w => ({ word: w?.text, startMs: w?.begin_time, endMs: w?.end_time })));
    }
    complete = output.finish_reason === 'stop';
    if (complete) usage = reportedUsage(event);
  }
  if (!complete || !audio.length || !sentences.size) throw new Error('Incomplete DashScope audio or word timestamps.');
  const words = [...sentences.keys()].sort((a, b) => a - b).flatMap(index => sentences.get(index));
  // The final event also contains a signed URL. Never download the same take again.
  return { audio: finalizeWav(Buffer.concat(audio)), words, usage };
}

export const bailian = {
  id: 'bailian', prefix: 'CLICKMOTION_DASHSCOPE', keyEnv: 'DASHSCOPE_API_KEY',
  baseUrl: 'https://dashscope.aliyuncs.com/api/v1', model: 'qwen-audio-3.0-tts-flash',
  defaultVoice(model) {
    if (model.startsWith('qwen3-tts-')) return 'Cherry';
    if (model.startsWith('qwen-audio-3.0-tts-plus')) return 'longanhuan_v3.6';
    return model.startsWith('qwen-audio-3.1-') ? 'longanhuan_v3.1' : 'longanfengyue';
  },
  timeoutMs: 90000,
  supportsWordTimestamps: model => !model.startsWith('qwen3-tts-'),
  async synthesize({ provider, baseUrl, apiKey, model, voice, text, speed, language, instructions, wordTimestamps, signal }) {
    if (provider === 'bailian' && !apiKey) throw new Error('bailian requires CLICKMOTION_DASHSCOPE_API_KEY or DASHSCOPE_API_KEY.');
    const flash = model.startsWith('qwen3-tts-');
    const suffix = flash
      ? '/services/aigc/multimodal-generation/generation'
      : '/services/audio/tts/SpeechSynthesizer';
    const url = endpoint(baseUrl, suffix, '/api/v1');
    // The console also supplies a chat-compatible base for this same workspace.
    // Only switch the exact API root. Keep the origin, region and query intact.
    if (provider === 'bailian' && url.pathname === '/compatible-mode/v1' + suffix) {
      url.pathname = '/api/v1' + suffix;
    }
    const input = { text, voice };
    if (flash) {
      if (instructions) throw new Error('Use Qwen-Audio-TTS for Bailian voice instructions.');
      input.language_type = languages[language.toLowerCase()] || language;
    } else {
      if (speed < 0.5 || speed > 2) throw new Error('Bailian Qwen-Audio-TTS speed must be 0.5–2.');
      Object.assign(input, { format: 'wav', sample_rate: 24000, rate: speed });
      if (instructions) input.instruction = instructions;
      const lang = language.toLowerCase();
      if (lang !== 'auto') {
        input.language_hints = [Object.keys(languages).find(k => languages[k].toLowerCase() === lang) || lang];
      }
    }
    const request = { signal, apiKey, body: { model, input }, hint };
    if (wordTimestamps) {
      input.word_timestamp_enabled = true;
      return timedSpeech(url, request);
    }
    const result = await requestJson(url, request);
    const output = checkedOutput(result);
    const audio = output?.audio;
    if (!audio?.data && !audio?.url) throw new Error('DashScope response did not contain audio.');
    // Never forward the bearer token to signed downloads.
    const bytes = audio.url ? await requestBytes(audioUrl(audio.url, url), { signal }) : decodeBase64(audio.data);
    return { audio: finalizeWav(bytes), tempo: flash ? speed : 1, usage: reportedUsage(result) };
  },
};

// For self-hosted deployments exposing the native SpeechSynthesizer JSON contract.
export const qwenAudioLocal = {
  ...bailian, id: 'qwen-audio-local', prefix: 'CLICKMOTION_QWEN_AUDIO', keyEnv: undefined,
  baseUrl: 'http://127.0.0.1:8000/api/v1', timeoutMs: 300000,
};
