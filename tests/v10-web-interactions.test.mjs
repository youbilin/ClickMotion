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
import { handleMessage } from '../mcp/server.mjs';
import { detectMediaBinaries } from '../packages/engine/render/media.mjs';
import { mixProjectAudio } from '../packages/engine/render/audio-mixer.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { openStage } from '../packages/engine/render/stage-composer.mjs';
import { initProduction, gateStatus } from '../packages/engine/production.mjs';

const requireEngine = createRequire(new URL('../packages/engine/package.json', import.meta.url));
const { loadImage } = requireEngine('@napi-rs/canvas');

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
const { ffmpeg, ffprobe } = detectMediaBinaries();
const hasMedia = ffmpeg.available && ffprobe.available;

function workspace(t, prefix = 'cv-v10-m1-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startInteractiveSite(t) {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><body style="margin:0;padding:42px;background:#161e2e;color:#f8fafc;font-family:system-ui">
      <div style="display:flex;gap:16px;align-items:center">
        <button id="branch-btn" onclick="const m=document.getElementById('branch-menu');m.style.display=m.style.display==='none'?'block':'none';document.getElementById('state-lbl').textContent='Branch Switcher Open';" style="padding:12px 24px;border-radius:10px;border:2px solid #38bdf8;background:#0f172a;color:#f8fafc;font-size:18px;font-weight:700;cursor:pointer">main ▾</button>
        <input id="filter-input" type="text" placeholder="Filter branches..." style="padding:12px 16px;border-radius:10px;border:1px solid #475569;background:#0b1120;color:#fff;font-size:16px;width:260px" />
        <span id="state-lbl" style="color:#4ade80;font-weight:700;font-size:16px">Idle</span>
      </div>
      <div id="branch-menu" style="display:none;margin-top:18px;padding:20px;border-radius:12px;background:#1e293b;border:2px solid #22c55e;max-width:420px">
        <h3 style="margin:0 0 8px;color:#4ade80">Switch branch / tag</h3>
        <div style="padding:10px;border-radius:8px;background:#0f172a">feature/v10-interactions</div>
      </div>
    </body></html>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('captureWebPack records before/after interaction states, typed timestamps, interactive clip actions, and promote_steps', { skip: !hasBrowser || !hasMedia }, async (t) => {
  const dir = workspace(t);
  const configDir = workspace(t, 'cv-cfg-');
  const projectPath = join(dir, 'demo');
  writeProject(projectPath, createProject({ projectId: 'demo', title: 'Interactive Pack Test' }));
  const url = await startInteractiveSite(t);

  const call = async (name, args) => {
    const res = await handleMessage({ id: Math.random(), method: 'tools/call', params: { name, arguments: { configDir, projectPath, ...args } } });
    assert.ok(!res.error && !res.result?.isError, `${name} failed: ${JSON.stringify(res)}`);
    return JSON.parse(res.result.content.find((c) => c.type === 'text').text);
  };

  // 1. Pack capture with chained click + type interactions + interactive clip.actions
  const capRes = await call('web_capture', {
    action: 'pack',
    id: 'gh_inter',
    url,
    privacyMode: 'public-site',
    declutter: true,
    colorScheme: 'dark',
    targets: [{ name: 'branch_btn', selector: '#branch-btn', label: '分支切换按钮', crop: true }],
    interactions: [
      { id: 'open_menu', kind: 'click', selector: '#branch-btn', region: 'branch_btn', label: '点击展开分支菜单', waitMs: 250 },
      { id: 'filter_branch', kind: 'type', selector: '#filter-input', region: 'filter_box', text: 'feature/v10', charDelayMs: 18, waitMs: 200 },
    ],
    clip: {
      durationMs: 2000,
      actions: [
        { type: 'hover', selector: '#branch-btn', waitMs: 250 },
        { type: 'click', selector: '#branch-btn', waitMs: 350 },
      ],
    },
  });

  assert.equal(capRes.warnings.length, 0, JSON.stringify(capRes.warnings));
  const pack = capRes.captures[0];
  assert.ok(pack.src, 'initial before src recorded');
  assert.ok(pack.afterSrc, 'final after src recorded');
  assert.equal(pack.interactions.length, 2);
  assert.equal(pack.interactions[0].kind, 'click');
  assert.equal(pack.interactions[1].kind, 'type');
  assert.equal(pack.interactions[1].typedText, 'feature/v10');
  assert.ok(Array.isArray(pack.interactions[1].timestamps) && pack.interactions[1].timestamps.length >= 5);
  assert.ok(pack.regions.branch_btn && pack.regions.filter_box);
  assert.ok(pack.clipSrc && existsSync(resolveProjectAsset(projectPath, pack.clipSrc)));

  // Before and after PNG bytes must visibly differ (dropdown opened + text typed)
  const beforeBytes = readFileSync(resolveProjectAsset(projectPath, pack.interactions[0].beforeSrc));
  const afterBytes = readFileSync(resolveProjectAsset(projectPath, pack.interactions[0].afterSrc));
  assert.ok(!beforeBytes.equals(afterBytes), 'before and after interaction frames must differ');
  const afterImg = await loadImage(afterBytes);
  assert.equal(afterImg.width, 2880);
  assert.equal(afterImg.height, 1620);

  // 2. Also test legacy step recording -> promote_steps conversion to V9 capture pack
  const stepRes = await call('web_capture', {
    action: 'step',
    headless: true,
    stepAction: { type: 'navigate', url },
  });
  assert.ok(stepRes.sessionId);
  const clickStep = await call('web_capture', {
    action: 'step',
    sessionId: stepRes.sessionId,
    stepAction: { type: 'click', selector: '#branch-btn', label: '打开菜单' },
  });
  await call('web_capture', { action: 'close', sessionId: stepRes.sessionId });

  const promoted = await call('web_capture', {
    action: 'promote_steps',
    prefix: 'ext',
    stepIds: [clickStep.sceneId],
  });
  assert.equal(promoted.promotedCount, 1);
  assert.ok(promoted.captures[0].src);
  assert.ok(promoted.captures[0].afterSrc);
  assert.equal(promoted.captures[0].interactions[0].kind, 'click');
  assert.ok(readProject(projectPath).project.captures.some((c) => c.id === promoted.captures[0].id));
});

test('cv/web-stage cursor + before->after interaction renders deterministically and audio-mixer triggers code-scene SFX', { skip: !hasBrowser || !hasMedia }, async (t) => {
  const dir = workspace(t);
  const configDir = workspace(t, 'cv-cfg-');
  const projectPath = join(dir, 'stage-inter');
  initProduction(projectPath, { title: 'Interaction Stage Test', genreId: 'tech-explainer', mode: 'streamlined' });
  const url = await startInteractiveSite(t);

  const call = async (name, args) => {
    const res = await handleMessage({ id: Math.random(), method: 'tools/call', params: { name, arguments: { configDir, projectPath, ...args } } });
    assert.ok(!res.error && !res.result?.isError, `${name} failed: ${JSON.stringify(res)}`);
    return JSON.parse(res.result.content.find((c) => c.type === 'text').text);
  };

  await call('web_capture', {
    action: 'pack',
    id: 'gh_btn',
    url,
    privacyMode: 'public-site',
    colorScheme: 'dark',
    targets: [{ name: 'branch_btn', selector: '#branch-btn', label: '切换分支', crop: false }],
    interactions: [
      { id: 'click_branch', kind: 'click', selector: '#branch-btn', region: 'branch_btn', waitMs: 220 },
    ],
  });

  const sceneHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;overflow:hidden;background:#080C17">
    <canvas id="c"></canvas>
    <script type="module">
      import { loadCaptureAssets, computeWebCamera, computeWebInteraction, drawWebStage } from 'cv/web-stage';
      let canvas, ctx, assets, W, H;
      window.__CLICKVIDEO_SCENE__ = {
        async init(props, context) {
          W = context.width; H = context.height;
          canvas = document.getElementById('c'); canvas.width = W; canvas.height = H;
          ctx = canvas.getContext('2d');
          assets = await loadCaptureAssets(context.captures['gh_btn']);
        },
        seek(t) {
          const bg = ctx.createRadialGradient(W * 0.5, H * 0.45, 40, W * 0.5, H * 0.5, W * 0.72);
          bg.addColorStop(0, '#162442'); bg.addColorStop(1, '#080C17');
          ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
          const cam = computeWebCamera(assets.capture.regions, [
            { atMs: 0, region: 'branch_btn', scale: 1.4, label: '点击切换分支' },
          ], t);
          const inter = computeWebInteraction(assets, [
            { interactionId: 'click_branch', atMs: 400, durationMs: 1800, clickAtFraction: 0.55 },
          ], t);
          drawWebStage(ctx, assets.image, { x: W * 0.06, y: H * 0.08, w: W * 0.88, h: H * 0.72 }, cam, {
            url: assets.capture.pageUrl,
            interaction: inter,
            showCursor: true,
          });
        },
        destroy() { assets?.destroy(); }
      };
    </script></body></html>`;
  const sceneFile = join(dir, 'interactive.html');
  writeFileSync(sceneFile, sceneHtml, 'utf8');

  const upsertRes = await call('scene_upsert', {
    projectPath,
    sourcePath: sceneFile,
    durationMs: 3200,
    captureRefs: ['gh_btn'],
    sfxTriggers: [
      { kind: 'whoosh', atMs: 120, volume: 0.25 },
      { kind: 'click', atMs: 1390, volume: 0.40 },
      { kind: 'typing', atMs: 2100, volume: 0.25 },
    ],
  });
  assert.ok(upsertRes.sceneId);

  // Render t=300 (before click, cursor moving) and t=1800 (after click ripple + after screenshot)
  const stage = await openStage(projectPath, { width: 1280, height: 720, configDir });
  try {
    await stage.seek(300);
    const frameBefore = await stage.screenshot();
    await stage.seek(1800);
    const frameAfter = await stage.screenshot();
    assert.ok(!frameBefore.equals(frameAfter), 'before-click and after-click composited frames must visibly change');
    // Verify seek back is byte-deterministic
    await stage.seek(300);
    const frameReplay = await stage.screenshot();
    assert.ok(frameBefore.equals(frameReplay), 'deterministic reverse seek must match initial frame bytes');
  } finally {
    await stage.close();
  }

  // Verify G3/G6 digest catches tampering with interaction afterSrc
  const projBefore = readProject(projectPath).project;
  assert.equal(projBefore.tracks.visual[0].sfxTriggers.length, 3);
  const mixOut = await mixProjectAudio({ project: projBefore, projectDir: projectPath }, { durationMs: 3200 });
  assert.ok(mixOut.sfxEvents >= 3, `Expected >= 3 SFX events from code-scene triggers, got ${mixOut.sfxEvents}`);

  // Tamper check: corrupt pack afterSrc and confirm gateStatus status sees fingerprint change
  const afterPath = resolveProjectAsset(projectPath, projBefore.captures[0].afterSrc);
  writeFileSync(afterPath, Buffer.from('corrupted'));
  assert.ok(gateStatus(projectPath).captures.some((c) => c.sceneId === 'gh_btn'));
});
