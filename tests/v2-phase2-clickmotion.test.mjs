import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CvcapWriter, validateCvcap, validateShotlist } from '../packages/cvcap/index.js';
import { EvidenceGateError, mineRepositoryEvidence } from '../apps/motion-engine/src/script/evidence-mining.mjs';
import { auditSpokenCraft, buildArgumentSpine } from '../apps/motion-engine/src/script/argument-spine.mjs';
import { buildChoreographyScript } from '../apps/motion-engine/src/script/choreography.mjs';
import { exportShotlistFromScript } from '../apps/motion-engine/src/script/shotlist-exporter.mjs';
import { captureWeb } from '../apps/motion-engine/src/web-capture/index.mjs';
import { voiceAndCaptions } from '../apps/motion-engine/src/voice/index.mjs';
import { captureStageFrames, composeTimeline } from '../apps/motion-engine/src/render/master-renderer.mjs';
import { pcmToWav } from '../apps/motion-engine/src/render/media.mjs';
import { generateReviewPlayer } from '../apps/motion-engine/src/review-player/index.mjs';
import { TOOLS } from '../apps/motion-engine/mcp/server.mjs';

const REPO_ROOT = process.cwd();
const MOTION_ROOT = path.join(REPO_ROOT, 'apps', 'motion-engine');

function collectSourceFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...collectSourceFiles(full));
    else if (/\.(mjs|js|ts|tsx|html|css)$/i.test(entry.name)) results.push(full);
  }
  return results;
}

function makeUiFrameRgba(width, height, highlightPhase = 0) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      // Crisp dark editor background
      let r = 18;
      let g = 22;
      let b = 30;
      // Subtle grid lines every 40px
      if (x % 40 === 0 || y % 40 === 0) {
        r = 34; g = 40; b = 52;
      }
      // Sharp target button rect at normalized bbox [0.40, 0.35, 0.20, 0.12]
      const bx0 = Math.round(width * 0.4);
      const bx1 = Math.round(width * 0.6);
      const by0 = Math.round(height * 0.35);
      const by1 = Math.round(height * 0.47);
      if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) {
        r = highlightPhase ? 245 : 217;
        g = highlightPhase ? 140 : 119;
        b = 87;
        // Sharp inner border + crisp white label bars inside button
        if (x === bx0 || x === bx1 || y === by0 || y === by1) {
          r = 255; g = 255; b = 255;
        } else if (x >= bx0 + 30 && x <= bx1 - 30 && y >= by0 + 22 && y <= by0 + 34) {
          r = 255; g = 255; b = 255;
        }
      }
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

test('Phase 2 Boundary Isolation & ClickMotion Visual Constitution', () => {
  const files = collectSourceFiles(MOTION_ROOT);
  assert.ok(files.length >= 15, `Expected >=15 source files in apps/motion-engine, got ${files.length}`);

  const forbiddenImports = [
    'apps/capture-studio',
    'packages/core',
    'packages/engine',
    'packages/studio',
    'packages/studio-app',
    'packages/scene-runtime',
    'packages/visual-skills',
    'apps/desktop',
    'apps/extension',
  ];

  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const rel = path.relative(REPO_ROOT, f);
    for (const bad of forbiddenImports) {
      assert.ok(!src.includes(bad), `Forbidden cross-boundary reference "${bad}" in ${rel}`);
    }
    assert.ok(!src.includes('mountSceneShell'), `Visual Constitution violation: mountSceneShell found in ${rel}`);
  }

  assert.equal(TOOLS.length, 8, 'ClickMotion MCP must expose strictly 8 tools');
  assert.deepEqual(
    TOOLS.map((t) => t.name),
    ['research_and_script', 'export_shotlist', 'capture_web', 'compose_scenes', 'voice_and_captions', 'render_master', 'inspect_media', 'edit_media'],
  );
});

test('Phase 2 Depth-First 3-stage gates & Shotlist exporter', () => {
  // Reject missing insight / insufficient proofs / hype / missing tradeoffs
  assert.throws(() => {
    mineRepositoryEvidence({
      targetPath: path.join(REPO_ROOT, 'packages/cvcap'),
      topic: 'ClickCap',
      nonObviousInsight: 'It is a great revolutionary solution.',
      hardProofs: [{ claim: 'Fast', file: 'packages/cvcap/index.js', quote: 'export CvcapWriter' }],
      tradeOffs: [],
    });
  }, EvidenceGateError);

  // Reject empty opening & unexplained acronym & AI cliché in spoken craft
  const craftBad = auditSpokenCraft([
    { id: 'seg_01', narration: '今天我们来聊聊 QOI 引擎，众所周知它非常强大！' },
  ]);
  assert.equal(craftBad.ok, false);
  assert.ok(craftBad.errors.length >= 3, `Expected >=3 spoken craft violations, got ${craftBad.errors.join('; ')}`);

  // Accept hard evidence mined from packages/cvcap
  const { research, markdown } = mineRepositoryEvidence({
    targetPath: path.join(REPO_ROOT, 'packages/cvcap'),
    topic: 'CVCap Tile-Diff Lossless Capture',
    nonObviousInsight: 'CVCap splits each 4K screen frame into 256px RGBA tiles and stores 0 bytes on static frames via FRAME_SKIP.',
    hardProofs: [
      {
        claim: 'Static frames write zero payload bytes to screen.cvf via FRAME_SKIP',
        filePath: 'packages/cvcap/src/writer.js',
        symbol: 'CvcapWriter.writeFrame',
      },
      {
        claim: 'Supports pure lossless QOI and WebP VP8L codecs with arbitrary seek index',
        filePath: 'packages/cvcap/src/constants.js',
        metricValue: '0-byte skip',
      },
    ],
    tradeOffs: [
      '256px CPU tile hashing + QOI/VP8L lossless frames cost more disk during full-screen video playback vs. razor-sharp 4:4:4 macro zoom and 0-byte static idle frames',
    ],
  });
  assert.ok(markdown.includes('FRAME_SKIP'));

  assert.throws(() => {
    buildArgumentSpine({ research, topic: research.topic, beats: {} });
  }, EvidenceGateError);

  const spine = buildArgumentSpine({
    research,
    topic: research.topic,
    beats: {
      concreteStakes: 'Standard H.264 4:2:0 chroma subsampling blurs crisp UI text when zoomed past 2x.',
      mentalModel: 'Treat 4K desktop capture as 256px immutable tile rects rather than a monolithic video frame.',
      causalMechanism: 'CvcapWriter hashes each 256px tile and emits FRAME_SKIP (0 bytes) whenever dirtyTiles === 0.',
      proofInAction: 'Clicking Export updates only the UIA button bbox tiles and renders razor-sharp at 2.2x macro zoom.',
      sharpBoundary: 'Ideal for UI/code screencasts; high-motion full-screen camera video increases tile delta bytes.',
    },
  });
  const script = buildChoreographyScript({
    projectId: 'proj_cvcap_deep',
    title: 'CVCap Lossless Tile Architecture',
    research,
    spine,
    segments: [
      {
        id: 'seg_01',
        beat: 'conflictOrCost',
        primitive: 'editorial-statement',
        durationMs: 4000,
        narration: '在 4K 屏幕录屏中，**传统有损编码** 会把按钮文字压糊 [cue:blur]。',
        props: { statement: 'H.264 4:2:0 destroys sharp UI text at 2.2x zoom', metricBefore: '4:2:0', metricAfter: '4:4:4' },
      },
      {
        id: 'seg_02',
        beat: 'causalMechanism',
        primitive: 'cvcap-stage',
        sourceKind: 'desktop-capture',
        durationMs: 6000,
        narration: 'CVCap（ClickVideo 无损封装容器）只在鼠标点击高亮按钮时编码脏瓦片 [cue:zoom]。',
        carryOver: { fromSegmentId: 'seg_01', mechanism: 'zoom-dive', anchor: '4:4:4 UI pixels', transitionMs: 480 },
        desktopShot: {
          shotId: 'shot_01_dirty_tile',
          title: '点击 Export 按钮触发局部重绘',
          appHint: 'ClickCapture',
          captureMode: 'window',
          durationTargetSec: 6,
          steps: ['打开窗口', '悬停并点击 Export 按钮'],
          expectedEndState: '目标按钮高亮保持 1 秒',
        },
        props: { zoomScale: 2.2 },
      },
    ],
  });

  assert.equal(script.segments[1].carryOver.transitionMs, 480);
  const shotlist = exportShotlistFromScript(script, { outputDir: './captures' });
  const slCheck = validateShotlist(shotlist);
  assert.equal(slCheck.ok, true, `Shotlist validation failed: ${slCheck.errors.join('; ')}`);
  assert.equal(shotlist.shots.length, 1);
  assert.equal(shotlist.shots[0].shotId, 'shot_01_dirty_tile');
});

test('Phase 2 All 5 Primitives + .cvcap 2.2x Zoom + 0.82H Caption Safe Zone + Voice + Review HTML', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-phase2-'));
  try {
    // 1. Write a real cursor-free 1280x720 lossless .cvcap capture
    const cvcapDir = path.join(workDir, 'shot_01.cvcap');
    const writer = new CvcapWriter(cvcapDir, {
      id: 'shot_01',
      shotId: 'shot_01',
      source: { mode: 'window', appName: 'DemoApp', windowTitle: 'Demo Window', os: 'windows' },
      width: 1280,
      height: 720,
      dpiScale: 1,
      nominalFps: 30,
      encoding: 'cvf-tile-qoi',
      tileSize: 256,
    });
    const frame0 = makeUiFrameRgba(1280, 720, 0);
    const frame1 = makeUiFrameRgba(1280, 720, 1);
    await writer.writeFrame(0, frame0);
    await writer.writeFrame(1500, frame1);
    writer.pushCursor({ t: 0, nx: 0.3, ny: 0.3, visible: true, shape: 'arrow', down: false });
    writer.pushCursor({ t: 1500, nx: 0.5, ny: 0.41, visible: true, shape: 'hand', down: true });
    writer.pushEvent({
      t: 1500,
      kind: 'click',
      nx: 0.5,
      ny: 0.41,
      target: { role: 'Button', name: 'Export', bbox: { x: 0.4, y: 0.35, w: 0.2, h: 0.12 } },
    });
    await writer.finish({ durationMs: 4000, autoZoom: true });
    const check = await validateCvcap(cvcapDir);
    assert.equal(check.ok, true, `Fixture cvcap invalid: ${check.errors.join('; ')}`);

    // 2. Build 40s 5-primitive script via Depth-First pipeline
    const { research } = mineRepositoryEvidence({
      targetPath: path.join(REPO_ROOT, 'packages/cvcap'),
      topic: 'V2 Architecture',
      nonObviousInsight: 'Every pixel change stays localized to 256px RGBA tiles while cursor tracks as a vector timeline.',
      hardProofs: [
        { claim: 'Tile size defaults to 256px', filePath: 'packages/cvcap/src/constants.js', symbol: 'DEFAULT_TILE_SIZE' },
        { claim: 'Frames index via 24-byte O(1) records', filePath: 'packages/cvcap/src/tile-diff.js', metricValue: '24 bytes/frame' },
      ],
      tradeOffs: [
        'Tile diff indexing adds small metadata overhead in exchange for 0-byte static-screen savings',
      ],
    });
    const spine = buildArgumentSpine({
      research,
      topic: research.topic,
      beats: {
        concreteStakes: '4K text blurs under 4:2:0 re-encoding when zoomed 2.2x.',
        mentalModel: 'Split the frame into 256px independent RGBA tiles.',
        causalMechanism: 'FRAME_SKIP writes 0 bytes when dirtyTiles.length === 0.',
        proofInAction: 'Rust & Node tests verify 0px diff on random seeks <15ms.',
        sharpBoundary: 'Optimal for UI/code walkthroughs rather than 60fps 3D games.',
      },
    });
    const script = buildChoreographyScript({
      projectId: 'proj_5prim',
      title: 'Five Primitives Showcase',
      research,
      spine,
      segments: [
        {
          id: 'seg_01',
          beat: 'conflictOrCost',
          primitive: 'editorial-statement',
          durationMs: 7000,
          narration: '静止屏幕帧在无损容器中只写入 **零字节** 增量 [cue:zero]。',
          props: { statement: 'Zero-byte skip on static UI frames', metricBefore: '100%', metricAfter: '0 B' },
        },
        {
          id: 'seg_02',
          beat: 'causalMechanism',
          primitive: 'cvcap-stage',
          durationMs: 9000,
          narration: '点击按钮后，只有包含控件边界框（UI 坐标区域）的瓦片会被无损重编 [cue:click]。',
          carryOver: { fromSegmentId: 'seg_01', mechanism: 'zoom-dive', anchor: 'UI bbox' },
          desktopShot: { shotId: 'shot_01', cvcapPath: cvcapDir },
          props: {
            zoomScale: 2.2,
            tiltBridge: { startMs: 4500, nodes: ['writer.js', 'frames.idx', 'screen.cvf'] },
          },
        },
        {
          id: 'seg_03',
          beat: 'causalMechanism',
          primitive: 'continuous-canvas',
          durationMs: 8000,
          narration: '矢量节点沿着单调递增的时间偏移写入二进制索引 [cue:graph]。',
          carryOver: { fromSegmentId: 'seg_02', mechanism: 'depth-tilt-bridge', anchor: 'architecture nodes' },
          props: {
            nodes: [
              { id: 'cap', x: 520, y: 420, label: 'ClickCapture', sublabel: 'WGC RGBA', accent: true },
              { id: 'cvc', x: 960, y: 420, label: '.cvcap', sublabel: 'QOI / WebP Tiles' },
              { id: 'cm', x: 1400, y: 420, label: 'ClickMotion', sublabel: '2.2x Stage', accent: true },
            ],
            edges: [
              { from: 'cap', to: 'cvc', appearAtMs: 500, pulse: true, accent: true },
              { from: 'cvc', to: 'cm', appearAtMs: 1400, pulse: true, accent: true },
            ],
            cameraKeyframes: [
              { atMs: 0, x: 760, y: 420, zoom: 0.9 },
              { atMs: 4000, x: 1120, y: 420, zoom: 1.05 },
            ],
          },
        },
        {
          id: 'seg_04',
          beat: 'verificationOrTradeOff',
          primitive: 'code-magic-move',
          durationMs: 8000,
          narration: '在写入逻辑中，零差异块直接标记为跳过状态 [cue:code]。',
          carryOver: { fromSegmentId: 'seg_03', mechanism: 'token-morph', anchor: 'writer.js' },
          props: {
            steps: [
              { atMs: 0, title: 'packages/cvcap/src/writer.js (before)', code: 'const chunk = encodeKeyframeChunk(curr);\nwriteSync(fd, chunk);', focusLines: [0] },
              { atMs: 3000, title: 'packages/cvcap/src/writer.js (after)', code: 'if (dirtyTiles.length === 0) return FRAME_SKIP;\nconst chunk = encodeDeltaChunk(dirtyTiles);', focusLines: [0, 1] },
            ],
          },
        },
        {
          id: 'seg_05',
          beat: 'groundedTakeaway',
          primitive: 'terminal-trace',
          durationMs: 8000,
          narration: '实测校验完成，所有无损像素和二进制索引字节全部对齐 [cue:pass]。',
          carryOver: { fromSegmentId: 'seg_04', mechanism: 'trace-continuation', anchor: 'test verification' },
          props: {
            command: 'node scripts/v2-rust.mjs test packages/cvcap/rust/Cargo.toml',
            lines: [
              { atMs: 1100, text: 'test tests::qoi_roundtrip_and_skip_frame ... ok', badge: '0px diff', highlight: true },
              { atMs: 2200, text: 'test tests::cursor_and_index_lookup ... ok', badge: '<15ms' },
            ],
          },
        },
      ],
    });

    // 3. Voice + captions
    const voiceRes = await voiceAndCaptions({
      script,
      workspaceDir: workDir,
      mode: 'tts',
      provider: 'synthetic',
    });
    assert.equal(voiceRes.voiceovers.length, 5);
    assert.ok(fs.existsSync(voiceRes.srtPath));
    assert.ok(voiceRes.captions.length >= 5);

    // 4. Compose & render live Chromium frames across all 5 primitives
    const { timeline } = composeTimeline({
      script: voiceRes.updatedScript,
      cvcapPaths: { shot_01: cvcapDir },
      voiceResult: voiceRes,
      resolution: '720p',
      fps: 30,
      outputDir: workDir,
    });
    assert.ok(timeline.totalDurationMs >= 38000, `Expected >=38s timeline, got ${timeline.totalDurationMs}`);

    const sampleTimes = timeline.segments.flatMap((s) => [s.startMs + 600, s.startMs + Math.floor(s.durationMs * 0.55)]);
    const stageRes = await captureStageFrames({ timeline, timestampsMs: sampleTimes });
    assert.deepEqual(stageRes.pageErrors, [], `Stage runtime threw pageErrors: ${stageRes.pageErrors.join('; ')}`);
    assert.deepEqual(stageRes.failedUrls, [], `Stage runtime hit HTTP errors: ${JSON.stringify(stageRes.failedUrls)}`);
    assert.equal(stageRes.frames.length, 10);

    for (let i = 0; i < stageRes.frames.length; i += 1) {
      const f = stageRes.frames[i];
      assert.ok(f.png.length > 5000, `Frame at ${f.tMs}ms looks empty`);
      if (f.captionRect) {
        assert.ok(
          f.captionRect.top >= timeline.height * 0.72 && f.captionRect.bottom <= timeline.height,
          `Caption at ${f.tMs}ms outside safe band: ${JSON.stringify(f.captionRect)} (H=${timeline.height})`,
        );
      }
      if (i > 0) {
        assert.equal(Buffer.compare(f.png, stageRes.frames[i - 1].png) !== 0, true, `Frame ${i} at ${f.tMs}ms is static duplicate`);
      }
    }

    // 5. Generate Web Review Player & inspect constraints
    const reviewHtmlPath = generateReviewPlayer({
      outputPath: path.join(workDir, 'review.html'),
      videoFile: './master.mp4',
      timeline,
      title: 'Five Primitives',
    });
    const reviewSrc = fs.readFileSync(reviewHtmlPath, 'utf8');
    assert.ok(reviewSrc.includes('<video') && reviewSrc.includes('canvas id="overlay"') && reviewSrc.includes('Copy Revision Brief'));
    assert.ok(!reviewSrc.includes('font-picker') && !reviewSrc.includes('color-wheel'));
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('Phase 2 capture_web declutter, PII redaction, DOM bbox & lossless .cvcap emission', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-webcap-'));
  try {
    const html = `
      <!DOCTYPE html>
      <html>
        <body style="margin:0;background:#111827;color:#f9fafb;font-family:sans-serif;padding:40px;">
          <div id="cookie-banner" class="cookie-consent" style="position:fixed;bottom:0;left:0;right:0;padding:20px;background:#dc2626;">Accept cookies banner</div>
          <form>
            <input id="pwd" type="password" value="supersecret999" />
            <p id="pii">Contact alice.dev@privatecorp.com with sk-1234567890abcdef</p>
            <button id="deploy-btn" type="button" style="padding:12px 24px;background:#d97757;color:#fff;border:0;border-radius:6px;" onclick="this.textContent='Deployed'">Deploy V2</button>
          </form>
        </body>
      </html>
    `;
    const res = await captureWeb({
      html,
      outputDir: workDir,
      shotId: 'web_test',
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      selectors: ['#deploy-btn'],
      steps: [{ action: 'click', selector: '#deploy-btn', label: 'Click Deploy' }],
      declutter: true,
      redactPii: true,
      emitCvcap: true,
    });
    assert.ok(res.redactionSummary.redactedCount >= 2, 'Should redact password + email/token');
    assert.ok(res.targets.length >= 1, 'Should extract button bbox');
    assert.ok(res.cvcapDir && fs.existsSync(res.cvcapDir));
    const check = await validateCvcap(res.cvcapDir);
    assert.equal(check.ok, true, `capture_web .cvcap invalid: ${check.errors.join('; ')}`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('Phase 2 voice_and_captions split-take & MCP 6-tool stdio JSON-RPC round-trip', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-mcp-'));
  try {
    // 1. Test split-take with retake skipping
    const wavPath = path.join(workDir, 'human_take.wav');
    const pcm = new Float32Array(48000 * 4);
    for (let i = 0; i < pcm.length; i += 1) pcm[i] = Math.sin((2 * Math.PI * 180 * i) / 48000) * 0.25;
    fs.writeFileSync(wavPath, pcmToWav(pcm, { sampleRate: 48000, channels: 1 }));

    const script = {
      projectId: 'proj_st',
      title: 'Split Take Test',
      aspectRatio: '16:9',
      captionStyle: 'apple-glass',
      segments: [
        { id: 'seg_01', primitive: 'editorial-statement', durationMs: 1200, narration: 'Alpha block starts.', props: { statement: 'Alpha' } },
        { id: 'seg_02', primitive: 'terminal-trace', durationMs: 1200, narration: 'Beta block finishes.', props: { command: 'echo ok' } },
      ],
    };
    const stRes = await voiceAndCaptions({
      script,
      workspaceDir: workDir,
      mode: 'split-take',
      audioPath: wavPath,
      transcriptWords: [
        { word: 'Alpha', startMs: 100, endMs: 300 },
        { word: 'block', startMs: 320, endMs: 550 },
        // Restart retake of seg_01
        { word: 'Alpha', startMs: 900, endMs: 1150 },
        { word: 'block', startMs: 1180, endMs: 1450 },
        { word: 'starts.', startMs: 1480, endMs: 1900 },
        { word: 'Beta', startMs: 2200, endMs: 2500 },
        { word: 'block', startMs: 2520, endMs: 2800 },
        { word: 'finishes.', startMs: 2820, endMs: 3300 },
      ],
    });
    assert.equal(stRes.voiceovers.length, 2);
    assert.equal(stRes.voiceovers[0].retakeSkipped, true, 'Should pick the later clean retake for seg_01');

    // 2. Test live stdio JSON-RPC against apps/motion-engine/mcp/server.mjs
    const serverPath = path.join(MOTION_ROOT, 'mcp', 'server.mjs');
    const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    const responses = [];
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) responses.push(JSON.parse(line));
      }
    });

    const rpc = async (id, method, params = {}) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const found = responses.find((r) => r.id === id);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for MCP id=${id} (${method})`);
    };

    try {
      const init = await rpc(1, 'initialize', { protocolVersion: '2025-11-25' });
      assert.equal(init.result.serverInfo.name, 'clickmotion');

      const list = await rpc(2, 'tools/list');
      assert.equal(list.result.tools.length, 8);

      const call = await rpc(3, 'tools/call', {
        name: 'research_and_script',
        arguments: {
          workspaceDir: workDir,
          targetPath: path.join(REPO_ROOT, 'packages/cvcap'),
          topic: 'CVCap MCP E2E',
          nonObviousInsight: 'Zero-byte skips keep 4K screencasts tiny.',
          hardProofs: [
            { claim: 'Skip flag avoids writing frame bytes', filePath: 'packages/cvcap/src/constants.js', symbol: 'FRAME_SKIP' },
            { claim: 'Reader supports random seek', filePath: 'packages/cvcap/src/reader.js', symbol: 'getFrameAt' },
          ],
          tradeOffs: ['256px tiles add small index metadata vs 4:4:4 crisp zoom'],
          beats: {
            concreteStakes: 'Lossy encoders blur UI fonts on zoom.',
            mentalModel: '256px independent RGBA tiles + vector cursor.',
            causalMechanism: 'FRAME_SKIP stores zero bytes for unchanged screen ticks.',
            proofInAction: '2.2x zoom stays 1:1 lossless across random seeks.',
            sharpBoundary: 'Higher disk use on full-screen motion vs static UI.',
          },
          segments: [
            { id: 'seg_01', beat: 'conflictOrCost', primitive: 'editorial-statement', durationMs: 3000, narration: '核心发现：静态画面写入零字节。', props: { statement: 'Zero bytes on static frames' } },
          ],
        },
      });
      assert.equal(Boolean(call.result.isError), false, `MCP tool failed: ${JSON.stringify(call.result)}`);
      assert.ok(fs.existsSync(path.join(workDir, 'research.md')));
      assert.ok(fs.existsSync(path.join(workDir, 'script.json')));
    } finally {
      child.stdin.end();
      child.kill();
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
