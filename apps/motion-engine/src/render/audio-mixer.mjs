import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decodeAudio, defaultFfmpegBinary, pcmToWav, runMediaCommand } from './media.mjs';
import { synthesizeScoreBed, synthesizeTransitionSfx } from './score-engine.mjs';

async function masterWav(wav, output, ffmpeg, sampleRate, target, signal) {
  const filter = `loudnorm=I=${target}:TP=-1:LRA=11`;
  const args = ['-hide_banner', '-nostats', '-f', 'wav', '-i', 'pipe:0', '-af'];
  const { stderr } = await runMediaCommand(ffmpeg, [
    ...args, filter + ':print_format=json', '-f', 'null', '-',
  ], { input: wav, signal });
  const stats = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
  const values = [stats.input_i, stats.input_tp, stats.input_lra, stats.input_thresh, stats.target_offset];
  // Silence has no measurable integrated loudness and cannot be normalized.
  if (!values.every((value) => Number.isFinite(Number(value)))) {
    fs.writeFileSync(output, wav);
    return { normalized: false, target };
  }
  const measured = [
    'measured_I=' + stats.input_i, 'measured_TP=' + stats.input_tp,
    'measured_LRA=' + stats.input_lra, 'measured_thresh=' + stats.input_thresh,
    'offset=' + stats.target_offset, 'linear=true', 'print_format=json',
  ];
  const tmp = output + '.' + randomUUID() + '.wav';
  try {
    const pass = await runMediaCommand(ffmpeg, [
      ...args, [filter, ...measured].join(':'), '-ar', String(sampleRate), '-ac', '2', '-c:a', 'pcm_s16le', tmp,
    ], { input: wav, signal });
    const result = JSON.parse(pass.stderr.slice(pass.stderr.lastIndexOf('{'), pass.stderr.lastIndexOf('}') + 1));
    fs.renameSync(tmp, output);
    return { normalized: true, target, integrated: Number(result.output_i), truePeak: Number(result.output_tp) };
  } finally {
    fs.rmSync(tmp, { force: true });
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
  targetLufs = -14,
  signal,
} = {}) {
  const durationMs = Math.max(500, Math.round(Number(totalDurationMs) || 4000));
  const totalFrames = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const stereo = new Float32Array(totalFrames * 2);

  // Track voice activity envelope per frame for BGM ducking
  const duckEnvelope = new Float32Array(totalFrames);
  duckEnvelope.fill(1);

  for (const vo of voiceovers) {
    if (!vo?.wavPath || !fs.existsSync(vo.wavPath)) continue;
    const decoded = await decodeAudio(vo.wavPath, { ffmpeg, sampleRate, channels: 1, signal,
      filter: 'highpass=f=80,acompressor=threshold=0.125:ratio=2:attack=10:release=120' });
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

  // Smooth ducking envelope (80ms attack/release moving box)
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

  const effects = new Map();
  for (const tr of scorePreset === 'silent' ? [] : transitions) {
    const mechanism = tr.mechanism || 'camera-pan';
    if (!effects.has(mechanism)) effects.set(mechanism, synthesizeTransitionSfx(mechanism, sampleRate));
    const sfx = effects.get(mechanism);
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
  let loudness = null;
  if (outputWavPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputWavPath)), { recursive: true });
    loudness = await masterWav(wavBuf, path.resolve(outputWavPath), ffmpeg, sampleRate,
      Number(targetLufs) === -16 ? -16 : -14, signal);
  }
  return {
    wavPath: outputWavPath ? path.resolve(outputWavPath) : null,
    durationMs,
    sampleRate,
    channels: 2,
    peak,
    loudness,
  };
}
