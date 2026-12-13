import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createProject } from '../packages/core/model.js';
import { writeProject, readProject, resolveProjectAsset } from '../packages/engine/workspace.mjs';
import { AutoRecorder } from '../packages/engine/auto-recorder/index.mjs';
import { initProduction, gateStatus, approveGate, submitGateArtifact } from '../packages/engine/production.mjs';
import { setScriptBlocks } from '../packages/engine/editing.mjs';
import { addCodeSceneChecked } from '../packages/engine/scenes.mjs';
import { inventory } from '../packages/engine/project-assets.mjs';
import { captureInventory } from '../packages/engine/visual-plan.mjs';
import { renderVideo } from '../packages/engine/render/stage-composer.mjs';
import { detectMediaBinaries, probeMedia } from '../packages/engine/render/media.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { planRequest } from '../packages/engine/production-planner.mjs';

const requireEngine = createRequire(new URL('../packages/engine/package.json', import.meta.url));
const { loadImage } = requireEngine('@napi-rs/canvas');

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
const { ffmpeg, ffprobe } = detectMediaBinaries();
const hasMedia = ffmpeg.available && ffprobe.available;

function workspace(t, prefix = 'cv-v9-web-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('production-planner defaults web introduction requests to mixed tech-explainer with browser + diagram', () => {
  const plan = planRequest({ request: '用真实的 GitHub 网页介绍 GitHub 是什么、怎么协作' });
  assert.equal(plan.proposal.genreId, 'tech-explainer');
  assert.equal(plan.proposal.visualMode, 'mixed');
  assert.ok(plan.proposal.purposes.includes('browser'));
  assert.ok(plan.proposal.purposes.includes('diagram'));
});

test('captureWebPack captures 16:9 decluttered public-site pages, DOM regions, redacted crops, and smooth scroll clips', { skip: !hasBrowser }, async (t) => {
  const dir = workspace(t);
  writeProject(dir, createProject({ projectId: 'webpack' }));

  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html>
      <html>
        <head>
          <meta charset="utf-8">
          <title>acme/demo-repo · GitHub Mock</title>
          <style>
            * { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, sans-serif; }
            body { background: #0d1117; color: #e6edf3; min-height: 2200px; padding: 28px 48px; }
            #onetrust-banner-sdk { position: fixed; inset: 0 0 auto 0; height: 96px; background: #f43f5e; color: #fff; padding: 24px; z-index: 99; }
            header { display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; background: #161b22; border: 1px solid #30363d; border-radius: 12px; }
            .badge { display: inline-block; padding: 6px 12px; border-radius: 999px; background: #238636; color: #fff; font-size: 14px; }
            nav.tabs { display: flex; gap: 18px; margin: 22px 0; padding: 14px 20px; background: #161b22; border: 1px solid #30363d; border-radius: 10px; }
            main { display: grid; grid-template-columns: 2fr 1fr; gap: 24px; }
            .card { padding: 24px; background: #161b22; border: 1px solid #30363d; border-radius: 12px; }
            .leak { margin-top: 12px; color: #8b949e; font-size: 14px; }
          </style>
        </head>
        <body>
          <div id="onetrust-banner-sdk">Cookie Consent Banner Should Be Hidden</div>
          <header id="repo-header">
            <div><h1>acme / demo-repo</h1><span>Release v2.4.18 · +123 -45</span></div>
            <span class="badge" id="pr-status">Open · 3 Checks Passed</span>
          </header>
          <nav class="tabs" id="repo-tabs">
            <span>Code</span><span>Issues</span><span id="pr-tab">Pull requests</span><span>Actions</span>
          </nav>
          <main>
            <section class="card" id="diff-panel">
              <h2>File changes</h2>
              <p>src/auth/guard.ts (+123 / -45)</p>
              <p class="leak">Maintainer: owner@example.test</p>
            </section>
            <aside class="card" id="sidebar">
              <h3>About</h3>
              <p>Deterministic runtime demo</p>
            </aside>
          </main>
        </body>
      </html>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const recorder = new AutoRecorder({ configDir: join(dir, 'private') });
  try {
    const result = await recorder.captureWebPack(dir, {
      privacyMode: 'public-site',
      colorScheme: 'dark',
      declutter: true,
      pages: [
        {
          id: 'gh_repo',
          url: `http://127.0.0.1:${server.address().port}/`,
          label: 'GitHub Repository',
          targets: [
            { name: 'header', selector: '#repo-header', label: '仓库概览', crop: true },
            { name: 'tabs', selector: '#repo-tabs', label: '导航栏' },
            { name: 'diff', selector: '#diff-panel', label: '代码变更', crop: true },
            { name: 'missing_ok', selector: '#does-not-exist', label: 'Missing' },
          ],
          clip: hasMedia ? { durationMs: 2000, scrollY: 420 } : false,
        },
      ],
    });

    assert.equal(result.captures.length, 1);
    const cap = result.captures[0];
    assert.equal(cap.id, 'gh_repo');
    assert.equal(cap.viewport.width, 1440);
    assert.equal(cap.viewport.height, 810);
    assert.equal(cap.width, 2880);
    assert.equal(cap.height, 1620);
    assert.equal(cap.privacyMode, 'public-site');
    assert.equal(cap.privacy.pixelScanned, false);
    assert.ok(result.warnings.some((w) => w.includes('missing_ok')));
    assert.ok(cap.regions.header && cap.regions.tabs && cap.regions.diff);
    assert.ok(cap.crops.header && cap.crops.diff);
    assert.ok(!JSON.stringify(readProject(dir).project).includes('owner@example.test'));

    const fullImg = await loadImage(readFileSync(resolveProjectAsset(dir, cap.src)));
    assert.equal(fullImg.width, 2880);
    assert.equal(fullImg.height, 1620);
    const cropImg = await loadImage(readFileSync(resolveProjectAsset(dir, cap.crops.diff.src)));
    assert.ok(cropImg.width > 100 && cropImg.height > 60);

    if (hasMedia) {
      assert.ok(cap.clipSrc);
      const probed = await probeMedia(resolveProjectAsset(dir, cap.clipSrc));
      assert.ok(probed.durationMs >= 1000);
    }

    const inv = inventory(dir);
    assert.ok(inv.items.some((item) => item.src === cap.src));
    assert.ok(inv.items.some((item) => item.src === cap.crops.header.src));
    assert.ok(captureInventory(readProject(dir).project).some((c) => c.sceneId === 'gh_repo' && c.source === 'capture-pack'));
  } finally {
    await recorder.closeAll();
  }
});

test('capture-enhanced code-scene using cv/web-stage passes preflight, G0-G6 validation, invalidates on asset change, and renders MP4', { skip: !hasBrowser || !hasMedia }, async (t) => {
  const dir = workspace(t, 'cv-v9-stage-');
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><body style="margin:0;padding:40px;background:#0d1117;color:#f0f6fc;font-family:system-ui">
      <div id="hero" style="padding:24px;background:#161b22;border:1px solid #30363d;border-radius:12px;">
        <h1 id="title">facebook/react</h1>
        <p id="stats">230k Stars · 47k Forks</p>
      </div>
      <div id="pr" style="margin-top:24px;padding:24px;background:#161b22;border:1px solid #238636;border-radius:12px;">
        <h2>Pull Request #31415</h2>
        <p>Fix concurrent scheduler transition ordering</p>
      </div>
    </body></html>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  initProduction(dir, { mode: 'draft', genreId: 'tech-explainer' });
  const recorder = new AutoRecorder({ configDir: join(dir, 'private') });
  let cap;
  try {
    const capRes = await recorder.captureWebPack(dir, {
      privacyMode: 'public-site',
      colorScheme: 'dark',
      pages: [{
        id: 'gh_react',
        url: `http://127.0.0.1:${server.address().port}/`,
        targets: [
          { name: 'hero', selector: '#hero', label: '仓库主页', crop: true },
          { name: 'pr', selector: '#pr', label: '合并请求', crop: true },
        ],
      }],
    });
    cap = capRes.captures[0];
  } finally {
    await recorder.closeAll();
  }

  const fact = { id: 'f.gh', claim: 'GitHub uses pull requests for review', confidence: 'medium', sources: [{ title: 'GitHub Docs', publisher: 'GitHub', url: 'https://docs.github.com' }] };
  const brief = { topic: 'GitHub Intro', audience: 'general-public', durationTargetSec: 6, mustInclude: ['pull requests'], keyQuestion: 'How does review work?', visualMode: 'mixed', captureGoals: ['Inspect review panel'], purposes: ['browser', 'diagram'] };
  assert.ok((await submitGateArtifact(dir, { gate: 'G0', artifact: brief })).ok);
  approveGate(dir, { gate: 'G0', confirmed: true, note: 'ok', expectedRevision: readProject(dir).project.revision });
  assert.ok((await submitGateArtifact(dir, { gate: 'G1', artifact: { facts: [fact] } })).ok);
  approveGate(dir, { gate: 'G1', confirmed: true, note: 'ok', expectedRevision: readProject(dir).project.revision });
  setScriptBlocks(dir, {
    blocks: [
      { id: 'b0', text: '[cue:start] 先看仓库页，[cue:focus] 聚焦面板。', factRefs: [fact.id] },
      { id: 'b1', text: '[cue:split] 左侧界面，右侧动画。', factRefs: [fact.id] },
      { id: 'b2', text: '[cue:end] 完成审查并合并。', factRefs: [fact.id] },
    ],
  });
  const g2 = await submitGateArtifact(dir, { gate: 'G2', artifact: {} });
  assert.ok(g2.ok, JSON.stringify(g2.issues));
  approveGate(dir, { gate: 'G2', confirmed: true, note: 'ok', expectedRevision: readProject(dir).project.revision });

  const shots = [
    { id: 's0', blockId: 'b0', shotSize: 'establishing', durationMs: 2000, presentation: 'code-scene', captureRefs: [cap.id], captureGoal: 'Inspect review panel', camera: [{ op: 'pan', at: 0, cue: 'start' }, { op: 'pushIn', at: 900, cue: 'focus' }] },
    { id: 's1', blockId: 'b1', shotSize: 'medium', durationMs: 2000, presentation: 'code-scene', captureRefs: [cap.id], camera: [{ op: 'pan', at: 0, cue: 'split' }] },
    { id: 's2', blockId: 'b2', shotSize: 'close', durationMs: 2000, camera: [{ op: 'pushIn', at: 0, cue: 'end' }] },
  ];
  const g3 = await submitGateArtifact(dir, { gate: 'G3', artifact: { shots } });
  assert.ok(g3.ok, JSON.stringify(g3.issues));
  approveGate(dir, { gate: 'G3', confirmed: true, note: 'ok', expectedRevision: readProject(dir).project.revision });

  const tourSource = `<!doctype html><html><body style="margin:0;overflow:hidden;background:#090d16">
    <canvas id="c"></canvas>
    <script type="module">
      import { computeWebCamera, drawWebStage, loadCaptureAssets } from 'cv/web-stage';
      let canvas, ctx, assets, W, H, cues;
      window.__CLICKVIDEO_SCENE__ = {
        async init(props, context) {
          W = context.width; H = context.height;
          cues = context.narration?.cuesById || {};
          canvas = document.getElementById('c');
          canvas.width = W; canvas.height = H;
          ctx = canvas.getContext('2d');
          assets = await loadCaptureAssets(context.captures['${cap.id}']);
        },
        seek(timeMs) {
          ctx.fillStyle = '#090d16'; ctx.fillRect(0, 0, W, H);
          const cam = computeWebCamera(assets.capture.regions, [
            { atMs: 0, region: null, scale: 1 },
            { atMs: 700, region: 'pr', scale: 1.5, label: '合并请求', sublabel: 'Pull Request' },
          ], timeMs, cues);
          return drawWebStage(ctx, assets.image, { x: W * 0.06, y: H * 0.06, w: W * 0.88, h: H * 0.78 }, cam, {
            url: assets.capture.pageUrl, dark: true, accent: '#38BDF8',
          });
        },
        destroy() { assets?.destroy(); }
      };
    </script></body></html>`;

  const splitSource = `<!doctype html><html><body style="margin:0;overflow:hidden;background:#090d16">
    <canvas id="c"></canvas>
    <script type="module">
      import { clamp01 } from 'cv/kit';
      import { computeWebCamera, drawSplitExplain, loadCaptureAssets } from 'cv/web-stage';
      let canvas, ctx, assets, W, H;
      window.__CLICKVIDEO_SCENE__ = {
        async init(props, context) {
          W = context.width; H = context.height;
          canvas = document.getElementById('c');
          canvas.width = W; canvas.height = H;
          ctx = canvas.getContext('2d');
          assets = await loadCaptureAssets(context.captures['${cap.id}']);
        },
        seek(timeMs) {
          const p = clamp01(timeMs / 2000);
          ctx.fillStyle = '#090d16'; ctx.fillRect(0, 0, W, H);
          const cam = computeWebCamera(assets.capture.regions, [{ atMs: 0, region: 'pr', scale: 1.35 }], timeMs);
          drawSplitExplain(ctx, W, H, {
            captureImg: assets.image,
            camera: cam,
            browserOpts: { url: assets.capture.pageUrl },
            panelTitle: '分支合并原理',
            panelSubtitle: 'main <- feature',
            beamProgress: Math.min(1, p * 2),
            renderMechanism(mCtx, box) {
              mCtx.strokeStyle = '#38BDF8';
              mCtx.lineWidth = 4;
              mCtx.beginPath();
              mCtx.moveTo(box.x + 40, box.y + box.h * 0.5);
              mCtx.lineTo(box.x + 40 + (box.w - 80) * p, box.y + box.h * 0.5);
              mCtx.stroke();
              return { anchor: { x: box.x + 40, y: box.y + box.h * 0.5 } };
            },
          });
        },
        destroy() { assets?.destroy(); }
      };
    </script></body></html>`;

  const recapSource = `<!doctype html><html><body style="margin:0;overflow:hidden;background:#090d16">
    <canvas id="c"></canvas>
    <script type="module">
      import { clamp01 } from 'cv/kit';
      import { drawWebCardStack, loadCaptureAssets } from 'cv/web-stage';
      let canvas, ctx, assets, W, H;
      window.__CLICKVIDEO_SCENE__ = {
        async init(props, context) {
          W = context.width; H = context.height;
          canvas = document.getElementById('c');
          canvas.width = W; canvas.height = H;
          ctx = canvas.getContext('2d');
          assets = await loadCaptureAssets(context.captures['${cap.id}']);
        },
        seek(timeMs) {
          const p = clamp01(timeMs / 2000);
          ctx.fillStyle = '#090d16'; ctx.fillRect(0, 0, W, H);
          drawWebCardStack(ctx, [
            { image: assets.crops.hero || assets.image, title: '仓库主页', badge: '01' },
            { image: assets.crops.pr || assets.image, title: '合并请求', badge: '02' },
          ], W, H, p);
        },
        destroy() { assets?.destroy(); }
      };
    </script></body></html>`;

  const s0Res = await addCodeSceneChecked(dir, { props: { shotId: 's0' }, source: tourSource });
  const s1Res = await addCodeSceneChecked(dir, { props: { shotId: 's1' }, source: splitSource });
  const s2Res = await addCodeSceneChecked(dir, { props: { shotId: 's2' }, captureRefs: [cap.id], source: recapSource });
  assert.equal(s0Res.validation.deterministic, true);
  assert.equal(s1Res.validation.deterministic, true);
  assert.equal(s2Res.validation.deterministic, true);

  const g6 = await submitGateArtifact(dir, { gate: 'G6', artifact: {} });
  assert.ok(g6.ok, JSON.stringify(g6.issues));

  const outMp4 = join(dir, 'exports/test-web-stage.mp4');
  const rendered = await renderVideo(dir, { outputPath: outMp4, force: true, preset: 'draft', fps: 24, width: 640, height: 360, audio: false });
  assert.ok(existsSync(rendered.outputPath));
  const probedOut = await probeMedia(rendered.outputPath);
  assert.ok(probedOut.durationMs >= 5800);

  // Tampering with underlying capture PNG invalidates G3 and marks G6 stale
  writeFileSync(resolveProjectAsset(dir, cap.src), 'tampered');
  const afterTamper = gateStatus(dir);
  assert.equal(afterTamper.gates.G3.status, 'stale');
  assert.equal(afterTamper.gates.G6.status, 'stale');
});
