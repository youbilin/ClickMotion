import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleMessage } from '../mcp/server.mjs';
import { readProject } from '../packages/engine/workspace.mjs';
import { detectMediaBinaries, probeMedia } from '../packages/engine/render/media.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
const { ffmpeg, ffprobe } = detectMediaBinaries();
const hasMedia = ffmpeg.available && ffprobe.available;

function tempDir(t, prefix = 'cv-v9-mcp-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('default MCP tools/list exposes exactly 12 v3 tools matching docs/MCP.md', async () => {
  const listed = await handleMessage({ id: 1, method: 'tools/list', params: {} });
  const tools = listed.result.tools;
  assert.equal(tools.length, 12);
  const catalog = readFileSync(join(ROOT, 'docs/MCP.md'), 'utf8');
  const documented = catalog.split(/\r?\n/)
    .filter((line) => line.startsWith('| `'))
    .flatMap((line) => [...line.split('|')[1].matchAll(/`([a-z0-9_]+)`/g)].map((m) => m[1]));
  assert.deepEqual(tools.map((t) => t.name).sort(), documented.sort());
});

test('12-tool v3 streamlined workflow produces a released MP4 from web_capture + batch sourcePath code scenes in <= 10 MCP calls', { skip: !hasBrowser || !hasMedia }, async (t) => {
  const work = tempDir(t);
  const configDir = join(work, 'cfg');
  const projectPath = join(work, 'github-streamlined');
  const scenesDir = join(projectPath, 'scenes-src');
  mkdirSync(scenesDir, { recursive: true });

  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><body style="margin:0;padding:42px;background:#161e2e;color:#f8fafc;font-family:system-ui">
      <header id="repo-head" style="padding:26px;background:linear-gradient(135deg,#1e293b,#25334a);border:2px solid #38bdf8;border-radius:12px">
        <div style="display:inline-block;padding:4px 12px;border-radius:999px;background:#0ea5e9;color:#082f49;font-weight:700">PUBLIC REPO</div>
        <h1 style="margin:12px 0 6px;font-size:34px;color:#ffffff">acme/clickvideo</h1>
        <p style="margin:0;font-size:18px;color:#cbd5e1">Open-source demo engine with semantic capture & motion stage</p>
      </header>
      <section id="pr-box" style="margin-top:26px;padding:26px;background:linear-gradient(135deg,#192b24,#1e3a2f);border:2px solid #22c55e;border-radius:12px">
        <div style="display:inline-block;padding:4px 12px;border-radius:999px;background:#22c55e;color:#052e16;font-weight:700">OPEN PR #42</div>
        <h2 style="margin:12px 0 6px;font-size:28px;color:#ffffff">Pull Request #42: Feature Streamline</h2>
        <p style="margin:0;font-size:18px;color:#d1fae5">Ready to merge • 3 checks passed • +420 -88</p>
      </section>
    </body></html>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  let callCount = 0;
  const call = async (name, args) => {
    callCount += 1;
    const res = await handleMessage({ id: callCount, method: 'tools/call', params: { name, arguments: { configDir, ...args } } });
    assert.ok(!res.error, `${name} RPC error: ${JSON.stringify(res.error)}`);
    assert.ok(!res.result.isError, `${name} tool error: ${JSON.stringify(res.result)}`);
    return res.result;
  };

  // 1. Read-only planning
  const planReq = JSON.parse((await call('production_plan', { request: '用真实 GitHub 网页介绍仓库和协作流程' })).content[0].text);
  assert.equal(planReq.proposal.visualMode, 'mixed');

  // 2. Configure project in one call (streamlined mode + style + captions)
  const cfg = JSON.parse((await call('project_configure', {
    projectPath,
    create: true,
    title: 'GitHub Streamlined Proof',
    genreId: 'tech-explainer',
    mode: 'streamlined',
    aspectRatio: '16:9',
    styleId: 'obsidian-glass',
    syncScore: false,
    caption: { template: 'cinema-subtitle', syncMode: 'phrase-calm' },
  })).content[0].text);
  assert.equal(cfg.production.mode, 'streamlined');

  // 3. Semantic 16:9 web capture pack
  const capRes = await call('web_capture', {
    projectPath,
    action: 'pack',
    privacyMode: 'public-site',
    colorScheme: 'dark',
    pages: [{
      id: 'gh_main',
      url: `http://127.0.0.1:${server.address().port}/`,
      targets: [
        { name: 'head', selector: '#repo-head', label: '仓库概览', crop: true },
        { name: 'pr', selector: '#pr-box', label: '合并请求', crop: true },
      ],
    }],
  });
  const capData = JSON.parse(capRes.content[0].text);
  assert.equal(capData.captures.length, 1);
  assert.ok(capRes.content.some((item) => item.type === 'image'));

  // 4. Atomic plan checkpoint (Brief + Facts + Script + Storyboard)
  const planRes = JSON.parse((await call('production_gate', {
    projectPath,
    checkpoint: 'plan',
    action: 'submit',
    autoApprove: true,
    note: 'Plan approved',
    brief: {
      topic: 'GitHub 协作流程',
      audience: 'general-public',
      durationTargetSec: 6,
      mustInclude: ['仓库'],
      keyQuestion: '代码如何协作合并？',
      visualMode: 'mixed',
      captureGoals: ['查看仓库和合并请求'],
      purposes: ['browser', 'diagram'],
    },
    facts: [{
      id: 'f.cap0',
      claim: 'GitHub 仓库支持通过 Pull Request 进行代码审查与合并',
      covers: ['仓库'],
      confidence: 'medium',
      sources: [{ title: 'GitHub Docs', publisher: 'GitHub', url: 'https://docs.github.com' }],
    }],
    blocks: [
      { id: 'b0', text: '[cue:start] 先看仓库主页，[cue:focus] 聚焦标题。', factRefs: ['f.cap0'] },
      { id: 'b1', text: '[cue:split] 左侧真界面，右侧动画。', factRefs: ['f.cap0'] },
      { id: 'b2', text: '[cue:end] 完成审查并合并。', factRefs: ['f.cap0'] },
    ],
    storyboard: {
      shots: [
        { id: 's0', blockId: 'b0', shotSize: 'establishing', durationMs: 2000, presentation: 'code-scene', captureRefs: ['gh_main'], captureGoal: '查看仓库和合并请求', camera: [{ op: 'pan', at: 0, cue: 'start' }, { op: 'pushIn', at: 900, cue: 'focus' }] },
        { id: 's1', blockId: 'b1', shotSize: 'medium', durationMs: 2000, presentation: 'code-scene', captureRefs: ['gh_main'], camera: [{ op: 'pan', at: 0, cue: 'split' }] },
        { id: 's2', blockId: 'b2', shotSize: 'close', durationMs: 2000, captureRefs: ['gh_main'], presentation: 'code-scene', camera: [{ op: 'pushIn', at: 0, cue: 'end' }] },
      ],
    },
  })).content[0].text);
  assert.equal(planRes.ok, true, JSON.stringify(planRes.issues));
  assert.equal(planRes.status.gates.G3.status, 'approved');

  // 5. Write scene HTML files locally and batch-upsert via sourcePath
  const makeScene = (mode) => `<!doctype html><html><body style="margin:0;overflow:hidden;background:#090d16">
    <canvas id="c"></canvas>
    <script type="module">
      import { clamp01 } from 'cv/kit';
      import { computeWebCamera, drawWebStage, drawSplitExplain, drawWebCardStack, loadCaptureAssets } from 'cv/web-stage';
      let canvas, ctx, assets, W, H;
      window.__CLICKVIDEO_SCENE__ = {
        async init(props, context) {
          W = context.width; H = context.height;
          canvas = document.getElementById('c'); canvas.width = W; canvas.height = H;
          ctx = canvas.getContext('2d');
          assets = await loadCaptureAssets(context.captures['gh_main']);
        },
        seek(t) {
          const p = clamp01(t / 2000);
          const bg = ctx.createRadialGradient(W * 0.5, H * 0.42, W * 0.06, W * 0.5, H * 0.5, W * 0.72);
          bg.addColorStop(0, '#162442');
          bg.addColorStop(1, '#080C17');
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, W, H);
          if ('${mode}' === 'tour') {
            const cam = computeWebCamera(assets.capture.regions, [
              { atMs: 0, region: 'head', scale: 1.20, label: '仓库' },
              { atMs: 750, region: 'pr', scale: 1.42, label: '合并请求' },
              { atMs: 1550, region: 'pr', scale: 1.65, label: '准备合并' },
            ], t);
            return drawWebStage(ctx, assets.image, { x: W * 0.06, y: H * 0.06, w: W * 0.88, h: H * 0.78 }, cam, { url: assets.capture.pageUrl });
          }
          if ('${mode}' === 'split') {
            const cam = computeWebCamera(assets.capture.regions, [
              { atMs: 0, region: 'head', scale: 1.15, label: '代码仓' },
              { atMs: 950, region: 'pr', scale: 1.48, label: '合并请求' },
            ], t);
            return drawSplitExplain(ctx, W, H, {
              captureImg: assets.image, camera: cam, browserOpts: { url: assets.capture.pageUrl },
              panelTitle: '分支合并', beamProgress: p,
              renderMechanism(mCtx, box) {
                const cyMain = box.y + box.h * 0.36;
                const cyFeat = box.y + box.h * 0.68;
                const x0 = box.x + 48;
                const x1 = box.x + box.w - 48;
                const span = x1 - x0;
                // Main branch track
                mCtx.strokeStyle = 'rgba(148,163,184,0.35)';
                mCtx.lineWidth = 6;
                mCtx.beginPath();
                mCtx.moveTo(x0, cyMain);
                mCtx.lineTo(x1, cyMain);
                mCtx.stroke();
                // Animated active main progress
                mCtx.strokeStyle = '#38BDF8';
                mCtx.lineWidth = 6;
                mCtx.beginPath();
                mCtx.moveTo(x0, cyMain);
                mCtx.lineTo(x0 + span * p, cyMain);
                mCtx.stroke();
                // Feature branch fork & merge curve
                const fStart = x0 + span * 0.18;
                const fMid1 = x0 + span * 0.36;
                const fMid2 = x0 + span * 0.68;
                const fEnd = x0 + span * 0.86;
                mCtx.strokeStyle = '#22C55E';
                mCtx.lineWidth = 5;
                mCtx.beginPath();
                mCtx.moveTo(fStart, cyMain);
                mCtx.bezierCurveTo(fStart + 40, cyFeat, fMid1 - 30, cyFeat, fMid1, cyFeat);
                mCtx.lineTo(fMid2, cyFeat);
                mCtx.bezierCurveTo(fMid2 + 30, cyFeat, fEnd - 40, cyMain, fEnd, cyMain);
                mCtx.stroke();
                // Commit nodes
                const nodes = [
                  [x0 + span * 0.08, cyMain, '#38BDF8'],
                  [fStart, cyMain, '#38BDF8'],
                  [fMid1, cyFeat, '#22C55E'],
                  [x0 + span * 0.52, cyFeat, '#22C55E'],
                  [fMid2, cyFeat, '#22C55E'],
                  [fEnd, cyMain, p > 0.72 ? '#22C55E' : '#475569'],
                ];
                for (const [nx, ny, col] of nodes) {
                  mCtx.fillStyle = col;
                  mCtx.beginPath();
                  mCtx.arc(nx, ny, 14, 0, Math.PI * 2);
                  mCtx.fill();
                  mCtx.strokeStyle = '#0F172A';
                  mCtx.lineWidth = 3;
                  mCtx.stroke();
                }
                // Moving commit token along feature -> main
                const tx = x0 + span * (0.18 + 0.68 * p);
                const ty = p < 0.2 ? cyMain + (cyFeat - cyMain) * (p / 0.2) : (p > 0.8 ? cyFeat + (cyMain - cyFeat) * ((p - 0.8) / 0.2) : cyFeat);
                mCtx.fillStyle = '#F8FAFC';
                mCtx.beginPath();
                mCtx.arc(tx, ty, 18, 0, Math.PI * 2);
                mCtx.fill();
                // Progress readout bar
                mCtx.fillStyle = 'rgba(56,189,248,0.18)';
                mCtx.fillRect(x0, box.y + box.h - 46, span, 16);
                mCtx.fillStyle = '#38BDF8';
                mCtx.fillRect(x0, box.y + box.h - 46, span * p, 16);
              },
            });
          }
          drawWebCardStack(ctx, [
            { image: assets.crops.head || assets.image, title: '仓库主页', badge: '01' },
            { image: assets.crops.pr || assets.image, title: '合并请求', badge: '02' },
          ], W, H, p);
        },
        destroy() { assets?.destroy(); }
      };
    </script></body></html>`;

  const s0Path = join(scenesDir, 's0.html');
  const s1Path = join(scenesDir, 's1.html');
  const s2Path = join(scenesDir, 's2.html');
  writeFileSync(s0Path, makeScene('tour'), 'utf8');
  writeFileSync(s1Path, makeScene('split'), 'utf8');
  writeFileSync(s2Path, makeScene('cards'), 'utf8');

  const batchRes = await call('scene_upsert', {
    projectPath,
    scenes: [
      { sourcePath: s0Path, props: { shotId: 's0' }, captureRefs: ['gh_main'] },
      { sourcePath: s1Path, props: { shotId: 's1' }, captureRefs: ['gh_main'] },
      { sourcePath: s2Path, props: { shotId: 's2' }, captureRefs: ['gh_main'] },
    ],
  });
  const batchData = JSON.parse(batchRes.content[0].text);
  assert.equal(batchData.count, 3);
  assert.ok(batchRes.content.some((c) => c.type === 'image'));

  // 6. Preview checkpoint (validates G6 build)
  const prevRes = JSON.parse((await call('production_gate', { projectPath, checkpoint: 'preview', action: 'submit' })).content[0].text);
  assert.equal(prevRes.ok, true, JSON.stringify(prevRes.issues));

  // 7. Visual keyframe inspection
  const inspRes = await call('inspect_visuals', { projectPath, kind: 'keyframes', progress: [0.2, 0.8] });
  assert.ok(inspRes.content.some((c) => c.type === 'image'));

  // 8. Release checkpoint (QA Audit + Cold Read + Master MP4 Render + Release Approval)
  const outMp4 = join(projectPath, 'exports/final.mp4');
  const relRes = JSON.parse((await call('production_gate', {
    projectPath,
    checkpoint: 'release',
    action: 'submit',
    render: true,
    preset: 'draft',
    fps: 24,
    width: 640,
    height: 360,
    outputPath: outMp4,
    reviewer: 'qa-reviewer',
    scores: [9, 9, 9, 9, 9, 9, 9, 9, 9, 9],
    confirmed: true,
    note: 'Verified streamlined v3 release',
  })).content[0].text);

  assert.equal(relRes.ok, true, JSON.stringify(relRes.issues));
  assert.equal(relRes.status.gates.G8.status, 'released');
  assert.ok(existsSync(outMp4));
  const probed = await probeMedia(outMp4);
  assert.ok(probed.durationMs >= 5800);
  assert.ok(callCount <= 10, `Expected <= 10 MCP calls, got ${callCount}`);
  assert.equal(readProject(projectPath).project.production.gateStatus.G8, 'released');
});
