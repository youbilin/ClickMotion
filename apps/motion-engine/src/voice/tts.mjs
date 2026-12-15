import fs from 'node:fs';
import path from 'node:path';
import { defaultFfmpegBinary, probeMedia, runMediaCommand } from '../render/media.mjs';
import { parseNarrationMarkup, stripCueMarkup } from '../captions/captions.js';
import { matchScript, validateWords } from '../captions/forced-aligner.mjs';
import { resolveTtsConfig } from './providers/index.mjs';

async function convertToWav({ audio, tempo = 1, pcm = false }, wavPath, ffmpeg, signal) {
  if (!Buffer.isBuffer(audio) || !audio.length || (pcm && audio.length % 2)) {
    throw new Error('TTS provider returned invalid audio bytes.');
  }
  // Only read the supplied bytes. Headerless speech PCM is signed 16-bit, 24 kHz mono.
  const input = pcm ? ['-f', 's16le', '-ar', '24000', '-ac', '1'] : [];
  const filters = tempo === 1 ? [] : ['-af', 'atempo=' + tempo];
  try {
    await runMediaCommand(ffmpeg, [
      '-v', 'error', '-xerror', '-protocol_whitelist', 'pipe', ...input, '-i', 'pipe:0',
      '-map', '0:a:0', ...filters, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', wavPath,
    ], { input: audio, signal, timeoutMs: 0 });
  } catch (err) {
    signal.throwIfAborted();
    if (err.code) throw err;
    throw new Error('Cannot decode TTS audio. Check the response format and FFmpeg support.');
  }
  const media = await probeMedia(wavPath, { signal });
  if (!media.durationMs) throw new Error('TTS response has no playable audio.');
  return media.durationMs;
}

export async function synthesizeSpeech({
  text, outputPath, provider = 'synthetic', ffmpeg = defaultFfmpegBinary(), signal, wordTimestamps = false, ...options
} = {}) {
  signal?.throwIfAborted();
  const clean = stripCueMarkup(parseNarrationMarkup(text).plainText).replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('TTS narration text is empty.');
  const { profile, ...config } = resolveTtsConfig(provider, options);
  if (wordTimestamps && !profile.supportsWordTimestamps?.(config.model)) {
    throw new Error('Provider alignment requires a Qwen Audio SpeechSynthesizer service with word timestamps.');
  }
  const deadline = AbortSignal.timeout(config.timeoutMs);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const wavPath = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(wavPath), { recursive: true });
  const workDir = fs.mkdtempSync(path.join(path.dirname(wavPath), '.tts-'));
  const staged = path.join(workDir, 'output.wav');
  try {
    const result = await profile.synthesize({ ...config, text: clean, wordTimestamps, signal: active, workDir });
    active.throwIfAborted();
    let durationMs = result.durationMs;
    if (result.wavBuffer) fs.writeFileSync(staged, result.wavBuffer);
    else durationMs = await convertToWav(result, staged, ffmpeg, active);
    const words = wordTimestamps ? matchScript(validateWords(result.words, durationMs), text) : undefined;
    if (words?.some(w => w.startMs >= w.endMs)) throw new Error('Invalid provider word duration.');
    active.throwIfAborted();
    fs.renameSync(staged, wavPath);
    return { wavPath, provider: profile.id, model: config.model, voice: config.voice, durationMs, usage: result.usage, words };
  } catch (error) {
    active.throwIfAborted();
    throw error;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
  }
}
