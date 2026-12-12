import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createProject, SCENE_THEMES } from '../packages/core/model.js';
import { CAPTION_FONT_PRESETS, CAPTION_SYNC_MODES, CAPTION_TEMPLATES, normalizeDirector } from '../packages/core/director.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { ensureWorkspace, writeProject } from '../packages/engine/workspace.mjs';
import { addCodeScene } from '../packages/engine/scenes.mjs';
import { applyStylePresetToProject } from '../packages/engine/style-resolver.mjs';
import { buildCustomFontsCss, isValidFontFile, listCustomFonts, resolveCustomFontFile } from '../packages/engine/fonts-library.mjs';
import { drawSkiaCaptions } from '../packages/engine/render/overlay-skia.mjs';
import { openStage } from '../packages/engine/render/stage-composer.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { handleToolCall } from '../mcp/server.mjs';

const { createCanvas } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}

function tempDir(t, prefix = 'cv-sub-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeValidOtfBytes() {
  // Minimal 32-byte OpenType CFF header ('OTTO') for font-library discovery/serving tests
  const buf = Buffer.alloc(32);
  buf.write('OTTO', 0, 'ascii');
  return buf;
}

const sampleCaptionWords = [
  { word: '精密', startMs: 200, endMs: 450, emphasis: false },
  { word: '设计', startMs: 450, endMs: 700, emphasis: true },
  { word: '决定', startMs: 700, endMs: 950, emphasis: false },
  { word: '最终', startMs: 950, endMs: 1200, emphasis: false },
  { word: '质感。', startMs: 1200, endMs: 1600, emphasis: false },
];

test('custom user & project font hot-discovery validates magic bytes, builds @font-face CSS, and blocks traversal', (t) => {
  const configDir = tempDir(t, 'cv-fnt-cfg-');
  const projectDir = tempDir(t, 'cv-fnt-proj-');
  mkdirSync(join(configDir, 'fonts'), { recursive: true });
  mkdirSync(join(projectDir, 'assets/fonts'), { recursive: true });

  // Invalid non-font file is ignored
  const badFont = join(configDir, 'fonts/fake.ttf');
  writeFileSync(badFont, 'not-a-real-font-file');
  assert.equal(isValidFontFile(badFont), false);

  // Valid OTF in user & project folders are discovered with inferred family/weight
  writeFileSync(join(configDir, 'fonts/LXGWWenKai-Regular.otf'), makeFakeValidOtfBytes());
  writeFileSync(join(projectDir, 'assets/fonts/BrandHeadline-Bold.otf'), makeFakeValidOtfBytes());

  const list = listCustomFonts({ projectDir, configDir });
  assert.equal(list.length, 2);
  const userFont = list.find((f) => f.source === 'user');
  const projFont = list.find((f) => f.source === 'project');
  assert.equal(userFont.family, 'LXGWWenKai');
  assert.equal(userFont.weight, 400);
  assert.equal(projFont.family, 'BrandHeadline');
  assert.equal(projFont.weight, 700);

  const css = buildCustomFontsCss(list, 'http://127.0.0.1:9999/cap/');
  assert.match(css, /font-family:\s*'LXGWWenKai'/);
  assert.match(css, /font-family:\s*'BrandHeadline'/);
  assert.match(css, /custom-fonts\/project\/BrandHeadline-Bold\.otf/);

  assert.throws(() => resolveCustomFontFile('project', '../secret.otf', { projectDir, configDir }), /Invalid/);
  assert.ok(resolveCustomFontFile('project', 'BrandHeadline-Bold.otf', { projectDir, configDir }).filePath.endsWith('BrandHeadline-Bold.otf'));
});

test('default captionStyle uses cinema-subtitle + phrase-calm + auto colorScheme across director, all 9 styles, and MCP set_caption_style', async (t) => {
  const norm = normalizeDirector({});
  assert.equal(norm.captionStyle.template, 'cinema-subtitle');
  assert.equal(norm.captionStyle.syncMode, 'phrase-calm');
  assert.equal(norm.captionStyle.colorScheme, 'auto');
  assert.equal(norm.captionStyle.fontPreset, 'editorial-zhongsong');
  assert.ok(CAPTION_TEMPLATES.includes('cinema-subtitle'));
  assert.ok(CAPTION_TEMPLATES.includes('broadcast-bold'));
  assert.ok(CAPTION_SYNC_MODES.includes('smooth-sweep'));
  assert.ok(Object.keys(CAPTION_FONT_PRESETS).length >= 6);

  // None of the 9 built-in Style Skills defaults to robotic kinetic-pop!
  for (const styleId of SCENE_THEMES) {
    const base = createProject({ projectId: `st_${styleId}` });
    const { project } = applyStylePresetToProject(base, { styleId });
    assert.notEqual(project.director.captionStyle.template, 'kinetic-pop', `${styleId} must not default to kinetic-pop`);
    assert.equal(project.director.captionStyle.syncMode, 'phrase-calm', `${styleId} must default to phrase-calm`);
    assert.ok(project.director.captionStyle.fontPreset, `${styleId} must provide a curated fontPreset`);
  }

  // MCP set_caption_style updates template, fontPreset, syncMode, colorScheme, lineBudget cleanly
  const dir = tempDir(t, 'cv-mcp-cap-');
  ensureWorkspace(dir);
  writeProject(dir, createProject({ projectId: 'mcp-cap' }));
  const res = JSON.parse((await handleToolCall('set_caption_style', {
    projectPath: dir,
    template: 'editorial-kai',
    fontPreset: 'editorial-kai',
    syncMode: 'smooth-sweep',
    colorScheme: 'light',
    lineBudget: 12,
    accentColor: '#C84B31',
  })).content[0].text);
  assert.equal(res.ok, true);
  assert.equal(res.captionStyle.template, 'editorial-kai');
  assert.equal(res.captionStyle.fontPreset, 'editorial-kai');
  assert.equal(res.captionStyle.syncMode, 'smooth-sweep');
  assert.equal(res.captionStyle.colorScheme, 'light');
  assert.equal(res.captionStyle.lineBudget, 12);
  assert.equal(res.captionStyle.accentColor, '#C84B31');
});

test('Skia drawSkiaCaptions renders rock-steady phrase-calm (zero 2-char jumping), light/dark adaptation, and continuous smooth-sweep', () => {
  const renderFrame = (captionStyle, timeMs, lightSkin = false) => {
    const project = createProject({
      projectId: 'skia-cap',
      canvas: { width: 960, height: 540, fps: 30 },
      director: {
        captionStyle,
        ...(lightSkin ? { styleSkin: { styleId: 'editorial-paper', light: true, backdropStops: ['#F4F0E6', '#EAE4D5'] } } : {}),
      },
      tracks: {
        visual: [{ id: 's1', type: 'code-scene', entry: 'scenes/a.html', durationMs: 2200 }],
        captions: [{ id: 'c1', startMs: 100, endMs: 1900, text: '精密设计决定最终质感。', words: sampleCaptionWords }],
      },
    });
    const timeline = buildTimeline(project);
    const canvas = createCanvas(960, 540);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = lightSkin ? '#F4F0E6' : '#0C111C';
    ctx.fillRect(0, 0, 960, 540);
    drawSkiaCaptions(ctx, project, timeline, timeMs, { sceneIndex: 0 }, 960, 540);
    return canvas.toBuffer('image/png');
  };

  // 1. Default cinema-subtitle + phrase-calm: mid-sentence frames across DIFFERENT 2-char words must be 100% byte-identical!
  const calmT1 = renderFrame({ template: 'cinema-subtitle', syncMode: 'phrase-calm' }, 520, false);
  const calmT2 = renderFrame({ template: 'cinema-subtitle', syncMode: 'phrase-calm' }, 1050, false);
  assert.ok(calmT1.equals(calmT2), 'phrase-calm must remain 100% rock-steady across 2-char word boundaries (zero stutter)');

  // 2. Light ground auto-adaptation produces visibly distinct dark-ink-on-paper rendering
  const lightFrame = renderFrame({ template: 'cinema-subtitle', syncMode: 'phrase-calm', colorScheme: 'auto' }, 800, true);
  assert.ok(!calmT1.equals(lightFrame), 'Auto colorScheme must adapt between dark and light scenes');

  // 3. Opt-in smooth-sweep glides continuously across the sentence
  const sweepEarly = renderFrame({ template: 'broadcast-bold', syncMode: 'smooth-sweep' }, 480, false);
  const sweepLate = renderFrame({ template: 'broadcast-bold', syncMode: 'smooth-sweep' }, 1180, false);
  assert.ok(!sweepEarly.equals(sweepLate), 'smooth-sweep must advance continuously across the line');
});

test('Chromium DOM stage renders cinema-subtitle rock-steady in phrase-calm and adapts cleanly to light/dark scenes', { skip: !hasBrowser }, async (t) => {
  const runCase = async ({ bg, captionStyle, styleSkin = null }) => {
    const dir = tempDir(t, 'cv-dom-sub-');
    ensureWorkspace(dir);
    const proj = createProject({
      projectId: 'dom-cap',
      canvas: { width: 640, height: 360, fps: 30 },
      director: {
        captionStyle,
        ...(styleSkin ? { styleSkin } : {}),
      },
      tracks: {
        captions: [{ id: 'c1', startMs: 100, endMs: 1900, text: '精密设计决定最终质感。', words: sampleCaptionWords }],
      },
    });
    writeProject(dir, proj);
    addCodeScene(dir, {
      durationMs: 2200,
      source: `<!doctype html><html><body style="margin:0;width:100vw;height:100vh;background:${bg};"><script>window.__CLICKVIDEO_SCENE__={init(){},seek(){},destroy(){}};</script></body></html>`,
    });
    const stage = await openStage(dir, { width: 640, height: 360 });
    try {
      await stage.seek(520); const f1 = await stage.screenshot();
      await stage.seek(1080); const f2 = await stage.screenshot();
      assert.equal(stage.blockedRequests.length, 0);
      return { f1, f2 };
    } finally {
      await stage.close();
    }
  };

  // phrase-calm across two different 2-char Chinese words: ZERO pixel flicker or jump!
  const darkCalm = await runCase({ bg: '#0C111C', captionStyle: { template: 'cinema-subtitle', syncMode: 'phrase-calm' } });
  assert.ok(darkCalm.f1.equals(darkCalm.f2), 'DOM cinema-subtitle phrase-calm must be byte-identical across 2-char word boundaries');

  // light ground auto-adaptation differs cleanly from dark ground
  const lightCalm = await runCase({
    bg: '#F4F0E6',
    captionStyle: { template: 'cinema-subtitle', syncMode: 'phrase-calm', colorScheme: 'auto' },
    styleSkin: { styleId: 'editorial-paper', light: true, backdropStops: ['#F4F0E6', '#EAE4D5'] },
  });
  assert.ok(lightCalm.f1.equals(lightCalm.f2));
  assert.ok(!darkCalm.f1.equals(lightCalm.f1));

  // opt-in smooth-sweep advances visibly across the line
  const sweep = await runCase({ bg: '#0C111C', captionStyle: { template: 'broadcast-bold', syncMode: 'smooth-sweep' } });
  assert.ok(!sweep.f1.equals(sweep.f2), 'DOM smooth-sweep must advance continuously across the line');
});
