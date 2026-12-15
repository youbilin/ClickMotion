// Original sounds are built offline. Supply a pinned UI SFX checkout to rebuild the four imported cues.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decodeAudio, pcmToWav } from '../src/render/media.mjs';

const dir = new URL('../assets/audio/', import.meta.url);
fs.mkdirSync(dir, { recursive: true });
const rate = 48000;
let seed = 84122;
function noise() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 2147483648 - 1;
}

function sample(name, seconds, synth) {
  const pcm = new Float32Array(Math.round(rate * seconds));
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    const t = i / rate;
    pcm[i] = synth(t) * Math.min(1, t * 2000, (seconds - t) * 40);
    peak = Math.max(peak, Math.abs(pcm[i]));
  }
  fs.writeFileSync(new URL(name + '.wav', dir), pcmToWav(pcm.map((v) => v * 0.8 / peak)));
}

// Decaying resonators driven by a short impact or a continuous noise source.
function resonator(hz, decay) {
  const damping = Math.exp(-1 / (decay * rate));
  const a = 2 * damping * Math.cos(2 * Math.PI * hz / rate);
  const b = damping * damping;
  let prev = 0;
  let older = 0;
  return (excitation) => {
    const out = excitation + a * prev - b * older;
    older = prev;
    prev = out;
    return out;
  };
}

function impact(frequencies, decay) {
  const modes = frequencies.map((hz, i) => resonator(hz, decay / (1 + i * 0.35)));
  return (t) => {
    const strike = noise() * Math.exp(-t * 1400);
    return modes.reduce((sum, mode) => sum + mode(strike), strike * 2);
  };
}

// Preserve the seed position after the two retired key and glass patches.
for (let i = 0; i < 7680 + 26400; i++) noise();
sample('sub', 0.5, impact([61, 98, 182], 0.105));
let air = 0;
let bass = 0;
sample('air', 0.48, (t) => {
  const swell = Math.exp(-((t - 0.18) ** 2) / 0.009);
  air += (noise() - air) * (0.025 + swell * 0.16);
  bass += (air - bass) * 0.018;
  return (air - bass) * swell;
});

for (const [name, frequencies] of Object.entries({
  'editorial-minimal': [146.83, 220, 329.63, 369.99, 440],
  'warm-documentary': [130.81, 196, 246.94, 293.66, 392],
  'precision-pulse': [164.81, 246.94, 329.63, 493.88, 739.99],
})) {
  const modes = frequencies.map((hz, i) => resonator(hz, 0.36 + 0.11 * i));
  sample(name, 10, (t) => modes.reduce((sum, mode, i) => {
    const beat = (t + i * 1.25) % 5;
    const gain = name === 'precision-pulse' ? 0.12 + Math.exp(-beat * 5) : 0.3 + Math.exp(-beat);
    return sum + mode(noise() * gain);
  }, 0));
}

if (process.argv[2]) {
  const sources = JSON.parse(fs.readFileSync(new URL('uisfx.json', dir), 'utf8'));
  const cues = [];
  for (const { file, source, sha256 } of sources.cues) {
    const input = path.resolve(process.argv[2], 'packages/uisfx/sounds', source);
    const digest = createHash('sha256').update(fs.readFileSync(input)).digest('hex');
    if (digest !== sha256) throw new Error('Unexpected UI SFX source for ' + file);
    const { samples } = await decodeAudio(input, { sampleRate: rate, channels: 1 });
    const peak = samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
    if (!(peak > 0 && peak < 1)) throw new Error('Invalid peak in ' + file);
    // Keep the attack. Gently ramp both endpoints and preserve the full decay.
    const pcm = samples.map((v, i) => v * 0.8 / peak * Math.min(1, i / 12, (samples.length - 1 - i) / 240));
    cues.push([file, pcmToWav(pcm)]);
  }
  for (const [file, wav] of cues) fs.writeFileSync(new URL(file, dir), wav);
}
