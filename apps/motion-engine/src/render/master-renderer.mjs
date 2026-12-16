import fs from 'node:fs';
import path from 'node:path';
import { exportSrt } from '../captions/captions.js';
import { generateReviewPlayer } from '../review-player/index.mjs';
import { renderAudio } from './audio-cache.mjs';
import { launchBrowser } from './browser.mjs';
import { renderVideo, validateMaxWorkers } from './video-renderer.mjs';
import { resolveEncoder } from './hw-encoder.mjs';
import { defaultFfmpegBinary } from './media.mjs';
import { startStageHost } from './stage-host.mjs';
import { validateDataScene } from '../primitives/data-stage.js';
import { grainOpacity } from './film-grain.js';
import { evaluatePrivacyDeliveryGate } from '../script/timeline-revision.mjs';

function auditCvcapMountPrivacy(cvcapDir) {
  const editPath = path.join(path.resolve(String(cvcapDir)), 'edit.json');
  if (!fs.existsSync(editPath)) {
    return { unbakedMasks: 0, unbakedCuts: 0, unbakedPortraitRemoval: false };
  }
  const edit = JSON.parse(fs.readFileSync(editPath, 'utf8'));
  const unbakedMasks = Array.isArray(edit?.redactions) ? edit.redactions.length : 0;
  const unbakedCuts = Array.isArray(edit?.cuts) ? edit.cuts.length : 0;
  const bgMode = edit?.cameraPip?.backgroundMode;
  const unbakedPortraitRemoval = Boolean(bgMode && bgMode !== 'none');
  return { unbakedMasks, unbakedCuts, unbakedPortraitRemoval };
}

export function resolveCanvasDimensions(aspectRatio = '16:9', resolution = '1080p') {
  const res = String(resolution || '1080p').toLowerCase();
  const base = res === '4k' ? 2160 : res === '720p' ? 720 : 1080;
  if (aspectRatio === '9:16') {
    const w = base;
    const h = Math.round((w * 16) / 9);
    return { width: w + (w % 2), height: h + (h % 2) };
  }
  if (aspectRatio === '1:1') {
    return { width: base + (base % 2), height: base + (base % 2) };
  }
  const h = base;
  const w = Math.round((h * 16) / 9);
  return { width: w + (w % 2), height: h + (h % 2) };
}

/**
 * Composes `script.json` + `.cvcap` packages + web captures + voice alignment
 * into a single continuous `timeline.json`.
 */
export function composeTimeline({
  script,
  cvcapPaths = {},
  webCaptures = {},
  voiceResult = null,
  palette = 'obsidian-amber',
  filmGrain = 0,
  aspectRatio = null,
  resolution = '1080p',
  fps = 60,
  outputDir = null,
  baseDir = null,
} = {}) {
  const sourceScript = voiceResult?.updatedScript || script;
  if (!sourceScript || !Array.isArray(sourceScript.segments) || sourceScript.segments.length === 0) {
    throw new Error('compose_scenes requires a valid script with at least 1 segment.');
  }

  const ratio = aspectRatio || sourceScript.aspectRatio || '16:9';
  const { width, height } = resolveCanvasDimensions(ratio, resolution);
  const safeFps = Math.max(1, Math.min(120, Math.round(Number(fps) || 60)));

  const cvcapMounts = {};
  const assetMounts = {};
  const composedSegments = [];
  let cursorMs = 0;

  for (const seg of sourceScript.segments) {
    validateDataScene(seg);
    const durationMs = Math.max(800, Math.round(Number(seg.durationMs) || 3500));
    const startMs = cursorMs;
    const endMs = startMs + durationMs;
    const props = { ...(seg.props || {}) };

    if (seg.primitive === 'cvcap-stage') {
      const shotId = seg.desktopShot?.shotId || seg.webCapture?.shotId || seg.id;
      const boundCvcap = cvcapPaths[seg.id]
        || cvcapPaths[shotId]
        || seg.desktopShot?.cvcapPath
        || webCaptures[seg.id]?.cvcapDir
        || webCaptures[shotId]?.cvcapDir
        || null;

      const resolvePath = (p) => {
        const s = String(p);
        return path.isAbsolute(s) ? s : (baseDir ? path.resolve(baseDir, s) : path.resolve(s));
      };
      const resolvedCvcap = boundCvcap ? resolvePath(boundCvcap) : null;

      if (resolvedCvcap && fs.existsSync(resolvedCvcap)) {
        const mountId = seg.id;
        cvcapMounts[mountId] = resolvedCvcap;
        props.cvcapUrl = `/cvcap/${mountId}`;
      } else {
        const boundImg = props.imagePath
          || webCaptures[seg.id]?.imagePath
          || webCaptures[shotId]?.imagePath
          || null;
        const resolvedImg = boundImg ? resolvePath(boundImg) : null;
        if (resolvedImg && fs.existsSync(resolvedImg)) {
          const assetKey = `${seg.id}${path.extname(resolvedImg) || '.png'}`;
          assetMounts[assetKey] = resolvedImg;
          props.imageUrl = `/assets/${assetKey}`;
        } else if (resolvedCvcap) {
          throw new Error(`Missing cvcap media for segment "${seg.id}": ${resolvedCvcap}`);
        }
      }

      if (!props.focusBbox) {
        const target = webCaptures[seg.id]?.targets?.[0] || webCaptures[shotId]?.targets?.[0];
        if (target?.bbox) props.focusBbox = target.bbox;
      }
    }

    composedSegments.push({
      ...seg,
      startMs,
      durationMs,
      endMs,
      props,
    });
    cursorMs = endMs;
  }

  const timeline = {
    schema: 'clickmotion.timeline/1',
    projectId: sourceScript.projectId || 'proj_motion',
    title: sourceScript.title || 'ClickMotion Video',
    palette,
    filmGrain: grainOpacity(filmGrain),
    aspectRatio: ratio,
    resolution,
    width,
    height,
    fps: safeFps,
    totalDurationMs: cursorMs,
    captionStyle: sourceScript.captionStyle || 'editorial-serif',
    segments: composedSegments,
    captions: voiceResult?.captions || [],
    voiceovers: voiceResult?.voiceovers || [],
    cvcapMounts,
    assetMounts,
  };

  let timelinePath = null;
  if (outputDir) {
    const out = path.resolve(outputDir);
    fs.mkdirSync(out, { recursive: true });
    timelinePath = path.join(out, 'timeline.json');
    fs.writeFileSync(timelinePath, JSON.stringify(timeline, null, 2), 'utf8');
  }

  return { timeline, timelinePath };
}

/**
 * Renders deterministic snapshots at specific timestamps for visual & safe-zone QA.
 */
export async function captureStageFrames({ timeline, timestampsMs = [0] } = {}) {
  const host = await startStageHost({
    cvcapMounts: timeline.cvcapMounts || {},
    assetMounts: timeline.assetMounts || {},
  });
  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: timeline.width, height: timeline.height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  const pageErrors = [];
  const failedUrls = [];
  page.on('pageerror', (err) => pageErrors.push(err?.message || String(err)));
  page.on('response', (res) => {
    if (res.status() >= 400) failedUrls.push({ url: res.url(), status: res.status() });
  });

  try {
    await page.goto(host.stageUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__CLICKMOTION_READY__ === true);
    await page.evaluate((tl) => window.__CLICKMOTION_STAGE__.init(tl), timeline);

    const frames = [];
    for (const tMs of timestampsMs) {
      await page.evaluate((ms) => window.__CLICKMOTION_STAGE__.seek(ms), tMs);
      const captionRect = await page.evaluate(() => {
        const el = document.querySelector('.caption-cue');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, left: r.left, width: r.width, height: r.height, bottom: r.bottom };
      });
      const png = await page.screenshot({ type: 'png', animations: 'disabled' });
      frames.push({ tMs, png, captionRect });
    }
    return { frames, pageErrors, failedUrls };
  } finally {
    await context.close();
    await browser.close();
    await host.close();
  }
}

/**
 * Render cached shots or a single stream, then deliver MP4, SRT and review HTML.
 */
export async function renderMaster({
  timeline: inputTimeline = null,
  timelinePath = null,
  workspaceDir = null,
  outputPath = null,
  mode = 'master',
  resolution = null,
  fps = null,
  scorePreset = 'editorial-minimal',
  targetLufs = -14,
  encoder = 'auto',
  renderQuality = 'jpeg',
  frameDriver,
  segmentCache = process.env.CLICKMOTION_SEG_CACHE !== '0',
  crf = null,
  ffmpeg = defaultFfmpegBinary(),
  onProgress = null,
  onFrame,
  maxWorkers,
  signal = null,
} = {}) {
  signal?.throwIfAborted();
  validateMaxWorkers(maxWorkers);
  let timeline = inputTimeline;
  if (!timeline && timelinePath) {
    timeline = JSON.parse(fs.readFileSync(path.resolve(timelinePath), 'utf8'));
  }
  if (!timeline || !Array.isArray(timeline.segments) || timeline.segments.length === 0) {
    throw new Error('render_master requires a composed timeline.');
  }

  if (timeline.geometryAudit?.ok === false) {
    throw new Error('Geometry audit failed. Correct the reported layout errors and run compose_scenes again.');
  }

  for (const [mountId, cvcapDir] of Object.entries(timeline.cvcapMounts || {})) {
    const privacyAudit = auditCvcapMountPrivacy(cvcapDir);
    const gate = evaluatePrivacyDeliveryGate({ deliveryTier: 'viewer-mp4', privacyAudit });
    if (!gate.allowed) {
      throw new Error(
        `PRIVACY_DELIVERY_BLOCKED: Cannot render cvcap mount "${mountId}" with unbaked privacy edits (${gate.reasons.join(' ')}).`,
      );
    }
  }

  const outDir = path.resolve(
    workspaceDir || (outputPath ? path.dirname(path.resolve(outputPath)) : path.dirname(path.resolve(timelinePath || 'timeline.json'))),
  );
  fs.mkdirSync(outDir, { recursive: true });

  const targetFps = Math.max(1, Math.min(120, Math.round(Number(fps || timeline.fps || 60))));
  const targetRes = resolution || timeline.resolution || '1080p';
  const dims = (resolution || resolution === timeline.resolution)
    ? resolveCanvasDimensions(timeline.aspectRatio || '16:9', targetRes)
    : { width: timeline.width || 1920, height: timeline.height || 1080 };

  const renderTimeline = { ...timeline, width: dims.width, height: dims.height, fps: targetFps, resolution: targetRes };
  const absOut = path.resolve(outputPath || path.join(outDir, mode === 'preview' ? 'preview.mp4' : 'master.mp4'));
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  // 1. Mix 48kHz stereo WAV audio bed + voiceovers + transition SFX
  const transitions = renderTimeline.segments
    .slice(1)
    .filter((s) => s.carryOver?.mechanism)
    .map((s) => ({ atMs: s.startMs, mechanism: s.carryOver.mechanism }));

  const audioPath = path.join(outDir, 'audio', 'master.wav');
  const audioRes = await renderAudio({
    voiceovers: renderTimeline.voiceovers || [],
    totalDurationMs: renderTimeline.totalDurationMs,
    transitions,
    scorePreset,
    outputWavPath: audioPath, targetLufs, signal,
    ffmpeg,
  }, segmentCache && path.join(outDir, '.clickmotion-cache'));

  // 2. Write captions.srt & Web Review Player (`review.html`)
  const srtPath = path.join(outDir, 'captions.srt');
  fs.writeFileSync(srtPath, exportSrt(renderTimeline.captions || []), 'utf8');

  const reviewPath = generateReviewPlayer({
    outputPath: path.join(outDir, 'review.html'),
    videoFile: `./${path.basename(absOut)}`,
    timeline: renderTimeline,
    title: renderTimeline.title || 'ClickMotion Production',
  });

  const video = await renderVideo({
    timeline: renderTimeline, outputPath: absOut, outDir, audioPath: audioRes.wavPath,
    encoder: resolveEncoder({ preferred: encoder, ffmpeg }),
    crf: crf ?? (mode === 'preview' ? 23 : 18),
    preset: mode === 'preview' ? 'veryfast' : 'medium',
    cached: segmentCache, lossless: renderQuality === 'lossless' || (!segmentCache &&
      renderTimeline.segments.some((s) => s.renderQuality === 'lossless' || s.props?.renderQuality === 'lossless')),
    ffmpeg, onProgress, onFrame, maxWorkers, signal, frameDriver,
  });
  return {
    outputPath: absOut, srtPath, reviewPath, audioPath: audioRes.wavPath,
    audioCacheHit: audioRes.cacheHit,
    loudness: audioRes.loudness, durationMs: renderTimeline.totalDurationMs, ...dims, fps: targetFps, mode, ...video,
  };
}
