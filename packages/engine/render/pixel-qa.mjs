/**
 * ClickVideo v11 Delivered MP4 True-Pixel & Critic Audit Suite.
 *
 * Inspects rendered MP4 pixels directly (never trusting canvas/code assumptions):
 *  - `hook_sheet.png`: 0-3s feed readability frames (0.0s .. 3.0s)
 *  - `phone_360_sheet.png`: 360px-wide mobile legibility samples strictly inside each scene
 *  - Frame artifact scan: blank frame 0, unexpected black frames, single-frame flashes,
 *    and unplanned freezes outside declared `designedHolds`
 *  - `critic_pack.json`: clean-context review manifest for independent visual judgment
 */

import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildTimeline } from '../../core/motion-engine.js';
import { outputTimeForSource } from '../../core/time-edits.js';
import { atomicWrite, resolveProjectAsset } from '../workspace.mjs';
import { defaultFfmpegBinary, probeMedia, runMediaCommand } from './media.mjs';

const requireEngine = createRequire(new URL('../package.json', import.meta.url));
const { createCanvas, loadImage } = requireEngine('@napi-rs/canvas');

function frameStatsRgba(rgba, offset, width, height) {
  const pxCount = width * height;
  if (!pxCount) return { meanLuma: 0, activeRatio: 0 };
  const corners = [0, (width - 1) * 4, ((height - 1) * width) * 4, (pxCount - 1) * 4];
  let br = 0; let bg = 0; let bb = 0;
  for (const idx of corners) {
    br += rgba[offset + idx];
    bg += rgba[offset + idx + 1];
    bb += rgba[offset + idx + 2];
  }
  br /= 4; bg /= 4; bb /= 4;

  let lumaSum = 0;
  let active = 0;
  for (let i = 0; i < pxCount; i += 1) {
    const o = offset + i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    lumaSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb) > 28) active += 1;
  }
  return {
    meanLuma: lumaSum / pxCount,
    activeRatio: active / pxCount,
  };
}

function frameMaeRgba(rgba, offsetA, offsetB, byteLen) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < byteLen; i += 4) {
    sum += (
      Math.abs(rgba[offsetA + i] - rgba[offsetB + i])
      + Math.abs(rgba[offsetA + i + 1] - rgba[offsetB + i + 1])
      + Math.abs(rgba[offsetA + i + 2] - rgba[offsetB + i + 2])
    ) / (3 * 255);
    count += 1;
  }
  return count ? sum / count : 0;
}

async function extractPngAt(mp4Path, sec, { ffmpeg, signal }) {
  const safeSec = Math.max(0, Number(sec) || 0).toFixed(3);
  const { stdout } = await runMediaCommand(
    ffmpeg,
    ['-v', 'error', '-ss', safeSec, '-i', mp4Path, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'],
    { signal, timeoutMs: 30000, maxBytes: 24 * 1024 * 1024 },
  );
  if (!stdout.length) throw new Error(`Failed to extract frame at ${safeSec}s from rendered MP4.`);
  return stdout;
}

async function composeTileSheet(tiles, { tileW, cols = 3, title, footer, outPath }) {
  const decoded = await Promise.all(tiles.map(async (item) => ({
    ...item,
    img: await loadImage(item.bytes),
  })));
  const firstImg = decoded[0]?.img;
  const aspect = firstImg && firstImg.width > 0 ? (firstImg.height / firstImg.width) : (9 / 16);
  const cellW = Math.max(160, Math.round(tileW));
  const cellH = Math.max(90, Math.round(cellW * aspect));
  const useCols = Math.min(cols, Math.max(1, decoded.length));
  const rows = Math.max(1, Math.ceil(decoded.length / useCols));
  const pad = 16;
  const headerH = 48;
  const footerH = 40;
  const sheetW = pad + useCols * (cellW + pad);
  const sheetH = headerH + pad + rows * (cellH + pad) + footerH;

  const canvas = createCanvas(sheetW, sheetH);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0F1412';
  ctx.fillRect(0, 0, sheetW, sheetH);

  ctx.fillStyle = '#19221F';
  ctx.fillRect(0, 0, sheetW, headerH);
  ctx.fillStyle = '#FBF9F2';
  ctx.font = 'bold 17px sans-serif';
  ctx.fillText(title, 16, 30);

  for (let i = 0; i < decoded.length; i += 1) {
    const item = decoded[i];
    const col = i % useCols;
    const row = Math.floor(i / useCols);
    const x = pad + col * (cellW + pad);
    const y = headerH + pad + row * (cellH + pad);
    ctx.drawImage(item.img, x, y, cellW, cellH);

    ctx.strokeStyle = item.flag ? '#E05A47' : '#2E3D37';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, cellW, cellH);

    ctx.fillStyle = 'rgba(15, 20, 18, 0.84)';
    ctx.fillRect(x, y, cellW, 24);
    ctx.fillStyle = item.flag ? '#FCA5A5' : '#E8F0EC';
    ctx.font = 'bold 12px monospace';
    ctx.fillText(String(item.label || `#${i + 1}`).slice(0, 44), x + 8, y + 16);
  }

  ctx.fillStyle = '#151B18';
  ctx.fillRect(0, sheetH - footerH, sheetW, footerH);
  ctx.fillStyle = '#CBD5E1';
  ctx.font = '13px sans-serif';
  ctx.fillText(footer.slice(0, 140), 16, sheetH - 14);

  const bytes = canvas.toBuffer('image/png');
  atomicWrite(outPath, bytes);
  return { path: outPath, bytes };
}

function collectProjectHoldWindows(project, timeline) {
  const windows = [];
  if (!project || !timeline) return windows;
  const blocks = project.script?.blocks || [];
  for (const sc of timeline.scenes || []) {
    const outStart = outputTimeForSource(sc.startMs, timeline.cuts);
    const outEnd = outputTimeForSource(sc.endMs, timeline.cuts);
    if (sc.props?.shot?.designedHold === true) {
      windows.push({ startMs: outStart, endMs: outEnd });
    }
    for (const h of [...(sc.props?.shot?.designedHolds || []), ...(sc.designedHolds || [])]) {
      if (h && Number.isFinite(Number(h.startMs)) && Number.isFinite(Number(h.endMs))) {
        windows.push({ startMs: outStart + Number(h.startMs), endMs: outStart + Number(h.endMs) });
      }
    }
    for (const blk of blocks) {
      if (blk.sceneId !== sc.id) continue;
      for (const h of blk.designedHolds || []) {
        windows.push({ startMs: outStart + Number(h.startMs), endMs: outStart + Number(h.endMs) });
      }
      if (Number(blk.breathAfterMs) > 0 && outEnd - outStart > Number(blk.breathAfterMs)) {
        windows.push({ startMs: outEnd - Number(blk.breathAfterMs), endMs: outEnd });
      }
    }
  }
  return windows;
}

/**
 * Inspects rendered MP4 pixel frames for opening hook legibility, 360px phone readability,
 * black frames, single-frame flash spikes, and unplanned freeze spans.
 */
export async function runDeliveredVideoQa(mp4Path, { project = null, outputDir = null, ffmpeg: ffBin = null, signal } = {}) {
  const absMp4 = resolve(mp4Path);
  if (!existsSync(absMp4)) throw new Error(`Rendered MP4 not found: ${absMp4}`);
  const ffmpeg = ffBin || defaultFfmpegBinary();
  const probed = await probeMedia(absMp4, { ffmpeg, signal });
  const vStream = probed.streams.find((s) => s.codec_type === 'video');
  if (!vStream) throw new Error('Delivered MP4 does not contain a video stream.');

  const durationSec = probed.durationMs / 1000;
  const srcW = Number(vStream.width) || 1920;
  const srcH = Number(vStream.height) || 1080;
  const [fpsNum, fpsDen] = String(vStream.r_frame_rate || '30/1').split('/').map(Number);
  const fps = (fpsNum > 0 && fpsDen > 0) ? (fpsNum / fpsDen) : 30;
  const outDir = outputDir
    ? resolve(outputDir)
    : (project?.projectDir ? resolveProjectAsset(project.projectDir, 'qa/delivered') : join(resolve(absMp4, '..'), 'qa'));
  mkdirSync(outDir, { recursive: true });

  // 1. Hook contact sheet (0s..3s muted feed visibility)
  const maxSeek = Math.max(0.02, durationSec - 0.05);
  const hookTimes = [0, 0.5, 1.0, 1.5, 2.2, 3.0]
    .filter((t) => t <= maxSeek || t === 0)
    .map((t) => Math.min(maxSeek, t));
  if (hookTimes.length < 3) {
    for (const frac of [0.25, 0.55, 0.85]) hookTimes.push(Math.min(maxSeek, durationSec * frac));
  }
  const uniqHook = [...new Set(hookTimes.map((t) => Number(t.toFixed(2))))].sort((a, b) => a - b);
  const hookTiles = [];
  for (const sec of uniqHook) {
    const bytes = await extractPngAt(absMp4, sec, { ffmpeg, signal });
    hookTiles.push({ sec, label: `t=${sec.toFixed(2)}s`, bytes, flag: false });
  }
  const hookSheetPath = join(outDir, 'hook_sheet.png');

  // 2. 360px Phone-scale interior-of-scene contact sheet & clean critic manifest
  const timeline = project ? buildTimeline(project) : null;
  const phoneSampleTimes = [];
  const criticScenes = [];
  if (timeline?.scenes?.length) {
    const blocks = project.script?.blocks || [];
    for (const sc of timeline.scenes) {
      const startMs = outputTimeForSource(sc.startMs, timeline.cuts);
      const endMs = outputTimeForSource(sc.endMs, timeline.cuts);
      if (endMs <= startMs) continue;
      const sampleSec = Math.min(maxSeek, (startMs + Math.min(350, (endMs - startMs) * 0.25)) / 1000);
      phoneSampleTimes.push({ sec: sampleSec, label: `${sc.props?.shotId || sc.id} @ ${sampleSec.toFixed(1)}s` });
      const blk = blocks.find((b) => b.sceneId === sc.id);
      criticScenes.push({
        sceneId: sc.id,
        shotId: sc.props?.shotId || null,
        sampleSec: Math.round(sampleSec * 100) / 100,
        question: blk?.question || null,
        visualAnchor: blk?.visualAnchor || null,
      });
    }
  } else {
    const count = Math.min(6, Math.max(3, Math.round(durationSec / 2) || 4));
    for (let i = 0; i < count; i += 1) {
      const sec = Math.min(maxSeek, ((i + 0.3) / count) * durationSec);
      phoneSampleTimes.push({ sec, label: `#${i + 1} @ ${sec.toFixed(1)}s` });
      criticScenes.push({ sceneId: `seg_${i}`, sampleSec: Math.round(sec * 100) / 100 });
    }
  }

  const phoneTiles = [];
  for (const item of phoneSampleTimes) {
    const bytes = await extractPngAt(absMp4, item.sec, { ffmpeg, signal });
    phoneTiles.push({ ...item, bytes, flag: false });
  }
  const phoneSheetPath = join(outDir, 'phone_360_sheet.png');

  // 3. Fast bulk RGBA scan across the delivered video
  const scanW = 160;
  const scanH = Math.max(46, Math.round((scanW * srcH) / srcW / 2) * 2);
  const estTotalFrames = Math.max(1, Math.round(durationSec * fps));
  const sampleFps = estTotalFrames <= 150 ? fps : Math.min(fps, Math.max(1, 90 / durationSec));
  const vf = estTotalFrames <= 150
    ? `scale=${scanW}:${scanH}:flags=area`
    : `fps=${sampleFps.toFixed(4)},scale=${scanW}:${scanH}:flags=area`;
  const { stdout: rawRgba } = await runMediaCommand(
    ffmpeg,
    ['-v', 'error', '-i', absMp4, '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
    { signal, timeoutMs: 60000, maxBytes: 96 * 1024 * 1024 },
  );

  const frameBytes = scanW * scanH * 4;
  const numFrames = Math.floor(rawRgba.length / frameBytes);
  const dtMs = (1000 / sampleFps);
  const holdWindows = collectProjectHoldWindows(project, timeline);
  const isInsideHold = (tMs) => holdWindows.some((h) => tMs >= h.startMs && tMs <= h.endMs);

  let frame0ActiveRatio = 1;
  let frame0MeanLuma = 255;
  const blackFrames = [];
  const flashFrames = [];
  const unplannedFreezes = [];
  const maes = [null];
  const lumas = [];

  for (let i = 0; i < numFrames; i += 1) {
    const off = i * frameBytes;
    const stats = frameStatsRgba(rawRgba, off, scanW, scanH);
    lumas.push(stats.meanLuma);
    if (i === 0) {
      frame0ActiveRatio = Math.round(stats.activeRatio * 10000) / 10000;
      frame0MeanLuma = Math.round(stats.meanLuma * 10) / 10;
    }
    if (stats.meanLuma < 8) {
      blackFrames.push({ frameIndex: i, timeMs: Math.round(i * dtMs), meanLuma: Math.round(stats.meanLuma * 10) / 10 });
    }
    if (i > 0) {
      maes.push(frameMaeRgba(rawRgba, (i - 1) * frameBytes, off, frameBytes));
    }
  }

  for (let i = 1; i < numFrames - 1; i += 1) {
    const prevMae = maes[i];
    const nextMae = maes[i + 1];
    const skipMae = frameMaeRgba(rawRgba, (i - 1) * frameBytes, (i + 1) * frameBytes, frameBytes);
    if (prevMae > 0.18 && nextMae > 0.18 && skipMae < 0.06) {
      flashFrames.push({
        frameIndex: i,
        timeMs: Math.round(i * dtMs),
        prevMae: Math.round(prevMae * 1000) / 1000,
        nextMae: Math.round(nextMae * 1000) / 1000,
      });
    }
  }

  let runStartIdx = null;
  for (let i = 1; i < numFrames; i += 1) {
    const tMs = i * dtMs;
    if (maes[i] < 0.0015 && !isInsideHold(tMs)) {
      if (runStartIdx === null) runStartIdx = i - 1;
    } else if (runStartIdx !== null) {
      const spanMs = (i - runStartIdx) * dtMs;
      if (spanMs > 4000) {
        unplannedFreezes.push({
          startMs: Math.round(runStartIdx * dtMs),
          endMs: Math.round(i * dtMs),
          durationMs: Math.round(spanMs),
        });
      }
      runStartIdx = null;
    }
  }
  if (runStartIdx !== null) {
    const spanMs = (numFrames - runStartIdx) * dtMs;
    if (spanMs > 4000) {
      unplannedFreezes.push({
        startMs: Math.round(runStartIdx * dtMs),
        endMs: Math.round(numFrames * dtMs),
        durationMs: Math.round(spanMs),
      });
    }
  }

  const issues = [];
  if (frame0MeanLuma < 8 || frame0ActiveRatio < 0.015) {
    if (hookTiles[0]) hookTiles[0].flag = true;
    issues.push({
      code: 'blank-frame-0',
      severity: 'error',
      message: `Opening frame 0 appears black/blank (luma=${frame0MeanLuma}, activeRatio=${frame0ActiveRatio}).`,
    });
  }
  if (blackFrames.length) {
    issues.push({
      code: 'black-frames',
      severity: 'error',
      message: `Detected ${blackFrames.length} dark/black frame(s), first at ${blackFrames[0].timeMs}ms.`,
      details: blackFrames.slice(0, 5),
    });
  }
  if (flashFrames.length) {
    issues.push({
      code: 'flash-frames',
      severity: 'warn',
      message: `Detected ${flashFrames.length} single-frame flash spike(s), first at ${flashFrames[0].timeMs}ms.`,
      details: flashFrames.slice(0, 5),
    });
  }
  if (unplannedFreezes.length) {
    issues.push({
      code: 'unplanned-freeze',
      severity: 'warn',
      message: `Detected ${unplannedFreezes.length} unplanned frozen stretch(es) > 4s, first at ${unplannedFreezes[0].startMs}ms.`,
      details: unplannedFreezes.slice(0, 5),
    });
  }

  const hookSheet = await composeTileSheet(hookTiles, {
    tileW: 540,
    cols: 3,
    title: `DELIVERED MP4 0-3s HOOK SHEET · ${srcW}x${srcH} @ ${Math.round(fps)}fps · ${durationSec.toFixed(1)}s`,
    footer: `frame0 active ${(frame0ActiveRatio * 100).toFixed(1)}% · luma ${frame0MeanLuma} · black ${blackFrames.length} · flash ${flashFrames.length}`,
    outPath: hookSheetPath,
  });

  const phoneSheet = await composeTileSheet(phoneTiles, {
    tileW: 360,
    cols: 3,
    title: `MOBILE 360px READABILITY SHEET · ${phoneTiles.length} scenes`,
    footer: 'Verify 360px phone legibility without sound: hook, labels, and contrast remain sharp inside each beat.',
    outPath: phoneSheetPath,
  });

  const criticPackPath = join(outDir, 'critic_pack.json');
  const criticPack = {
    schema: 'clickvideo.critic.pack/1',
    mp4Path: absMp4,
    durationSec: Math.round(durationSec * 100) / 100,
    resolution: `${srcW}x${srcH}`,
    hookSheetPath,
    phoneSheetPath,
    promptRubric: [
      '1. Watch 0-3s hookSheet muted: state in one sentence what the video promises and who it is for.',
      '2. Inspect phoneSheet @ 360px width: list any clipped, overlapping, or unreadable text.',
      '3. For each sampled scene, verify without narration text: what object is on screen, what verb occurs, what does the viewer learn?',
    ],
    scenes: criticScenes,
  };
  atomicWrite(criticPackPath, JSON.stringify(criticPack, null, 2));

  return {
    ok: !issues.some((i) => i.severity === 'error'),
    issues,
    metrics: {
      durationSec: Math.round(durationSec * 100) / 100,
      width: srcW,
      height: srcH,
      fps: Math.round(fps * 100) / 100,
      scannedFrames: numFrames,
      frame0ActiveRatio,
      frame0MeanLuma,
      blackFrameCount: blackFrames.length,
      flashFrameCount: flashFrames.length,
      unplannedFreezeCount: unplannedFreezes.length,
    },
    hookSheetPath,
    hookSheetBytes: hookSheet.bytes,
    phoneSheetPath,
    phoneSheetBytes: phoneSheet.bytes,
    criticPackPath,
  };
}
