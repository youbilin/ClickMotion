import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { mixMasterAudio } from '../apps/motion-engine/src/render/audio-mixer.mjs';
import { decodeAudio, probeMedia } from '../apps/motion-engine/src/render/media.mjs';
import { synthesizeTransitionSfx } from '../apps/motion-engine/src/render/score-engine.mjs';

test('mastering measures both loudness targets and preserves silent exports', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-audio-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outputWavPath = path.join(dir, 'master.wav');
  for (const targetLufs of [-14, -16]) {
    const result = await mixMasterAudio({ totalDurationMs: 3400, targetLufs, outputWavPath });
    assert.ok(result.loudness.normalized);
    assert.ok(Math.abs(result.loudness.integrated - targetLufs) < 0.6);
    assert.ok(result.loudness.truePeak <= -0.9);
    const { streams, durationMs } = await probeMedia(outputWavPath);
    assert.equal(Number(streams[0].sample_rate), 48000);
    assert.equal(streams[0].channels, 2);
    assert.ok(Math.abs(durationMs - 3400) <= 20);
  }
  const silent = await mixMasterAudio({ totalDurationMs: 800, scorePreset: 'silent', outputWavPath,
    transitions: [{ atMs: 250, mechanism: 'zoom-dive' }] });
  assert.equal(silent.loudness.normalized, false);
  assert.ok((await decodeAudio(outputWavPath)).samples.every((v) => v === 0));
});

test('sample library fits the budget and covers four distinct transition sounds', () => {
  const root = new URL('../apps/motion-engine/assets/audio/', import.meta.url);
  const files = fs.readdirSync(root).filter((name) => name.endsWith('.wav'));
  assert.equal(files.length, 7);
  assert.ok(files.reduce((n, file) => n + fs.statSync(new URL(file, root)).size, 0) < 5_000_000);
  const samples = ['hard-contrast-cut', 'zoom-dive', 'depth-tilt-bridge', 'token-morph'].map((key) => synthesizeTransitionSfx(key));
  assert.equal(new Set(samples.map((s) => s.length)).size, 4);
  assert.ok(samples.every((s) => s.some((v) => Math.abs(v) > 0.01)));
});
