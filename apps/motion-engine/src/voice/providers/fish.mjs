import { endpoint, requestBytes } from './http.mjs';

export const fishAudio = {
  id: 'fish-audio', prefix: 'CLICKMOTION_FISH', keyEnv: 'FISH_AUDIO_API_KEY', baseUrl: 'https://api.fish.audio/v1',
  model: 's3-pro', voice: '', timeoutMs: 90000,
  async synthesize({ baseUrl, apiKey, model, voice, text, speed, signal }) {
    if (!apiKey) throw new Error('fish-audio requires CLICKMOTION_FISH_API_KEY or FISH_AUDIO_API_KEY.');
    if (!voice) throw new Error('fish-audio requires a voice reference ID.');
    const url = endpoint(baseUrl, '/tts');
    const body = {
      text, reference_id: voice,
      format: 'wav', sample_rate: 24000, normalize: true,
      prosody: { speed, volume: 0, normalize_loudness: true },
    };
    const audio = await requestBytes(url, { signal, apiKey, headers: { model }, body });
    const utf8Bytes = Buffer.byteLength(text);
    const usage = { utf8Bytes };
    if (model.endsWith('-free')) usage.estimatedUsd = 0;
    else if (['s3-pro', 's2.1-pro'].includes(model)) usage.estimatedUsd = utf8Bytes * 15 / 1e6;
    return { audio, usage };
  },
};
