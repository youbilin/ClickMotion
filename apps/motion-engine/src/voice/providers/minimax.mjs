import { endpoint, requestJson, decodeHex } from './http.mjs';

export const minimax = {
  id: 'minimax', prefix: 'CLICKMOTION_MINIMAX', keyEnv: 'MINIMAX_API_KEY', baseUrl: 'https://api.minimax.io/v1',
  model: 'speech-2.8-turbo', voice: 'male-qn-qingse', timeoutMs: 90000,
  async synthesize({ baseUrl, apiKey, model, voice, text, speed, signal }) {
    if (!apiKey) throw new Error('minimax requires CLICKMOTION_MINIMAX_API_KEY or MINIMAX_API_KEY.');
    const result = await requestJson(endpoint(baseUrl, '/t2a_v2'), {
      signal, apiKey,
      body: {
        model, text,
        voice_setting: { voice_id: voice, speed, vol: 1, pitch: 0 },
        audio_setting: { format: 'wav', sample_rate: 32000, bitrate: 128000, channel: 1 },
        output_format: 'hex', stream: false,
      },
    });
    if (result.base_resp?.status_code !== 0 || (result.data?.status != null && result.data.status !== 2)) {
      throw new Error('MiniMax TTS request failed or was incomplete.');
    }
    const encoded = result.data?.audio;
    if (!encoded) throw new Error('MiniMax response did not contain audio.');
    return { audio: decodeHex(encoded) };
  },
};
