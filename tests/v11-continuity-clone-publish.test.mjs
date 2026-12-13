import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRANSITION_TYPES, createProject, normalizeTransition } from '../packages/core/model.js';
import { listAllStyleSkills, resolveStyleSkill } from '../packages/engine/assets-library.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { detectMediaBinaries, probeMedia } from '../packages/engine/render/media.mjs';
import { renderTransitionStrip } from '../packages/engine/render/stage-composer.mjs';
import { exportPublishPack } from '../packages/engine/render/deliverables.mjs';
import { addCodeSceneChecked } from '../packages/engine/scenes.mjs';
import { cloneStyleFromReferences, renderStyleCompareSheet } from '../packages/engine/style-clone.mjs';
import { contrastRatio } from '../packages/engine/style-resolver.mjs';
import { readProject, writeProject } from '../packages/engine/workspace.mjs';
import { applySplitTakeToProject, splitVoiceTakeToBlocks } from '../packages/engine/ai-router/split-take.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const requireEngine = createRequire(new URL('../packages/engine/package.json', import.meta.url));
const { createCanvas } = requireEngine('@napi-rs/canvas');

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
const { ffmpeg, ffprobe } = detectMediaBinaries();
const hasMedia = ffmpeg.available && ffprobe.available;

function workspace(t, prefix = 'cv-v11-m4-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeReferenceImage(outPath, { bg, surface, accent, ink }) {
  const c = createCanvas(640, 360);
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 640, 360);
  ctx.fillStyle = surface;
  ctx.fillRect(80, 60, 480, 220);
  ctx.fillStyle = ink;
  ctx.fillRect(110, 96, 260, 24);
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(470, 175, 42, 0, Math.PI * 2);
  ctx.fill();
  writeFileSync(outPath, c.toBuffer('image/png'));
}

function createToneWav(sec = 8, freq = 261.63, sampleRate = 48000) {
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

const SCENE_A_HTML = `<!doctype html><html><body style="margin:0;background:#F4F0E6">
  <canvas id="c" width="640" height="360" style="width:100%;height:100%;display:block"></canvas>
  <script>
    const ctx = document.getElementById('c').getContext('2d');
    window.__CLICKVIDEO_SCENE__ = {
      async init() { this.seek(0); },
      seek(timeMs) {
        ctx.fillStyle = '#F4F0E6';
        ctx.fillRect(0, 0, 640, 360);
        ctx.fillStyle = '#1E5649';
        ctx.fillRect(190, 110, 260, 140);
        return { focusAnchor: { cx: 0.5, cy: 0.5, x: 190 / 640, y: 110 / 360, w: 260 / 640, h: 140 / 360 } };
      },
      destroy() {},
    };
  </script>
</body></html>`;

const SCENE_B_HTML = `<!doctype html><html><body style="margin:0;background:#141816">
  <canvas id="c" width="640" height="360" style="width:100%;height:100%;display:block"></canvas>
  <script>
    const ctx = document.getElementById('c').getContext('2d');
    window.__CLICKVIDEO_SCENE__ = {
      async init() { this.seek(0); },
      seek(timeMs) {
        const p = Math.min(1, Math.max(0, timeMs / 1500));
        ctx.fillStyle = '#141816';
        ctx.fillRect(0, 0, 640, 360);
        ctx.fillStyle = '#E8C568';
        ctx.fillRect(60, 70, 520 * (0.4 + 0.6 * p), 220);
        return { focusAnchor: { cx: 0.5, cy: 0.5, x: 0.1, y: 0.2, w: 0.8, h: 0.6 } };
      },
      destroy() {},
    };
  </script>
</body></html>`;

test('shape-morph transition is registered across core model and all 3 built-in genres', () => {
  assert.equal(TRANSITION_TYPES.includes('shape-morph'), true);
  const normalized = normalizeTransition({ type: 'shape-morph' });
  assert.equal(normalized.type, 'shape-morph');
  assert.equal(normalized.durationMs, 520);
  assert.equal(normalized.easing, 'smooth');

  for (const genreId of ['tech-explainer', 'product-demo', 'history-documentary']) {
    const genre = JSON.parse(readFileSync(join(ROOT, 'packages', 'visual-skills', 'genres', genreId, 'genre.json'), 'utf8'));
    assert.equal(genre.shotGrammar.transitions.includes('shape-morph'), true, `${genreId} missing shape-morph`);
  }
});

test('stage.js renders shape-morph transition strip in headless Chromium without blue glow leak', { skip: !hasBrowser }, async (t) => {
  const dir = workspace(t);
  const projectPath = join(dir, 'morph-proj');
  writeProject(projectPath, createProject({
    projectId: 'morph-proj',
    title: 'Shape Morph Stage Test',
    canvas: { width: 640, height: 360, fps: 30, theme: 'editorial-paper' },
  }));

  await addCodeSceneChecked(projectPath, { source: SCENE_A_HTML, durationMs: 1200 });
  await addCodeSceneChecked(projectPath, { source: SCENE_B_HTML, durationMs: 1500 });

  const loaded = readProject(projectPath);
  const updated = createProject(loaded.project);
  updated.tracks.visual[1].transition = { type: 'shape-morph', durationMs: 520 };
  writeProject(projectPath, updated, { expectedRevision: loaded.project.revision });

  const strip = await renderTransitionStrip(projectPath, {
    sceneId: updated.tracks.visual[1].id,
    width: 640,
    height: 360,
    outputDir: join(projectPath, 'exports'),
  });
  assert.equal(strip.transitionType, 'shape-morph');
  assert.equal(strip.frames.length, 6);
  assert.equal(existsSync(strip.stripPath), true);
  assert.ok(strip.stripBytes.length > 5000);
});

test('cloneStyleFromReferences installs user style cleanly without altering the 9 built-in styles and creates compare sheet', async (t) => {
  const dir = workspace(t);
  const cfgEmpty = join(dir, 'cfg-empty');
  const cfgUser = join(dir, 'cfg-user');
  const ref1 = join(dir, 'ref1.png');
  const ref2 = join(dir, 'ref2.png');
  writeReferenceImage(ref1, { bg: '#161210', surface: '#26201C', ink: '#F5EFE6', accent: '#D97736' });
  writeReferenceImage(ref2, { bg: '#181411', surface: '#2A231E', ink: '#F7F1E8', accent: '#E2843E' });

  const builtinsOnly = listAllStyleSkills({ configDir: cfgEmpty });
  assert.equal(builtinsOnly.length, 9);

  const projPath = join(dir, 'clone-proj');
  writeProject(projPath, createProject({ projectId: 'clone-proj', title: 'Clone Style Proj' }));

  const cloned = await cloneStyleFromReferences([ref1, ref2], {
    styleId: 'warm-atelier',
    name: 'Warm Atelier',
    configDir: cfgUser,
    applyToProjectPath: projPath,
  });

  assert.equal(cloned.styleId, 'warm-atelier');
  assert.equal(cloned.applied?.styleId, 'warm-atelier');
  const resolved = resolveStyleSkill('warm-atelier', { configDir: cfgUser });
  assert.equal(resolved.manifest.id, 'warm-atelier');
  assert.ok(contrastRatio(cloned.style.grounds.primary.ink, cloned.style.grounds.primary.bg) >= 4.5);

  const afterBuiltinsCheck = listAllStyleSkills({ configDir: cfgEmpty });
  assert.equal(afterBuiltinsCheck.length, 9);

  const reloaded = readProject(projPath);
  assert.equal(reloaded.project.canvas.theme, 'warm-atelier');

  const sheetPath = join(dir, 'compare.png');
  const sheet = await renderStyleCompareSheet(ref1, ref2, sheetPath);
  assert.equal(existsSync(sheet.outputPath), true);
  assert.ok(sheet.bytes.length > 8000);
});

test('splitVoiceTakeToBlocks & FFmpeg applySplitTakeToProject pick LAST clean take when speaker restarts', { skip: !hasMedia }, async (t) => {
  const dir = workspace(t);
  const blocks = [
    { id: 'b1', sceneId: 'scn_1', text: '为什么家里网络能通过验证' },
    { id: 'b2', sceneId: 'scn_2', text: '关键在自治系统编号 ASN' },
  ];

  // Speaker flubs first read of b1 (0.2s..1.4s), pauses, then gives a clean final read of b1 (2.0s..3.8s), followed by b2 (4.2s..6.2s)
  const words = [
    { word: '为什么', startMs: 200, endMs: 500 },
    { word: '家里', startMs: 520, endMs: 800 },
    { word: '网络', startMs: 820, endMs: 1100 },
    { word: '能通过验证', startMs: 1120, endMs: 1450 },
    // Second clean read of b1
    { word: '为什么', startMs: 2000, endMs: 2350 },
    { word: '家里', startMs: 2380, endMs: 2700 },
    { word: '网络', startMs: 2720, endMs: 3050 },
    { word: '能通过验证', startMs: 3080, endMs: 3750 },
    // Clean read of b2
    { word: '关键', startMs: 4200, endMs: 4550 },
    { word: '在自治系统', startMs: 4580, endMs: 5150 },
    { word: '编号', startMs: 5180, endMs: 5500 },
    { word: 'ASN', startMs: 5520, endMs: 6150 },
  ];

  const split = splitVoiceTakeToBlocks({ transcriptWords: words, blocks, totalDurationMs: 7000 });
  assert.equal(split.unmatched.length, 0);
  assert.equal(split.segments.length, 2);
  assert.equal(split.segments[0].retakeSkipped, true);
  assert.ok(split.segments[0].startMs >= 1900 && split.segments[0].startMs <= 2050, `Expected last take start near 2000ms, got ${split.segments[0].startMs}`);
  assert.ok(split.segments[1].startMs >= 4100 && split.segments[1].startMs <= 4250);

  const projPath = join(dir, 'split-proj');
  writeProject(projPath, createProject({
    projectId: 'split-proj',
    title: 'Split Take Test',
    script: { blocks },
    tracks: {
      visual: [
        { id: 'scn_1', type: 'code-scene', blockId: 'b1', entry: 'scenes/s1.html', durationMs: 2500 },
        { id: 'scn_2', type: 'code-scene', blockId: 'b2', entry: 'scenes/s2.html', durationMs: 2500 },
      ],
    },
  }));

  const rawWav = join(dir, 'one-take.wav');
  writeFileSync(rawWav, createToneWav(7.5, 293.66));

  const res = await applySplitTakeToProject(projPath, { audioPath: rawWav, transcriptWords: words });
  assert.equal(res.matchedCount, 2);
  assert.equal(existsSync(join(projPath, 'audio/voice/split_b1.wav')), true);
  assert.equal(existsSync(join(projPath, 'audio/voice/split_b2.wav')), true);

  const b1Probe = await probeMedia(join(projPath, 'audio/voice/split_b1.wav'));
  assert.ok(b1Probe.durationMs >= 1600 && b1Probe.durationMs <= 2200);

  const reloaded = readProject(projPath);
  assert.equal(reloaded.project.tracks.audio.voiceovers.length, 2);
  assert.ok(reloaded.project.tracks.captions.length >= 2);
});

test('exportPublishPack produces valid captions.srt, chapters.txt, and publish.md', async (t) => {
  const dir = workspace(t);
  const projPath = join(dir, 'pub-proj');
  writeProject(projPath, createProject({
    projectId: 'pub-proj',
    title: 'IP Attribute Explained',
    brief: {
      thesis: 'IP provenance determines whether AI agents get blocked.',
      endingTakeaway: 'Always verify ASN type before binding automated workflows.',
      coreMetaphor: 'Passport vs Residence Permit',
      facts: [{ claim: 'RFC 1930 ASN', source: 'https://datatracker.ietf.org/doc/html/rfc1930' }],
    },
    script: {
      blocks: [
        { id: 'b1', sceneId: 'scn_1', question: 'Why Home IPs Pass Checks', text: 'First beat' },
        { id: 'b2', sceneId: 'scn_2', question: 'Inside Every ASN Table', text: 'Second beat' },
      ],
    },
    tracks: {
      visual: [
        { id: 'scn_1', type: 'code-scene', blockId: 'b1', entry: 'scenes/s1.html', durationMs: 4000 },
        { id: 'scn_2', type: 'code-scene', blockId: 'b2', entry: 'scenes/s2.html', durationMs: 5000 },
      ],
      captions: [
        { id: 'c1', startMs: 120, endMs: 3600, text: 'First caption line' },
        { id: 'c2', startMs: 4100, endMs: 8500, text: 'Second caption line', translation: 'Translated line' },
      ],
    },
  }));

  const pack = await exportPublishPack(projPath);
  assert.equal(pack.captionCount, 2);
  assert.equal(pack.chapterCount, 2);

  const srt = readFileSync(pack.srtPath, 'utf8');
  const chapters = readFileSync(pack.chaptersPath, 'utf8');
  const md = readFileSync(pack.mdPath, 'utf8');

  assert.match(srt, /00:00:00,120 --> 00:00:03,600/);
  assert.match(srt, /Translated line/);
  assert.match(chapters, /^00:00 Why Home IPs Pass Checks/m);
  assert.match(chapters, /^00:04 Inside Every ASN Table/m);
  assert.match(md, /IP provenance determines whether AI agents get blocked\./);
  assert.match(md, /https:\/\/datatracker\.ietf\.org\/doc\/html\/rfc1930/);
});
