import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { exportSrt } from '../captions/captions.js';
import { generateReviewPlayer } from '../review-player/index.mjs';
import { mixMasterAudio } from './audio-mixer.mjs';
import { launchBrowser } from './browser.mjs';
import { resolveEncoder, videoCodecArgs } from './hw-encoder.mjs';
import { defaultFfmpegBinary } from './media.mjs';
import { startStageHost } from './stage-host.mjs';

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
  palette = 'editorial-warm',
  aspectRatio = null,
  resolution = '1080p',
  fps = 60,
  outputDir = null,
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

      if (boundCvcap && fs.existsSync(path.resolve(String(boundCvcap)))) {
        const mountId = seg.id;
        cvcapMounts[mountId] = path.resolve(String(boundCvcap));
        props.cvcapUrl = `/cvcap/${mountId}`;
      } else {
        const boundImg = props.imagePath
          || webCaptures[seg.id]?.imagePath
          || webCaptures[shotId]?.imagePath
          || null;
        if (boundImg && fs.existsSync(path.resolve(String(boundImg)))) {
          const assetKey = `${seg.id}${path.extname(boundImg) || '.png'}`;
          assetMounts[assetKey] = path.resolve(String(boundImg));
          props.imageUrl = `/assets/${assetKey}`;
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
 * Renders the single-pass Master MP4 directly from Chromium stage frames piped
 * over stdin into FFmpeg, alongside `captions.srt` and `review.html` (zero intermediate MP4s).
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
  encoder = 'auto',
  crf = null,
  ffmpeg = defaultFfmpegBinary(),
  onProgress = null,
  signal = null,
} = {}) {
  let timeline = inputTimeline;
  if (!timeline && timelinePath) {
    timeline = JSON.parse(fs.readFileSync(path.resolve(timelinePath), 'utf8'));
  }
  if (!timeline || !Array.isArray(timeline.segments) || timeline.segments.length === 0) {
    throw new Error('render_master requires a composed timeline.');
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
  const audioRes = await mixMasterAudio({
    voiceovers: renderTimeline.voiceovers || [],
    totalDurationMs: renderTimeline.totalDurationMs,
    transitions,
    scorePreset,
    outputWavPath: audioPath,
    ffmpeg,
  });

  // 2. Write captions.srt & Web Review Player (`review.html`)
  const srtPath = path.join(outDir, 'captions.srt');
  fs.writeFileSync(srtPath, exportSrt(renderTimeline.captions || []), 'utf8');

  const reviewPath = generateReviewPlayer({
    outputPath: path.join(outDir, 'review.html'),
    videoFile: `./${path.basename(absOut)}`,
    timeline: renderTimeline,
    title: renderTimeline.title || 'ClickMotion Production',
  });

  // 3. Boot ONE Chromium stage & ONE FFmpeg process for true single-pass encoding
  const host = await startStageHost({
    cvcapMounts: renderTimeline.cvcapMounts || {},
    assetMounts: renderTimeline.assetMounts || {},
  });
  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: dims.width, height: dims.height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  const resolvedEncoder = resolveEncoder({ preferred: encoder, ffmpeg });
  const targetCrf = crf ?? (mode === 'preview' ? 23 : 18);
  const preset = mode === 'preview' ? 'veryfast' : 'medium';
  const totalFrames = Math.max(1, Math.ceil((renderTimeline.totalDurationMs / 1000) * targetFps));

  const ffArgs = [
    '-v', 'error', '-y',
    '-f', 'image2pipe', '-vcodec', 'png', '-framerate', String(targetFps), '-i', 'pipe:0',
    '-i', audioRes.wavPath,
    '-map', '0:v:0', '-map', '1:a:0',
    ...videoCodecArgs(resolvedEncoder, { crf: targetCrf, preset, fps: targetFps }),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-shortest',
    absOut,
  ];

  const ff = spawn(ffmpeg, ffArgs, { windowsHide: true, ...(signal ? { signal } : {}) });
  const ffStderr = [];
  ff.stderr.on('data', (d) => {
    if (ffStderr.length < 32) ffStderr.push(d);
  });
  let ffError = null;
  ff.on('error', (err) => { ffError = err; });
  ff.stdin.on('error', (err) => { ffError = err; });

  const ffDone = new Promise((resolve, reject) => {
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${Buffer.concat(ffStderr).toString('utf8')}`));
    });
  });

  try {
    await page.goto(host.stageUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__CLICKMOTION_READY__ === true);
    await page.evaluate((tl) => window.__CLICKMOTION_STAGE__.init(tl), renderTimeline);

    for (let f = 0; f < totalFrames; f += 1) {
      if (ffError) throw ffError;
      if (signal?.aborted) throw new Error('Render aborted.');

      const tMs = Math.min(renderTimeline.totalDurationMs, Math.round((f / targetFps) * 1000));
      await page.evaluate((ms) => window.__CLICKMOTION_STAGE__.seek(ms), tMs);
      const png = await page.screenshot({ type: 'png', animations: 'disabled' });
      const writable = ff.stdin.write(png);
      if (!writable) {
        await once(ff.stdin, 'drain');
      }
      if (typeof onProgress === 'function' && (f % targetFps === 0 || f === totalFrames - 1)) {
        onProgress({ frame: f + 1, frameCount: totalFrames });
      }
    }

    ff.stdin.end();
    await ffDone;

    return {
      outputPath: absOut,
      srtPath,
      reviewPath,
      audioPath: audioRes.wavPath,
      frameCount: totalFrames,
      durationMs: renderTimeline.totalDurationMs,
      width: dims.width,
      height: dims.height,
      fps: targetFps,
      encoder: resolvedEncoder,
      mode,
    };
  } catch (err) {
    try { ff.kill('SIGKILL'); } catch { /* ignore */ }
    throw err;
  } finally {
    await context.close();
    await browser.close();
    await host.close();
  }
}
