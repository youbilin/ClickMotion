import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultFfmpegBinary, detectMediaBinaries, runMediaCommand } from '../packages/engine/render/media.mjs';
import { runDeliveredVideoQa } from '../packages/engine/render/pixel-qa.mjs';
import { analyzeAudioDynamics } from '../packages/engine/render/audio-audit.mjs';

const requireEngine = createRequire(new URL('../packages/engine/package.json', import.meta.url));
const { createCanvas, loadImage } = requireEngine('@napi-rs/canvas');

const { ffmpeg, ffprobe } = detectMediaBinaries();
const hasMedia = ffmpeg.available && ffprobe.available;

function workspace(t, prefix = 'cv-v11-m2-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function encodePngSequenceToMp4(frameDir, outMp4, fps = 10) {
  await runMediaCommand(defaultFfmpegBinary(), [
    '-v', 'error', '-y',
    '-framerate', String(fps),
    '-i', join(frameDir, 'f_%03d.png'),
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    outMp4,
  ]);
}

function drawSampleFrame(w, h, mode, idx) {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  if (mode === 'black') {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    return c.toBuffer('image/png');
  }
  if (mode === 'flash') {
    ctx.fillStyle = '#0A1A4A';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#FF3366';
    ctx.fillRect(40, 40, w - 80, h - 80);
    return c.toBuffer('image/png');
  }
  ctx.fillStyle = '#F4F0E6';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#1E5649';
  ctx.fillRect(36, 36, 220, 44);
  ctx.fillStyle = '#B44728';
  ctx.beginPath();
  ctx.arc(100 + idx * 18, 200, 48, 0, Math.PI * 2);
  ctx.fill();
  return c.toBuffer('image/png');
}

test('runDeliveredVideoQa generates 360px phone & 0-3s hook sheets and detects black frames and single-frame flash spikes', { skip: !hasMedia }, async (t) => {
  const dir = workspace(t);

  // 1. Clean video (20 frames @ 10fps = 2.0s)
  const cleanDir = join(dir, 'clean');
  mkdirSync(cleanDir, { recursive: true });
  for (let i = 0; i < 20; i += 1) {
    writeFileSync(join(cleanDir, `f_${String(i).padStart(3, '0')}.png`), drawSampleFrame(640, 360, 'normal', i));
  }
  const cleanMp4 = join(dir, 'clean.mp4');
  await encodePngSequenceToMp4(cleanDir, cleanMp4, 10);

  const cleanQa = await runDeliveredVideoQa(cleanMp4, { outputDir: join(dir, 'qa-clean') });
  assert.equal(cleanQa.ok, true, JSON.stringify(cleanQa.issues));
  assert.equal(cleanQa.metrics.blackFrameCount, 0);
  assert.equal(cleanQa.metrics.flashFrameCount, 0);
  assert.ok(cleanQa.metrics.frame0ActiveRatio >= 0.015);
  assert.equal(existsSync(cleanQa.hookSheetPath), true);
  assert.equal(existsSync(cleanQa.phoneSheetPath), true);
  assert.equal(existsSync(cleanQa.criticPackPath), true);

  const phoneImg = await loadImage(readFileSync(cleanQa.phoneSheetPath));
  assert.ok(phoneImg.width >= 360 * 3);

  // 2. Defective video: frame 0 black + frame 10 single-frame flash
  const badDir = join(dir, 'bad');
  mkdirSync(badDir, { recursive: true });
  for (let i = 0; i < 20; i += 1) {
    const mode = i === 0 ? 'black' : i === 10 ? 'flash' : 'normal';
    writeFileSync(join(badDir, `f_${String(i).padStart(3, '0')}.png`), drawSampleFrame(640, 360, mode, i));
  }
  const badMp4 = join(dir, 'bad.mp4');
  await encodePngSequenceToMp4(badDir, badMp4, 10);

  const badQa = await runDeliveredVideoQa(badMp4, { outputDir: join(dir, 'qa-bad') });
  assert.equal(badQa.ok, false);
  assert.ok(badQa.metrics.blackFrameCount >= 1);
  assert.ok(badQa.metrics.flashFrameCount >= 1);
  assert.ok(badQa.issues.some((i) => i.code === 'blank-frame-0'));
  assert.ok(badQa.issues.some((i) => i.code === 'flash-frames'));
});

test('analyzeAudioDynamics detects pre-hero silence, loudest 100ms hit window, and dynamic spread', () => {
  const sr = 48000;
  const totalSec = 8;
  const stereo = new Float32Array(sr * totalSec * 2);

  // Build dynamic envelope:
  // 0.0s..4.0s moderate intro tone (-20 dBFS ~= 0.1 amp)
  // 4.0s..5.0s silence breath (< -40 dBFS)
  // 5.0s..5.5s loud payoff hit at 5200ms (-1 dBFS ~= 0.89 amp)
  // 5.5s..8.0s tail (-20 dBFS)
  for (let i = 0; i < sr * totalSec; i += 1) {
    const t = i / sr;
    let amp = 0.08;
    if (t >= 4.0 && t <= 5.0) amp = 0.0005;
    else if (t >= 5.1 && t <= 5.4) amp = 0.88;
    const s = Math.sin(2 * Math.PI * 220 * t) * amp;
    stereo[i * 2] = s;
    stereo[i * 2 + 1] = s;
  }

  const dyn = analyzeAudioDynamics(stereo, sr, { heroTimeMs: 5250 });
  assert.ok(dyn.loudest100msMs >= 5000 && dyn.loudest100msMs <= 5400, `Expected payoff peak near 5200ms, got ${dyn.loudest100msMs}`);
  assert.ok(dyn.silenceSpans.some((sp) => sp.durationMs >= 800 && sp.startMs >= 3900 && sp.endMs <= 5100), JSON.stringify(dyn.silenceSpans));
  assert.equal(dyn.hasPreHeroBreath, true);
  assert.ok(dyn.dynamicSpreadDb >= 10, `Expected wide dynamic spread >= 10 dB, got ${dyn.dynamicSpreadDb}`);
});
