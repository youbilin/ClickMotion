import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { createProject } from '../packages/core/model.js';
import { writeProject } from '../packages/engine/workspace.mjs';
import { addCodeSceneChecked } from '../packages/engine/scenes.mjs';
import { renderVideo, remuxAudio } from '../packages/engine/render/stage-composer.mjs';
import { exportStageSamplePlayer } from '../packages/engine/render/sample-player.mjs';
import { detectMediaBinaries, probeMedia } from '../packages/engine/render/media.mjs';
import { chromiumPath, launchBrowser } from '../packages/engine/browser.mjs';
import {
  REGISTER_PHYSICS,
  registerPhysics,
  springSum,
  onTwos,
  childLag,
  anticipationCurve,
  shapeMorphProgress,
} from '../packages/scene-runtime/kit/choreo.js';

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
const { ffmpeg, ffprobe } = detectMediaBinaries();
const hasMedia = ffmpeg.available && ffprobe.available;

function workspace(t, prefix = 'cv-v11-m3-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createToneWav(sec = 3, freq = 261.63, sampleRate = 48000) {
  const n = Math.round(sec * sampleRate);
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) {
    const s = Math.sin(2 * Math.PI * freq * (i / sampleRate)) * 0.25;
    pcm.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVEfmt ', 8);
  hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(sampleRate, 24); hdr.writeUInt32LE(sampleRate * 2, 28);
  hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([hdr, pcm]);
}

const MOVING_SCENE_HTML = `<!doctype html><html><body style="margin:0;background:#F4F0E6">
  <canvas id="c" width="640" height="360" style="width:100%;height:100%;display:block"></canvas>
  <script>
    const c = document.getElementById('c');
    const ctx = c.getContext('2d');
    window.__CLICKVIDEO_SCENE__ = {
      async init() { this.seek(0); },
      seek(timeMs) {
        const p = Math.min(1, Math.max(0, timeMs / 2400));
        ctx.fillStyle = '#F4F0E6';
        ctx.fillRect(0, 0, 640, 360);
        ctx.fillStyle = '#1E5649';
        ctx.fillRect(36, 36, 180, 32);
        ctx.fillStyle = '#B44728';
        ctx.beginPath();
        ctx.arc(80 + p * 460, 190, 44, 0, Math.PI * 2);
        ctx.fill();
        return { focusAnchor: { cx: (80 + p * 460) / 640, cy: 190 / 360 } };
      },
      destroy() {},
    };
  </script>
</body></html>`;

test('choreo.js V11 physics primitives produce deterministic springSum, onTwos, childLag, anticipation, and register physics', () => {
  assert.equal(registerPhysics('clean').fps, 60);
  assert.equal(registerPhysics('handmade').onTwos, true);
  assert.equal(onTwos(100, 24), onTwos(120, 24));
  assert.ok(onTwos(190, 24) > onTwos(100, 24));
  assert.equal(childLag(150, 1, { fps: 30, framesPerLevel: 3 }), 50);

  const s = springSum(400, [{ atMs: 0, delta: 100 }, { atMs: 250, delta: -40 }]);
  assert.ok(s > 60 && s < 105, `Unexpected springSum value: ${s}`);
  assert.ok(anticipationCurve(0.08) < 0);
  assert.ok(anticipationCurve(1.0) === 1);
  assert.equal(shapeMorphProgress(260, { startMs: 0, durationMs: 520 }), 0.5);
  assert.equal(Object.keys(REGISTER_PHYSICS).length, 4);
});

test('clipRange + motionBlurSamples render, remuxAudio stream-copy, and portable 20s HTML sample player work end-to-end', { skip: !hasBrowser || !hasMedia }, async (t) => {
  const dir = workspace(t);
  const projectPath = join(dir, 'v11-m3');
  const bgmRel = 'audio/bgm/bgmA.wav';
  const bgmAbs = join(projectPath, bgmRel);
  writeProject(projectPath, createProject({
    projectId: 'v11-m3',
    title: 'V11 M3 Craft Test',
    canvas: { width: 640, height: 360, fps: 30, theme: 'editorial-paper' },
    tracks: { audio: { bgm: [{ id: 'bgm', src: bgmRel, volume: 0.35 }] } },
  }));
  writeFileSync(bgmAbs, createToneWav(3, 220));

  await addCodeSceneChecked(projectPath, {
    source: MOVING_SCENE_HTML,
    durationMs: 2400,
  });

  // 1. Subframe motion blur + clipRange slice render
  const sliceMp4 = join(projectPath, 'exports', 'slice-blur.mp4');
  const sliced = await renderVideo(projectPath, {
    outputPath: sliceMp4,
    preset: 'draft',
    width: 640,
    height: 360,
    fps: 30,
    clipRange: [400, 1400],
    motionBlurSamples: 3,
    shutterAngle: 180,
    audio: true,
    pipeline: 'chromium',
  });
  assert.equal(sliced.frameCount, 30);
  assert.equal(sliced.motionBlurSamples, 3);
  const probed = await probeMedia(sliceMp4);
  assert.equal(Number(probed.streams.find((s) => s.codec_type === 'video')?.nb_frames), 30);

  // 2. Audio-only stream-copy remux without re-rendering frames
  const remuxOut = join(projectPath, 'exports', 'slice-remux.mp4');
  const remuxed = await remuxAudio(sliceMp4, projectPath, remuxOut);
  assert.equal(existsSync(remuxed.outputPath), true);
  const remuxProbe = await probeMedia(remuxed.outputPath);
  assert.equal(remuxProbe.streams.some((s) => s.codec_type === 'audio'), true);

  // 3. Portable HTML sample player
  const sampleDir = join(projectPath, 'exports', 'sample-player');
  const sampleRes = await exportStageSamplePlayer(projectPath, { outputDir: sampleDir, durationLimitMs: 20000 });
  assert.equal(existsSync(sampleRes.entryPath), true);

  // Ensure zero leaked Windows/POSIX absolute paths in bundle & index HTML
  const bundleRaw = readFileSync(join(sampleDir, 'project-bundle.json'), 'utf8');
  const idxRaw = readFileSync(sampleRes.entryPath, 'utf8');
  assert.equal(/[A-Za-z]:\\\\|D:\\\\|C:\\\\/i.test(bundleRaw), false);
  assert.equal(/[A-Za-z]:\\\\|\/Users\//i.test(idxRaw), false);

  // Serve statically and verify real headless Chromium boots and seeks via ?t=0.8
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.png': 'image/png' };
  const server = createServer((req, res) => {
    const cleanPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
    const target = resolve(sampleDir, rel);
    if (!target.startsWith(resolve(sampleDir)) || !existsSync(target) || !statSync(target).isFile()) {
      res.writeHead(404); res.end(); return;
    }
    res.setHeader('Content-Type', mime[extname(target).toLowerCase()] || 'application/octet-stream');
    createReadStream(target).pipe(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const browser = await launchBrowser({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    const failedUrls = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('requestfailed', (req) => failedUrls.push(req.url()));
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html?t=0.8`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__CV_PLAYER_READY__ === true, null, { timeout: 10000 });
    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`);
    assert.deepEqual(failedUrls, [], `Failed requests: ${failedUrls.join(', ')}`);
    const png = await page.screenshot({ type: 'png' });
    assert.ok(png.length > 5000);
  } finally {
    await browser.close();
  }
});
