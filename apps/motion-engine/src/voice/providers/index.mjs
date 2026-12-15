import { compatibleProviders } from './compatible.mjs';
import { bailian, qwenAudioLocal } from './qwen.mjs';
import { fishAudio } from './fish.mjs';
import { minimax } from './minimax.mjs';
import { synthetic, edgeTts } from './offline.mjs';

/**
 * Each TtsProvider owns its defaults and synthesize({ text, voice, speed, signal, ... }).
 * It returns encoded audio bytes and optional input hints for the common WAV converter.
 * Only synthetic produces an already-normalized wavBuffer directly.
 */
const registry = new Map();
for (const profile of [synthetic, edgeTts, ...compatibleProviders, bailian, qwenAudioLocal, fishAudio, minimax]) {
  registry.set(profile.id, Object.freeze(profile));
}
registry.set('dashscope', bailian);
registry.set('qwen3-tts', registry.get('qwen3-tts-local'));

export const TTS_PROVIDER_IDS = Object.freeze([...registry.keys()]);
export const SPEECH_FORMATS = Object.freeze(['wav', 'mp3', 'flac', 'opus', 'pcm', 'aac']);

export function resolveTtsConfig(provider, options = {}) {
  const profile = registry.get(provider);
  if (!profile) throw new Error('Unknown TTS provider. Choose one of ' + TTS_PROVIDER_IDS.join(', ') + '.');
  const env = key => profile.prefix ? process.env[profile.prefix + '_' + key]?.trim() || undefined : undefined;
  const baseUrl = options.baseUrl || env('BASE_URL') || profile.baseUrl;
  const model = options.model || env('MODEL') || profile.model;
  const voice = options.voice || env('VOICE') || profile.defaultVoice?.(model) || profile.voice;
  const timeoutMs = Number(options.timeoutMs ?? env('TIMEOUT_MS') ?? profile.timeoutMs ?? 45000);
  const speed = Number(options.speed ?? 1);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) {
    throw new Error('TTS timeoutMs must be an integer in 1–600000.');
  }
  if (!Number.isFinite(speed) || speed < 0.25 || speed > 4) throw new Error('TTS speed must be 0.25–4.');
  const responseFormat = options.responseFormat || env('RESPONSE_FORMAT') || 'wav';
  if (!SPEECH_FORMATS.includes(responseFormat)) throw new Error('Unsupported TTS responseFormat.');

  // Credentials belong to the configured endpoint. An override must supply its own key.
  const configured = baseUrl === (env('BASE_URL') || profile.baseUrl);
  const fallback = profile.keyEnv && process.env[profile.keyEnv];
  const apiKey = options.apiKey ?? (configured ? env('API_KEY') || fallback : undefined);
  return {
    profile, provider: profile.id, baseUrl, apiKey, model, voice, speed, timeoutMs, responseFormat,
    language: options.language || env('LANGUAGE') || 'Auto',
    instructions: options.instructions || env('INSTRUCTIONS'),
  };
}
