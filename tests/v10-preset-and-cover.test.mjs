import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { handleMessage } from '../mcp/server.mjs';
import { listVisualSkills, addPresetSceneChecked } from '../packages/engine/scenes.mjs';
import { readProject } from '../packages/engine/workspace.mjs';
import { initProduction } from '../packages/engine/production.mjs';
import { applyStylePresetToProject } from '../packages/engine/style-resolver.mjs';
import { auditSceneMotion, openStage } from '../packages/engine/render/stage-composer.mjs';
import { detectMediaBinaries, probeMedia } from '../packages/engine/render/media.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

const requireEngine = createRequire(new URL('../packages/engine/package.json', import.meta.url));
const { loadImage, createCanvas } = requireEngine('@napi-rs/canvas');

function createChordWavBuffer(durationSec = 10, sampleRate = 48000) {
  const numSamples = Math.round(durationSec * sampleRate);
  const pcm = Buffer.alloc(numSamples * 2);
  const amp = 0.48; // warm stereo-ready synth chord (~ -13 to -15 LUFS after 0.85 gain)
  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const env = Math.min(1, t / 0.05, (durationSec - t) / 0.05);
    const val = (Math.sin(2 * Math.PI * 220 * t) * 0.5 + Math.sin(2 * Math.PI * 277.18 * t) * 0.3 + Math.sin(2 * Math.PI * 329.63 * t) * 0.2) * amp * env;
    pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(val * 32767))), i * 2);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVE', 8);
  hdr.write('fmt ', 12); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(sampleRate, 24); hdr.writeUInt32LE(sampleRate * 2, 28); hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([hdr, pcm]);
}

function comparePngPixels(bufA, bufB) {
  return Promise.all([loadImage(bufA), loadImage(bufB)]).then(([a, b]) => {
    const ca = createCanvas(a.width, a.height);
    const cb = createCanvas(b.width, b.height);
    ca.getContext('2d').drawImage(a, 0, 0);
    cb.getContext('2d').drawImage(b, 0, 0);
    const pa = ca.getContext('2d').getImageData(0, 0, a.width, a.height).data;
    const pb = cb.getContext('2d').getImageData(0, 0, b.width, b.height).data;
    let sum = 0; let max = 0;
    for (let i = 0; i < pa.length; i += 4) {
      const d = Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2]));
      if (d > max) max = d;
      sum += d;
    }
    return { mae: sum / (a.width * a.height * 3 * 255), maxCh: max };
  });
}

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
const { ffmpeg, ffprobe } = detectMediaBinaries();
const hasMedia = ffmpeg.available && ffprobe.available;

const NEW_PRESETS = [
  'web-interactive-tour',
  'web-split-mechanism',
  'web-evidence-cards',
  'chaos-to-order-hook',
  'code-diff-spotlight',
];

function workspace(t, prefix = 'cv-v10-m2-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startInteractiveMockSite(t) {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><body style="margin:0;padding:42px;background:#161e2e;color:#f8fafc;font-family:system-ui">
      <header id="repo-head" style="padding:24px;background:#1e293b;border:2px solid #38bdf8;border-radius:12px;display:flex;justify-content:space-between;align-items:center">
        <div><h1 style="margin:0;font-size:32px">acme/clickvideo</h1><p style="margin:6px 0 0;color:#cbd5e1">V10 Interactive Showcase Engine</p></div>
        <button id="toggle-branch" onclick="const m=document.getElementById('branch-drop');m.style.display=m.style.display==='none'?'block':'none';" style="padding:12px 22px;border-radius:10px;border:2px solid #22c55e;background:#0f172a;color:#4ade80;font-weight:700;cursor:pointer">main ▾</button>
      </header>
      <div id="branch-drop" style="display:none;margin-top:16px;padding:18px;border-radius:10px;background:#0f172a;border:2px solid #22c55e">feature/v10-presets ✓</div>
      <section id="pr-panel" style="margin-top:20px;padding:24px;background:#192b24;border:2px solid #22c55e;border-radius:12px">
        <h2 style="margin:0">Pull Request #88 · Ready to Merge</h2>
      </section>
    </body></html>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('all 5 V10 interactive & code presets implement Contract v2, pass motion audit, and derive auto SFX triggers', { skip: !hasBrowser }, async (t) => {
  const skills = listVisualSkills();
  for (const id of NEW_PRESETS) {
    const meta = skills.find((s) => s.id === id);
    assert.ok(meta, `Missing visual skill ${id}`);
    assert.equal(meta.contractVersion, 2);
    assert.equal(meta.themes.length, 9);
    assert.ok(meta.propsSchema.properties.variant?.enum?.length >= 2);
    assert.equal(meta.propsSchema.properties.schematic?.type, 'boolean');
  }

  const root = workspace(t);
  const configDir = workspace(t, 'cv-cfg-');
  const projectPath = join(root, 'presets-qa');
  initProduction(projectPath, { title: 'Presets QA', genreId: 'tech-explainer', mode: 'streamlined' });
  applyStylePresetToProject(readProject(projectPath).project, { styleId: 'obsidian-glass' });
  const url = await startInteractiveMockSite(t);

  const call = async (name, args) => {
    const res = await handleMessage({ id: Math.random(), method: 'tools/call', params: { name, arguments: { configDir, projectPath, ...args } } });
    assert.ok(!res.error && !res.result?.isError, `${name} failed: ${JSON.stringify(res)}`);
    return JSON.parse(res.result.content.find((c) => c.type === 'text').text);
  };

  await call('web_capture', {
    action: 'pack',
    id: 'gh_main',
    url,
    privacyMode: 'public-site',
    colorScheme: 'dark',
    targets: [
      { name: 'repo_head', selector: '#repo-head', label: '仓库头栏', crop: true },
      { name: 'pr_panel', selector: '#pr-panel', label: '合并请求', crop: true },
    ],
    interactions: [
      { id: 'open_branch', kind: 'click', selector: '#toggle-branch', region: 'toggle_btn', label: '点击分支开关', waitMs: 220 },
    ],
  });

  const defs = [
    { skillId: 'chaos-to-order-hook', durationMs: 2400, props: { variant: 'split-morph', badge: '01 · 痛点冲突' } },
    { skillId: 'web-interactive-tour', durationMs: 2600, captureRefs: ['gh_main'], props: { variant: 'spotlight-tour', captureId: 'gh_main', interactions: [{ interactionId: 'open_branch', atMs: 400, durationMs: 1600 }] } },
    { skillId: 'web-split-mechanism', durationMs: 2600, captureRefs: ['gh_main'], props: { variant: 'web-left', mechanism: 'branch-merge', captureId: 'gh_main', interactions: [{ interactionId: 'open_branch', atMs: 300, durationMs: 1600 }] } },
    { skillId: 'web-evidence-cards', durationMs: 2400, captureRefs: ['gh_main'], props: { variant: 'fan-pillars', cards: [{ captureId: 'gh_main', cropKey: 'repo_head', title: '仓库首页', badge: '01' }, { captureId: 'gh_main', cropKey: 'pr_panel', title: '合并请求', badge: '02' }] } },
    { skillId: 'code-diff-spotlight', durationMs: 2400, props: { variant: 'diff-focus', badge: '代码改动解析' } },
  ];

  const added = [];
  for (const def of defs) {
    added.push(await addPresetSceneChecked(projectPath, def));
  }
  const proj = readProject(projectPath).project;
  assert.equal(proj.tracks.visual.length, 5);
  // Preset 2 & 3 automatically derived click SFX triggers from capture interaction steps
  assert.ok(proj.tracks.visual[1].sfxTriggers?.some((s) => s.kind === 'click'), 'web-interactive-tour should auto-derive click SFX trigger');
  assert.ok(proj.tracks.visual[2].sfxTriggers?.some((s) => s.kind === 'click'), 'web-split-mechanism should auto-derive click SFX trigger');

  // Verify focusAnchor & reverse-seek determinism + motion audit across all 5 presets
  const stage = await openStage(projectPath, { width: 960, height: 540, configDir });
  try {
    const seeks = [400, 3200, 5800, 8400, 10800];
    const snaps = [];
    for (const ms of seeks) {
      const r = await stage.seek(ms);
      assert.ok(r.focusAnchor && Number.isFinite(r.focusAnchor.cx), `Expected focusAnchor at ${ms}ms`);
      snaps.push(await stage.screenshot());
    }
    assert.equal(stage.blockedRequests.length, 0);
    await stage.seek(seeks[2]);
    const rep = await stage.screenshot();
    const diff = await comparePngPixels(rep, snaps[2]);
    assert.ok(diff.maxCh <= 8 && diff.mae <= 0.002, `split mechanism preset must be reverse-seek deterministic, got ${JSON.stringify(diff)}`);
  } finally {
    await stage.close();
  }

  const auditDir = join(root, 'audit');
  for (const sc of proj.tracks.visual) {
    const audit = await auditSceneMotion(projectPath, { sceneId: sc.id, outputDir: auditDir, configDir });
    assert.equal(audit.ok, true, `${sc.skillId} failed audit: ${JSON.stringify(audit.issues)}`);
    assert.ok(audit.metrics.firstFrameContentRatio >= 0.015, `${sc.skillId} M-MOT-01 ratio low: ${audit.metrics.firstFrameContentRatio}`);
    assert.ok(audit.metrics.midStaticFraction <= 0.35, `${sc.skillId} M-MOT-02 static: ${audit.metrics.midStaticFraction}`);
    assert.equal(audit.metrics.overflowCount, 0, `${sc.skillId} overflow`);
    assert.equal(audit.metrics.captionCollisionCount, 0, `${sc.skillId} caption collision`);
  }
});

test('streamlined release produces both master MP4 and linked 16:9 cover PNG from V9 captures', { skip: !hasBrowser || !hasMedia }, async (t) => {
  const dir = workspace(t, 'cv-v10-rel-');
  const configDir = workspace(t, 'cv-cfg-');
  const projectPath = join(dir, 'showcase');
  const outMp4 = join(projectPath, 'exports', 'v10-showcase.mp4');
  const outCover = join(projectPath, 'exports', 'v10-cover.png');
  const url = await startInteractiveMockSite(t);

  const call = async (name, args) => {
    const res = await handleMessage({ id: Math.random(), method: 'tools/call', params: { name, arguments: { configDir, ...args } } });
    assert.ok(!res.error && !res.result?.isError, `${name} failed: ${JSON.stringify(res)}`);
    return JSON.parse(res.result.content.find((c) => c.type === 'text').text);
  };

  const bgmFile = join(dir, 'bgm.wav');
  writeFileSync(bgmFile, createChordWavBuffer(10));

  await call('project_configure', {
    projectPath,
    create: true,
    title: 'V10 网页真交互演示',
    genreId: 'tech-explainer',
    mode: 'streamlined',
    aspectRatio: '16:9',
    styleId: 'obsidian-glass',
    syncScore: false,
    bgmPath: bgmFile,
    volume: 0.85,
  });

  await call('web_capture', {
    projectPath,
    action: 'pack',
    id: 'gh_main',
    url,
    privacyMode: 'public-site',
    colorScheme: 'dark',
    targets: [
      { name: 'repo_head', selector: '#repo-head', label: '仓库头栏', crop: true },
      { name: 'pr_panel', selector: '#pr-panel', label: '合并请求', crop: true },
    ],
    interactions: [
      { id: 'open_branch', kind: 'click', selector: '#toggle-branch', region: 'toggle_btn', waitMs: 220 },
    ],
  });

  const planRes = await call('production_gate', {
    projectPath,
    checkpoint: 'plan',
    confirmed: true,
    brief: {
      topic: 'V10 网页真交互演示',
      genreId: 'tech-explainer',
      audience: 'general-public',
      visualMode: 'mixed',
      durationTargetSec: 9,
      keyQuestion: '如何把真鼠标点击和原理图融合？',
      outcome: '学会网页真实点击操作与分屏联动',
      captureGoals: ['演示点击切换分支'],
      mustInclude: ['真交互', '分支与合并'],
      purposes: ['browser', 'diagram'],
    },
    facts: [
      { id: 'f.cap0', claim: '真交互与分支与合并清晰可追溯', covers: ['真交互', '分支与合并'], confidence: 'medium', sources: [{ title: 'GitHub Docs', publisher: 'GitHub', url: 'https://docs.github.com' }] },
    ],
    blocks: [
      { id: 'b0', text: '[cue:start] 先看传统混乱命名与快照重构。', factRefs: ['f.cap0'] },
      { id: 'b1', text: '[cue:tap] 鼠标点击切换平行分支，[cue:open] 展开真实菜单。', factRefs: ['f.cap0'] },
      { id: 'b2', text: '[cue:end] 用实景卡片完成复盘总结。', factRefs: ['f.cap0'] },
    ],
    storyboard: {
      shots: [
        { id: 's0', blockId: 'b0', shotSize: 'establishing', durationMs: 3000, camera: [{ op: 'pan', at: 0, cue: 'start' }, { op: 'pushIn', at: 1500 }] },
        { id: 's1', blockId: 'b1', shotSize: 'medium', durationMs: 3000, presentation: 'code-scene', captureRefs: ['gh_main'], captureGoal: '演示点击切换分支', camera: [{ op: 'pan', at: 0, cue: 'tap' }, { op: 'pushIn', at: 1500, cue: 'open' }] },
        { id: 's2', blockId: 'b2', shotSize: 'close', durationMs: 3000, presentation: 'code-scene', captureRefs: ['gh_main'], camera: [{ op: 'follow', at: 0, cue: 'end' }, { op: 'pullOut', at: 1500 }] },
      ],
    },
  });
  assert.equal(planRes.ok, true, JSON.stringify(planRes));

  // Batch upsert purely via preset `skillId`s!
  const upsertRes = await call('scene_upsert', {
    projectPath,
    scenes: [
      { skillId: 'chaos-to-order-hook', durationMs: 3000, props: { shotId: 's0', variant: 'split-morph' } },
      { skillId: 'web-interactive-tour', durationMs: 3000, captureRefs: ['gh_main'], props: { shotId: 's1', variant: 'spotlight-tour', captureId: 'gh_main', interactions: [{ interactionId: 'open_branch', atMs: 500, durationMs: 1800 }] } },
      { skillId: 'web-evidence-cards', durationMs: 3000, captureRefs: ['gh_main'], props: { shotId: 's2', variant: 'fan-pillars', cards: [{ captureId: 'gh_main', cropKey: 'repo_head', title: '仓库首页', badge: '01' }, { captureId: 'gh_main', cropKey: 'pr_panel', title: '合并请求', badge: '02' }] } },
    ],
  });
  assert.equal(upsertRes.count, 3);

  const prev = await call('production_gate', { projectPath, checkpoint: 'preview', confirmed: true });
  assert.equal(prev.ok, true);

  const rel = await call('production_gate', {
    projectPath,
    checkpoint: 'release',
    render: true,
    preset: 'draft',
    fps: 24,
    width: 640,
    height: 360,
    outputPath: outMp4,
    withCover: true,
    coverOptions: {
      template: 'github-radar-card',
      title: 'V10 网页真交互实景演练',
      subtitle: '真实点击 + 原理分屏 + 联动封面',
      badge: 'CLICKVIDEO V10',
      outputPath: outCover,
    },
    reviewer: 'director-review',
    scores: [9, 9, 9, 9, 9, 9, 9, 9, 9, 9],
    confirmed: true,
  });

  assert.equal(rel.ok, true, JSON.stringify(rel.issues));
  assert.equal(rel.stage, 'released');
  assert.equal(rel.status.gates.G8.status, 'released');
  assert.equal(rel.cover?.outputPath, outCover);
  assert.equal(rel.qa.passed, true);
  assert.ok(existsSync(outMp4), 'Released MP4 missing');
  assert.ok(existsSync(outCover), 'Linked 16:9 cover PNG missing');

  const probed = await probeMedia(outMp4);
  assert.equal(probed.streams.find((s) => s.codec_type === 'video')?.width, 640);
  const coverImg = await loadImage(outCover);
  assert.equal(coverImg.width, 1920);
  assert.equal(coverImg.height, 1080);
});
