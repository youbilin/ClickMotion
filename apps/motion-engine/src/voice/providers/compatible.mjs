import { endpoint, requestBytes } from './http.mjs';

// These services share the OpenAI speech wire format, not credentials or defaults.
async function speech({ provider, baseUrl, apiKey, model, voice, text, speed, language, instructions, responseFormat, signal }) {
  const url = endpoint(baseUrl, '/audio/speech');
  if (provider === 'openai-compatible' && url.origin === 'https://api.openai.com') {
    apiKey ??= process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('openai-compatible requires CLICKMOTION_TTS_API_KEY or OPENAI_API_KEY.');
  }
  const body = { model, voice, input: text, speed, response_format: responseFormat || 'wav' };
  if (instructions) body.instructions = instructions;
  if (provider === 'qwen3-tts-local') body.language = language || 'Auto';
  const audio = await requestBytes(url, { signal, apiKey, body });
  return { audio, pcm: responseFormat === 'pcm' };
}

export const compatibleProviders = [
  {
    id: 'openai-compatible', prefix: 'CLICKMOTION_TTS',
    baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini-tts', voice: 'alloy', timeoutMs: 45000,
    synthesize: speech,
  },
  {
    id: 'qwen3-tts-local', prefix: 'CLICKMOTION_QWEN',
    baseUrl: 'http://127.0.0.1:8091/v1', model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', voice: 'vivian',
    timeoutMs: 300000, synthesize: speech,
  },
  {
    id: 'kokoro-local', prefix: 'CLICKMOTION_KOKORO',
    baseUrl: 'http://127.0.0.1:8880/v1', model: 'kokoro', voice: 'zf_094',
    timeoutMs: 120000, synthesize: speech,
  },
];
