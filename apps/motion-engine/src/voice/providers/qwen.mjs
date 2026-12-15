import { endpoint, requestBytes, requestJson, decodeBase64 } from './http.mjs';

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

export const bailian = {
  id: 'bailian', prefix: 'CLICKMOTION_DASHSCOPE', keyEnv: 'DASHSCOPE_API_KEY',
  baseUrl: 'https://dashscope.aliyuncs.com/api/v1', model: 'qwen-audio-3.0-tts-flash',
  defaultVoice(model) {
    if (model.startsWith('qwen3-tts-')) return 'Cherry';
    if (model.startsWith('qwen-audio-3.0-tts-plus')) return 'longanhuan_v3.6';
    return model.startsWith('qwen-audio-3.1-') ? 'longanhuan_v3.1' : 'longanfengyue';
  },
  timeoutMs: 90000,
  async synthesize({ provider, baseUrl, apiKey, model, voice, text, speed, language, instructions, signal }) {
    if (provider === 'bailian' && !apiKey) throw new Error('bailian requires CLICKMOTION_DASHSCOPE_API_KEY or DASHSCOPE_API_KEY.');
    const flash = model.startsWith('qwen3-tts-');
    const url = endpoint(baseUrl, flash
      ? '/services/aigc/multimodal-generation/generation'
      : '/services/audio/tts/SpeechSynthesizer', '/api/v1');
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
    const result = await requestJson(url, { signal, apiKey, body: { model, input } });
    const output = result.output;
    if (result.code || (result.status_code != null && result.status_code !== 200)
      || (output?.finish_reason && output.finish_reason !== 'stop')) {
      throw new Error('DashScope synthesis failed or was incomplete.');
    }
    const audio = output?.audio;
    if (!audio?.data && !audio?.url) throw new Error('DashScope response did not contain audio.');
    // Never forward the bearer token to signed downloads.
    const bytes = audio.url ? await requestBytes(audioUrl(audio.url, url), { signal }) : decodeBase64(audio.data);
    return { audio: bytes, tempo: flash ? speed : 1 };
  },
};

// For self-hosted deployments exposing the native SpeechSynthesizer JSON contract.
export const qwenAudioLocal = {
  ...bailian, id: 'qwen-audio-local', prefix: 'CLICKMOTION_QWEN_AUDIO', keyEnv: undefined,
  baseUrl: 'http://127.0.0.1:8000/api/v1', timeoutMs: 300000,
};
