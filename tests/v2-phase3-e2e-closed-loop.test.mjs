import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CvcapWriter,
  parseShotlistDeepLink,
  validateCvcap,
  validateShotlist,
} from '../packages/cvcap/index.js';
import { parseSubtitles } from '../apps/motion-engine/src/captions/captions.js';
import { probeMedia } from '../apps/motion-engine/src/render/media.mjs';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';

const REPO_ROOT = process.cwd();

function makeGradientUiFrame(width, height, accentRGB, boxXNorm) {
  const rgba = new Uint8Array(width * height * 4);
  const bx0 = Math.round(width * boxXNorm);
  const bx1 = Math.round(width * (boxXNorm + 0.18));
  const by0 = Math.round(height * 0.36);
  const by1 = Math.round(height * 0.52);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      let r = 16;
      let g = 20;
      let b = 27;
      if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) {
        r = accentRGB[0];
        g = accentRGB[1];
        b = accentRGB[2];
        if (x === bx0 || x === bx1 || y === by0 || y === by1) {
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

function collectMp4Files(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...collectMp4Files(full));
    else if (/\.mp4$/i.test(entry.name)) found.push(full);
  }
  return found;
}

test('Phase 3 Closed-Loop Dual-Project E2E: Research -> Shotlist -> ClickCapture .cvcap -> CaptureWeb -> Voice -> Single-Pass Master MP4', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-v2-e2e-'));
  try {
    // 1. MCP tool: research_and_script (Depth-First pipeline mining real packages/cvcap repo evidence)
    const researchCall = await handleToolCall('research_and_script', {
      workspaceDir: workDir,
      projectId: 'proj_v2_e2e',
      title: 'CVCap Decoupled Pipeline',
      targetPath: path.join(REPO_ROOT, 'packages/cvcap'),
      topic: 'CVCap Decoupled Architecture',
      aspectRatio: '16:9',
      captionStyle: 'editorial-serif',
      nonObviousInsight: 'Decoupling cursor vector trajectories from 256px RGBA tile streams gives crisp 2.2x zoom and zero-byte static frames.',
      hardProofs: [
        { claim: 'CvcapWriter encodes dirty 256px tiles and skips static ticks with 0 bytes', filePath: 'packages/cvcap/src/writer.js', symbol: 'CvcapWriter' },
        { claim: 'Supports lossless QOI and VP8L codecs with random-access frames.idx', filePath: 'packages/cvcap/src/constants.js', symbol: 'FRAME_SKIP' },
      ],
      tradeOffs: [
        'Storing uncompressed or lossless tile chunks trades temporary capture disk space for zero chroma blur at 2.2x zoom',
      ],
      beats: {
        concreteStakes: 'H.264 4:2:0 blurs crisp desktop text on 2.2x macro zoom.',
        mentalModel: 'Capture pixels into .cvcap lossless tile streams and cursor vectors separately.',
        causalMechanism: 'CvcapWriter writes 0-byte FRAME_SKIP on unchanged frames while cursor.jsonl records 120Hz vectors.',
        proofInAction: '3 recorded shots + web DOM snapshot compose into a single continuous Chromium timeline.',
        sharpBoundary: 'Built for desktop & UI tutorials rather than full-screen live camera streams.',
      },
      segments: [
        {
          id: 'seg_01_intro',
          beat: 'concreteStakes',
          primitive: 'editorial-statement',
          durationMs: 1200,
          narration: '解耦架构把像素与鼠标分开存储 [cue:split]。',
          props: { statement: 'Pixels + Cursor decoupled', metricBefore: 'MP4', metricAfter: '.cvcap' },
        },
        {
          id: 'seg_02_shot1',
          beat: 'causalMechanism',
          primitive: 'cvcap-stage',
          sourceKind: 'desktop-capture',
          durationMs: 1300,
          narration: '点击录制按钮后写入无损 **瓦片帧** [cue:s1]。',
          carryOver: { fromSegmentId: 'seg_01_intro', mechanism: 'zoom-dive', anchor: '.cvcap stage' },
          desktopShot: { shotId: 'shot_01_record', title: 'Start capture', appHint: 'ClickCapture', durationTargetSec: 2, steps: ['Click Record'] },
          props: { zoomScale: 2.0 },
        },
        {
          id: 'seg_03_shot2',
          beat: 'causalMechanism',
          primitive: 'cvcap-stage',
          sourceKind: 'desktop-capture',
          durationMs: 1200,
          narration: '光标轨迹单独保存在矢量通道 [cue:s2]。',
          carryOver: { fromSegmentId: 'seg_02_shot1', mechanism: 'camera-pan', anchor: 'cursor vector' },
          desktopShot: { shotId: 'shot_02_inspect', title: 'Inspect cursor overlay', appHint: 'ClickCapture', durationTargetSec: 2, steps: ['Move cursor to center'] },
          props: { zoomScale: 1.8 },
        },
        {
          id: 'seg_04_shot3',
          beat: 'proofInAction',
          primitive: 'cvcap-stage',
          sourceKind: 'desktop-capture',
          durationMs: 1200,
          narration: '按钮高亮时触发局部重绘 [cue:s3]。',
          carryOver: { fromSegmentId: 'seg_03_shot2', mechanism: 'depth-tilt-bridge', anchor: 'dirty tile' },
          desktopShot: { shotId: 'shot_03_export', title: 'Export lossless package', appHint: 'ClickCapture', durationTargetSec: 2, steps: ['Click Export'] },
          props: { zoomScale: 2.2 },
        },
        {
          id: 'seg_05_web',
          beat: 'proofInAction',
          primitive: 'cvcap-stage',
          sourceKind: 'web-capture',
          durationMs: 1100,
          narration: '网页快照同样自动去除隐私内容 [cue:web]。',
          carryOver: { fromSegmentId: 'seg_04_shot3', mechanism: 'trace-continuation', anchor: 'DOM target' },
          webCapture: { shotId: 'web_01_panel' },
          props: { zoomScale: 1.5 },
        },
      ],
    });
    const scriptRes = researchCall.structuredContent;
    assert.ok(fs.existsSync(scriptRes.scriptPath));

    // 2. MCP tool: export_shotlist -> 3 desktop shots + cvcap://shoot deep link
    const shotlistCall = await handleToolCall('export_shotlist', { workspaceDir: workDir });
    const slRes = shotlistCall.structuredContent;
    assert.equal(slRes.shotCount, 3, 'Should export exact 3 desktop shots from script.json');
    assert.ok(slRes.deepLink.startsWith('cvcap://shoot?list='));
    assert.equal(path.resolve(parseShotlistDeepLink(slRes.deepLink).listPath), path.resolve(slRes.shotlistPath));

    // 3. Simulate ClickCapture fulfilling all 3 shots as cursor-free lossless .cvcap packages
    const shotColors = [
      [[217, 119, 87], 0.25],
      [[56, 189, 248], 0.41],
      [[74, 222, 128], 0.56],
    ];
    for (let i = 0; i < slRes.shotlist.shots.length; i += 1) {
      const shot = slRes.shotlist.shots[i];
      const pkgDir = path.join(workDir, 'captures', `${shot.shotId}.cvcap`);
      const [rgb, xNorm] = shotColors[i];
      const writer = new CvcapWriter(pkgDir, {
        id: shot.shotId,
        shotId: shot.shotId,
        source: { mode: 'window', appName: 'ClickCaptureDemo', windowTitle: shot.title, os: 'windows' },
        width: 1280,
        height: 720,
        dpiScale: 1,
        nominalFps: 30,
        encoding: 'cvf-tile-qoi',
        tileSize: 256,
      });
      await writer.writeFrame(0, makeGradientUiFrame(1280, 720, rgb, xNorm));
      await writer.writeFrame(600, makeGradientUiFrame(1280, 720, [250, 204, 21], xNorm));
      writer.pushCursor({ t: 0, nx: 0.2, ny: 0.2, visible: true, shape: 'arrow', down: false });
      writer.pushCursor({ t: 600, nx: xNorm + 0.09, ny: 0.44, visible: true, shape: 'hand', down: true });
      writer.pushEvent({
        t: 600,
        kind: 'click',
        nx: xNorm + 0.09,
        ny: 0.44,
        target: { role: 'Button', name: shot.title, bbox: { x: xNorm, y: 0.36, w: 0.18, h: 0.16 } },
      });
      await writer.finish({ durationMs: 1400, autoZoom: true });
      const vCheck = await validateCvcap(pkgDir);
      assert.equal(vCheck.ok, true, `Simulated ClickCapture shot ${shot.shotId} invalid: ${vCheck.errors.join('; ')}`);

      shot.status = 'recorded';
      shot.cvcapPath = pkgDir;
    }
    fs.writeFileSync(slRes.shotlistPath, JSON.stringify(slRes.shotlist, null, 2), 'utf8');
    const slReCheck = validateShotlist(slRes.shotlist);
    assert.equal(slReCheck.ok, true, `Shotlist after recording invalid: ${slReCheck.errors.join('; ')}`);

    // 4. MCP tool: capture_web for seg_05_web
    const webCall = await handleToolCall('capture_web', {
      workspaceDir: workDir,
      shotId: 'web_01_panel',
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      selectors: ['#action-btn'],
      html: `
        <!DOCTYPE html><html><body style="margin:0;background:#111318;color:#fff;padding:80px;font-family:sans-serif;">
          <h1>Web Stage Fixture</h1>
          <button id="action-btn" style="padding:16px 32px;background:#d97757;color:#fff;border:0;border-radius:8px;">Inspect Timeline</button>
        </body></html>
      `,
    });
    const webRes = webCall.structuredContent;
    assert.ok(fs.existsSync(webRes.cvcapDir));

    // 5. MCP tool: voice_and_captions
    const voiceCall = await handleToolCall('voice_and_captions', {
      workspaceDir: workDir,
      mode: 'tts',
      provider: 'synthetic',
    });
    const voiceRes = voiceCall.structuredContent;
    assert.ok(voiceRes.voiceoverCount >= 5);
    assert.ok(fs.existsSync(voiceRes.srtPath));

    // 6. MCP tool: compose_scenes (auto-reads shotlist.json cvcapPaths + webCaptures)
    const composeCall = await handleToolCall('compose_scenes', {
      workspaceDir: workDir,
      webCaptures: { web_01_panel: webRes },
      resolution: '720p',
      fps: 24,
    });
    const composeRes = composeCall.structuredContent;
    assert.equal(composeRes.width, 1280);
    assert.equal(composeRes.height, 720);
    assert.equal(composeRes.fps, 24);

    // 7. MCP tool: render_master (SINGLE-PASS H.264/AAC MP4)
    const renderCall = await handleToolCall('render_master', {
      workspaceDir: workDir,
      mode: 'master',
      resolution: '720p',
      fps: 24,
      crf: 23,
      segmentCache: false,
    });
    const renderRes = renderCall.structuredContent;
    assert.ok(fs.existsSync(renderRes.outputPath), 'master.mp4 missing');
    assert.ok(fs.existsSync(renderRes.srtPath), 'captions.srt missing');
    assert.ok(fs.existsSync(renderRes.reviewPath), 'review.html missing');

    // Verify ONLY master.mp4 exists — zero intermediate MP4 chunks!
    const allMp4s = collectMp4Files(workDir);
    assert.equal(allMp4s.length, 1, `Expected strictly 1 single-pass MP4, found ${allMp4s.join(', ')}`);

    // Verify master.mp4 streams & duration via ffprobe
    const probed = await probeMedia(renderRes.outputPath);
    const vStream = probed.streams.find((s) => s.codec_type === 'video');
    const aStream = probed.streams.find((s) => s.codec_type === 'audio');
    assert.ok(vStream && vStream.codec_name === 'h264', `Expected H.264 video stream, got ${vStream?.codec_name}`);
    assert.equal(vStream.width, 1280);
    assert.equal(vStream.height, 720);
    assert.ok(aStream && aStream.codec_name === 'aac', `Expected AAC audio stream, got ${aStream?.codec_name}`);
    assert.ok(probed.durationMs >= 4000, `Expected >=4000ms playable duration, got ${probed.durationMs}ms`);

    // Verify captions.srt parses cleanly
    const srtText = fs.readFileSync(renderRes.srtPath, 'utf8');
    const parsedSubs = parseSubtitles(srtText);
    assert.ok(parsedSubs.length >= 4, `Expected >=4 SRT cues, got ${parsedSubs.length}`);

    // Verify review.html stays strictly lightweight
    const reviewHtml = fs.readFileSync(renderRes.reviewPath, 'utf8');
    assert.ok(reviewHtml.includes('Copy Revision Brief') && reviewHtml.includes('./master.mp4'));
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
