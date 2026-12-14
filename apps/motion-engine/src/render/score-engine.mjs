/**
 * Pure-JS 48kHz stereo score bed & subtle musical transition SFX synthesizer.
 */
export const SCORE_PRESETS = Object.freeze({
  'editorial-minimal': {
    rootHz: 220, // A3
    chordRatios: [1, 1.25, 1.5, 1.875], // Amaj7
    bpm: 78,
    baseGain: 0.055,
  },
  'warm-documentary': {
    rootHz: 196, // G3
    chordRatios: [1, 1.25, 1.5, 2], // G major
    bpm: 84,
    baseGain: 0.06,
  },
  'precision-pulse': {
    rootHz: 261.63, // C4
    chordRatios: [1, 1.5, 2], // clean open fifths
    bpm: 102,
    baseGain: 0.048,
  },
  silent: {
    rootHz: 220,
    chordRatios: [1],
    bpm: 60,
    baseGain: 0,
  },
});

export function synthesizeScoreBed(durationMs, presetName = 'editorial-minimal', sampleRate = 48000) {
  const preset = SCORE_PRESETS[presetName] || SCORE_PRESETS['editorial-minimal'];
  const frames = Math.max(1, Math.round((Math.max(0, durationMs) / 1000) * sampleRate));
  const out = new Float32Array(frames * 2);
  if (preset.baseGain <= 0) return out;

  const beatSec = 60 / preset.bpm;
  const fadeSamples = Math.min(Math.round(sampleRate * 0.6), Math.floor(frames * 0.25));

  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    // Gentle chord pad + soft quarter-note pulse
    let left = 0;
    let right = 0;
    for (let c = 0; c < preset.chordRatios.length; c += 1) {
      const freq = preset.rootHz * preset.chordRatios[c];
      const mod = 1 + 0.0012 * Math.sin(2 * Math.PI * 0.25 * t + c);
      const tone = Math.sin(2 * Math.PI * freq * mod * t) / preset.chordRatios.length;
      const pan = 0.5 + (c % 2 === 0 ? -0.18 : 0.18);
      left += tone * (1 - pan);
      right += tone * pan;
    }

    const beatPhase = (t % (beatSec * 2)) / (beatSec * 2);
    const pulseEnv = Math.exp(-beatPhase * 5.5) * 0.35;
    const pulse = Math.sin(2 * Math.PI * (preset.rootHz * 0.5) * t) * pulseEnv;

    let env = 1;
    if (i < fadeSamples) env = i / Math.max(1, fadeSamples);
    else if (i > frames - fadeSamples) env = (frames - i) / Math.max(1, fadeSamples);

    const g = preset.baseGain * env;
    out[i * 2] = (left + pulse) * g;
    out[i * 2 + 1] = (right + pulse) * g;
  }
  return out;
}

export function synthesizeTransitionSfx(mechanism = 'camera-pan', sampleRate = 48000) {
  const durationSec = mechanism === 'hard-contrast-cut' ? 0.12 : 0.24;
  const frames = Math.max(1, Math.round(durationSec * sampleRate));
  const out = new Float32Array(frames);

  const startHz = mechanism === 'zoom-dive' ? 320 : mechanism === 'token-morph' ? 520 : 280;
  const endHz = mechanism === 'zoom-dive' ? 660 : mechanism === 'token-morph' ? 780 : 420;

  let phase = 0;
  for (let i = 0; i < frames; i += 1) {
    const u = i / frames;
    const freq = startHz + (endHz - startHz) * u;
    phase += (2 * Math.PI * freq) / sampleRate;
    const env = Math.sin(Math.PI * u) * Math.exp(-u * 3.2);
    out[i] = Math.sin(phase) * env * 0.09;
  }
  return out;
}
