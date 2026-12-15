import fs from 'node:fs';

export const SCORE_PRESETS = Object.freeze({
  'editorial-minimal': 0.055,
  'warm-documentary': 0.06,
  'precision-pulse': 0.048,
  silent: 0,
});
// Gains are relative to the 0.8 peak in each source. Keep the voiced midrange
// of the glass and swipe cues below the shorter switch transients.
const cues = new Map([
  ['hard-contrast-cut', ['snap', 0.060]],
  ['trace-continuation', ['key', 0.070]],
  ['token-morph', ['glass', 0.038]],
  ['camera-pan', ['swipe', 0.045]],
  ['zoom-dive', ['air', 0.095]],
  ['depth-tilt-bridge', ['sub', 0.095]],
]);

const sampleFile = (name) => new URL('../../assets/audio/' + name + '.wav', import.meta.url);
const presetFor = (name) => Object.hasOwn(SCORE_PRESETS, name) ? name : 'editorial-minimal';
const cueFor = (name) => cues.get(name) ?? cues.get('zoom-dive');

export function scoreFiles(presetName, transitions) {
  const preset = presetFor(presetName);
  if (preset === 'silent') return [];
  return [...new Set([preset, ...transitions.map((tr) => cueFor(tr.mechanism || 'camera-pan')[0])])].map(sampleFile);
}

function readSample(name) {
  const buf = fs.readFileSync(sampleFile(name));
  // Fixed header from build-audio.mjs / pcmToWav. Only internal assets use this reader.
  const pcm = new Float32Array((buf.length - 44) / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = buf.readInt16LE(44 + i * 2) / 32768;
  return pcm;
}

export function synthesizeScoreBed(durationMs, presetName = 'editorial-minimal', sampleRate = 48000) {
  const frames = Math.max(1, Math.round(durationMs * sampleRate / 1000));
  const out = new Float32Array(frames * 2);
  const preset = presetFor(presetName);
  const gain = SCORE_PRESETS[preset];
  if (!gain) return out;
  const bed = readSample(preset);
  const overlap = 24000;
  const period = bed.length - overlap;
  const fade = Math.min(sampleRate * 0.5, frames / 4);
  function loop(index) {
    const i = index % period;
    if (i >= overlap) return bed[i];
    const u = i / overlap;
    return bed[i + period] * Math.sqrt(1 - u) + bed[i] * Math.sqrt(u);
  }
  for (let i = 0; i < frames; i++) {
    const level = gain * Math.min(1, i / fade, (frames - 1 - i) / fade);
    const pos = Math.floor(i * 48000 / sampleRate);
    out[2 * i] = loop(pos) * level;
    out[2 * i + 1] = (0.65 * loop(pos) + 0.35 * loop(pos + 7051)) * level;
  }
  return out;
}

export function synthesizeTransitionSfx(mechanism = 'camera-pan', sampleRate = 48000) {
  const [name, gain] = cueFor(mechanism);
  const pcm = readSample(name);
  const out = new Float32Array(Math.round(pcm.length * sampleRate / 48000));
  for (let i = 0; i < out.length; i++) out[i] = pcm[Math.floor(i * 48000 / sampleRate)] * gain;
  return out;
}
