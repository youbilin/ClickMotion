import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { renderAudio } from '../apps/motion-engine/src/render/audio-cache.mjs';
import { mixMasterAudio } from '../apps/motion-engine/src/render/audio-mixer.mjs';
import { decodeAudio, defaultFfmpegBinary, probeMedia } from '../apps/motion-engine/src/render/media.mjs';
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

test('CC0 bank fits the budget and six distinct cues have clean endpoints and controlled 100ms levels', () => {
  const root = new URL('../apps/motion-engine/assets/audio/', import.meta.url);
  const files = fs.readdirSync(root).filter((name) => name.endsWith('.wav'));
  const manifest = JSON.parse(fs.readFileSync(new URL('uisfx.json', root)));
  assert.equal(manifest.license, 'CC0-1.0');
  assert.equal(manifest.cues.length, 4);
  for (const { file, sha256 } of manifest.cues) {
    assert.match(sha256, /^[a-f0-9]{64}$/);
    const wav = fs.readFileSync(new URL(file, root));
    assert.equal(wav.toString('ascii', 36, 40), 'data');
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.deepEqual([wav.readUInt16LE(20), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34)], [1, 1, 48000, 16]);
  }
  assert.equal(files.length, 9);
  assert.ok(files.reduce((n, file) => n + fs.statSync(new URL(file, root)).size, 0) < 5_000_000);
  const mechanisms = ['hard-contrast-cut', 'trace-continuation', 'token-morph', 'camera-pan', 'zoom-dive', 'depth-tilt-bridge'];
  const samples = mechanisms.map((key) => synthesizeTransitionSfx(key));
  assert.equal(new Set(samples.map((s) => s.length)).size, 6);
  for (const [index, pcm] of samples.entries()) {
    assert.ok(pcm[0] === 0 && pcm.at(-1) === 0 && pcm.every((x) => Math.abs(x) < 0.08));
    let energy = 0;
    let max = 0;
    for (let i = 0; i < pcm.length; i++) {
      energy += pcm[i] ** 2 - (pcm[i - 4800] ?? 0) ** 2;
      max = Math.max(max, energy);
    }
    const db = 10 * Math.log10(max / 4800);
    assert.ok(db > -43 && db < (index < 4 ? -36 : -30), mechanisms[index] + ' ' + db);
  }
});

test('audio receipts reject damaged outputs, changed inputs and stale loudness without retaining voice files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-mix-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cacheDir = path.join(dir, 'cache');
  const outputWavPath = path.join(dir, 'master.wav');
  const wavPath = path.join(dir, 'voice.wav');
  const fixture = (name) => fs.copyFileSync(new URL('../apps/motion-engine/assets/audio/' + name + '.wav', import.meta.url), wavPath);
  fixture('air');
  const options = { voiceovers: [{ wavPath, startMs: 0 }], totalDurationMs: 1200, outputWavPath,
    transitions: [{ atMs: 560, mechanism: 'camera-pan' }], ffmpeg: defaultFfmpegBinary(),
    scorePreset: 'editorial-minimal', targetLufs: -14 };
  const render = () => renderAudio(options, cacheDir);
  const first = await render();
  assert.equal(first.cacheHit, false);
  assert.deepEqual(await render(), { ...first, cacheHit: true });
  const original = fs.readFileSync(outputWavPath);
  fs.truncateSync(outputWavPath, 20);
  assert.equal((await render()).cacheHit, false);
  assert.deepEqual(fs.readFileSync(outputWavPath), original);
  const receipt = path.join(cacheDir, 'audio.json');
  for (const bad of ['{', 'null', fs.readFileSync(receipt, 'utf8').replace('-14', '-16')]) {
    fs.writeFileSync(receipt, bad);
    assert.equal((await render()).cacheHit, false);
  }
  for (const change of [() => fixture('sub'), () => { options.voiceovers[0].gain = 0.6; },
    () => { options.voiceovers[0].startMs = 110; }, () => { options.transitions[0].atMs = 600; },
    () => { options.transitions[0].mechanism = 'token-morph'; }, () => { options.targetLufs = -16; },
    () => { options.totalDurationMs = 1500; }, () => { options.scorePreset = 'silent'; }]) {
    change();
    assert.equal((await render()).cacheHit, false);
  }
  options.transitions = [];
  assert.equal((await render()).cacheHit, true);
  assert.equal((await renderAudio(options, null)).cacheHit, false);
  assert.deepEqual(fs.readdirSync(cacheDir), ['audio.json']);
  assert.ok(!fs.readFileSync(receipt, 'utf8').includes('voice.wav'));
});
