import fs from 'node:fs';
import path from 'node:path';
import { decodeAudio, defaultFfmpegBinary, pcmToWav } from './media.mjs';
import { synthesizeScoreBed, synthesizeTransitionSfx } from './score-engine.mjs';

function mixLinear(dest, src, offsetSample, gain = 1) {
  for (let i = 0; i < src.length; i += 1) {
    const idx = offsetSample + i;
    if (idx < 0 || idx >= dest.length) continue;
    dest[idx] += src[i] * gain;
  }
}

/**
 * Mixes 48kHz stereo master WAV:
 * - places per-segment mono/stereo voiceover tracks at exact `startMs`
 * - synthesizes subtle musical BGM bed and ducks it by -18 dB where voice is active
 * - overlays soft musical transition cues (`transitions[]`)
 * - soft-limits peaks to -1 dBFS (~0.891)
 */
export async function mixMasterAudio({
  voiceovers = [],
  totalDurationMs = 4000,
  transitions = [],
  scorePreset = 'editorial-minimal',
  outputWavPath,
  ffmpeg = defaultFfmpegBinary(),
  sampleRate = 48000,
} = {}) {
  const durationMs = Math.max(500, Math.round(Number(totalDurationMs) || 4000));
  const totalFrames = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const stereo = new Float32Array(totalFrames * 2);

  // Track voice activity envelope per frame for BGM ducking
  const duckEnvelope = new Float32Array(totalFrames);
  duckEnvelope.fill(1);

  for (const vo of voiceovers) {
    if (!vo?.wavPath || !fs.existsSync(vo.wavPath)) continue;
    const decoded = await decodeAudio(vo.wavPath, { ffmpeg, sampleRate, channels: 1 });
    const startFrame = Math.max(0, Math.round(((vo.startMs || 0) / 1000) * sampleRate));
    const gain = Number.isFinite(Number(vo.gain)) ? Number(vo.gain) : 0.94;
    for (let i = 0; i < decoded.samples.length; i += 1) {
      const f = startFrame + i;
      if (f >= totalFrames) break;
      const sample = decoded.samples[i] * gain;
      stereo[f * 2] += sample;
      stereo[f * 2 + 1] += sample;
      duckEnvelope[f] = 0.125; // -18 dB under speech
    }
  }

  // Smooth ducking envelope (120ms attack/release moving box)
  const smoothWin = Math.round(sampleRate * 0.08);
  let acc = smoothWin;
  const smoothed = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i += 1) {
    acc += duckEnvelope[i];
    if (i >= smoothWin) acc -= duckEnvelope[i - smoothWin];
    else acc -= 1;
    smoothed[i] = Math.max(0.125, Math.min(1, acc / smoothWin));
  }

  const scoreBed = synthesizeScoreBed(durationMs, scorePreset, sampleRate);
  for (let i = 0; i < totalFrames; i += 1) {
    const duck = smoothed[i];
    stereo[i * 2] += (scoreBed[i * 2] || 0) * duck;
    stereo[i * 2 + 1] += (scoreBed[i * 2 + 1] || 0) * duck;
  }

  for (const tr of transitions) {
    const sfx = synthesizeTransitionSfx(tr.mechanism || 'camera-pan', sampleRate);
    const startFrame = Math.max(0, Math.round(((tr.atMs || 0) / 1000) * sampleRate));
    for (let i = 0; i < sfx.length; i += 1) {
      const f = startFrame + i;
      if (f >= totalFrames) break;
      stereo[f * 2] += sfx[i];
      stereo[f * 2 + 1] += sfx[i];
    }
  }

  // Soft-limiter to -1 dBFS (0.891)
  const ceiling = 0.891;
  let peak = 0;
  for (let i = 0; i < stereo.length; i += 1) {
    const a = Math.abs(stereo[i]);
    if (a > peak) peak = a;
  }
  if (peak > ceiling) {
    const scale = ceiling / peak;
    for (let i = 0; i < stereo.length; i += 1) {
      stereo[i] *= scale;
    }
  }

  const wavBuf = pcmToWav(stereo, { sampleRate, channels: 2 });
  if (outputWavPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputWavPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outputWavPath), wavBuf);
  }
  return {
    wavPath: outputWavPath ? path.resolve(outputWavPath) : null,
    durationMs,
    sampleRate,
    channels: 2,
    peak,
  };
}
