import fs from 'node:fs';
import path from 'node:path';
import { pcmToWav, runMediaCommand } from '../../render/media.mjs';
import { scriptWords } from '../../captions/captions.js';

// Deterministic cadence for offline previews and CI. No speech model or FFmpeg needed.
function synthesizeCadenceWav(text, { speed = 1, sampleRate = 48000 } = {}) {
  const clean = text;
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
      samples[start + i] = (Math.sin(2 * Math.PI * f0 * t) * 0.6 + Math.sin(2 * Math.PI * f0 * 2.02 * t) * 0.25) * env * 0.42;
    }
  }
  return { wavBuffer: pcmToWav(samples, { sampleRate, channels: 1 }), durationMs: estMs };
}


export const synthetic = {
  id: 'synthetic',
  synthesize: ({ text, speed }) => synthesizeCadenceWav(text, { speed }),
};

export const edgeTts = {
  id: 'edge-tts', voice: 'zh-CN-YunxiNeural',
  async synthesize({ text, voice, speed, signal, workDir }) {
    const mp3Path = path.join(workDir, 'edge.mp3');
    const rate = (speed >= 1 ? '+' : '') + Math.round((speed - 1) * 100) + '%';
    await runMediaCommand(process.env.PYTHON_BIN || 'python', [
      '-m', 'edge_tts', '--text', text, '--voice', voice, '--rate=' + rate, '--write-media', mp3Path,
    ], { signal, timeoutMs: 0 });
    return { audio: fs.readFileSync(mp3Path) };
  },
};
