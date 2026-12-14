import fs from 'node:fs';
import path from 'node:path';
import { defaultFfmpegBinary, pcmToWav, runMediaCommand } from '../render/media.mjs';
import { parseNarrationMarkup, scriptWords, stripCueMarkup } from '../captions/captions.js';

function cleanSpeakText(raw) {
  return stripCueMarkup(parseNarrationMarkup(raw).plainText).replace(/\s+/g, ' ').trim();
}

/**
 * Generates deterministic speech-cadence 48kHz mono WAV with clear syllable energy envelopes
 * so `speechRegions` and `alignKnownScript` compute realistic word timestamps offline & in CI.
 */
function synthesizeCadenceWav(text, { speed = 1, sampleRate = 48000 } = {}) {
  const clean = cleanSpeakText(text) || 'ClickMotion';
  const words = scriptWords(clean);
  const wordCount = Math.max(1, words.length);
  const charCount = clean.replace(/\s+/g, '').length;
  const estMs = Math.max(1200, Math.round(((charCount * 145 + wordCount * 90) / Math.max(0.5, speed))));
  const totalSamples = Math.round((estMs / 1000) * sampleRate);
  const samples = new Float32Array(totalSamples);

  const slot = Math.floor(totalSamples / wordCount);
  for (let w = 0; w < wordCount; w += 1) {
    const start = w * slot + Math.round(sampleRate * 0.02);
    const end = Math.min(totalSamples, (w + 1) * slot - Math.round(sampleRate * 0.035));
    const len = Math.max(1, end - start);
    const f0 = 148 + (w % 5) * 14;
    for (let i = 0; i < len; i += 1) {
      const t = i / sampleRate;
      const env = Math.sin((Math.PI * i) / len);
      const voice = (Math.sin(2 * Math.PI * f0 * t) * 0.6 + Math.sin(2 * Math.PI * f0 * 2.02 * t) * 0.25) * env;
      samples[start + i] = voice * 0.42;
    }
  }
  return {
    wavBuffer: pcmToWav(samples, { sampleRate, channels: 1 }),
    durationMs: estMs,
  };
}

export async function synthesizeSpeech({
  text,
  outputPath,
  provider = 'synthetic',
  voice = 'zh-CN-YunxiNeural',
  speed = 1,
  baseUrl = process.env.CLICKMOTION_TTS_BASE_URL || 'https://api.openai.com/v1',
  apiKey = process.env.CLICKMOTION_TTS_API_KEY || process.env.OPENAI_API_KEY || '',
  model = 'gpt-4o-mini-tts',
  ffmpeg = defaultFfmpegBinary(),
  signal,
} = {}) {
  const clean = cleanSpeakText(text);
  if (!clean) {
    throw new Error('TTS narration text is empty.');
  }
  const absOut = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  if (provider === 'openai-compatible') {
    if (!apiKey) {
      throw new Error('openai-compatible TTS requires CLICKMOTION_TTS_API_KEY or OPENAI_API_KEY.');
    }
    const res = await fetch(`${String(baseUrl).replace(/\/+$/, '')}/audio/speech`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, voice, input: clean, speed }),
      signal: signal || AbortSignal.timeout(45000),
    });
    if (!res.ok) {
      throw new Error(`TTS provider returned HTTP ${res.status}`);
    }
    const rawBuf = Buffer.from(await res.arrayBuffer());
    const tmpRaw = `${absOut}.raw`;
    fs.writeFileSync(tmpRaw, rawBuf);
    try {
      await runMediaCommand(ffmpeg, ['-v', 'error', '-y', '-i', tmpRaw, '-ac', '1', '-ar', '48000', absOut], { signal });
    } finally {
      if (fs.existsSync(tmpRaw)) fs.unlinkSync(tmpRaw);
    }
    return { wavPath: absOut, provider: 'openai-compatible' };
  }

  if (provider === 'edge-tts') {
    const tmpMp3 = `${absOut}.mp3`;
    const ratePct = `${speed >= 1 ? '+' : ''}${Math.round((speed - 1) * 100)}%`;
    try {
      await runMediaCommand(process.env.PYTHON_BIN || 'python', [
        '-m', 'edge_tts', '--text', clean, '--voice', voice, `--rate=${ratePct}`, '--write-media', tmpMp3,
      ], { signal, timeoutMs: 45000 });
      await runMediaCommand(ffmpeg, ['-v', 'error', '-y', '-i', tmpMp3, '-ac', '1', '-ar', '48000', absOut], { signal });
    } finally {
      if (fs.existsSync(tmpMp3)) fs.unlinkSync(tmpMp3);
    }
    return { wavPath: absOut, provider: 'edge-tts' };
  }

  const { wavBuffer, durationMs } = synthesizeCadenceWav(clean, { speed });
  fs.writeFileSync(absOut, wavBuffer);
  return { wavPath: absOut, provider: 'synthetic', durationMs };
}
