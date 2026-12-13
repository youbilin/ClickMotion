import { createRequire } from 'node:module';
import { drawReviewMark } from './review-mark.mjs';
import { launchBrowser } from '../browser.mjs';
import { sampleTimelineState } from '../../core/motion-engine.js';
import { spawnVideoEncoder } from './skia-renderer.mjs';

const requireEngine = createRequire(new URL('../package.json', import.meta.url));
const { createCanvas, loadImage } = requireEngine('@napi-rs/canvas');

async function blendPngBuffers(pngBuffers, width, height) {
  const count = pngBuffers.length;
  if (count <= 1) return pngBuffers[0];
  const accum = new Uint32Array(width * height * 4);
  const work = createCanvas(width, height);
  const ctx = work.getContext('2d');
  for (const buf of pngBuffers) {
    const img = await loadImage(buf);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    for (let i = 0; i < data.length; i += 1) {
      accum[i] += data[i];
    }
  }
  const out = ctx.createImageData(width, height);
  for (let i = 0; i < accum.length; i += 1) {
    out.data[i] = Math.round(accum[i] / count);
  }
  ctx.putImageData(out, 0, 0);
  return work.toBuffer('image/png');
}

async function bounded(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} exceeded ${timeoutMs}ms.`)), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Renders a contiguous frame range [startFrame, endFrame) through a headless Chromium
 * page using CDP Page.captureScreenshot and pipes directly into FFmpeg.
 */
export async function renderDomSegment({
  host,
  project,
  timeline,
  safeFrames,
  watermark,
  startFrame,
  endFrame,
  fps,
  width,
  height,
  outputPath,
  audioPath = null,
  encoder = 'libx264',
  preset = 'master',
  ffmpeg = 'ffmpeg',
  segment = false,
  energy = [],
  runtimeMeta = {},
  motionBlurSamples = 1,
  shutterAngle = 180,
  frameTimeoutMs = 2000,
  browserOptions = {},
  signal,
  onFrame,
}) {
  if (signal?.aborted) throw new Error('Render cancelled.');
  const subSamples = Math.max(1, Math.min(8, Math.round(Number(motionBlurSamples) || 1)));
  const safeShutter = Math.max(0, Math.min(360, Number(shutterAngle) || 180));
  const useJpeg = preset === 'draft' && subSamples === 1;
  let browser = null;
  let pipe = null;
  const blockedRequests = [];
  const errors = [];

  const onAbort = () => {
    pipe?.kill();
    browser?.close().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    browser = await launchBrowser({ ...browserOptions, render: true });
    if (signal?.aborted) throw new Error('Render cancelled.');
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: 'block' });
    await context.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(host.baseUrl) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      try { blockedRequests.push(new URL(url).origin); } catch { blockedRequests.push(url); }
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(host.stageUrl, { waitUntil: 'load', timeout: 15000 });
    await bounded(
      page.evaluate((input) => window.__CV_STAGE__.init(input), { project, frames: safeFrames, baseUrl: host.baseUrl, width, height, runtimeMeta }),
      15000,
      'Stage initialization',
    );
    if (watermark) await page.evaluate(drawReviewMark, { label: watermark, width, height });
    const cdp = await context.newCDPSession(page);

    pipe = spawnVideoEncoder(outputPath, audioPath, {
      inputFormat: 'image2pipe',
      inputCodec: useJpeg ? 'mjpeg' : 'png',
      width,
      height,
      fps,
      encoder,
      preset,
      ffmpeg,
      segment,
      signal,
    });

    const total = endFrame - startFrame;
    const captureOpts = useJpeg
      ? { format: 'jpeg', quality: 90, fromSurface: true }
      : { format: 'png', fromSurface: true };

    let preparedSceneIdx = -1;
    const shutterMs = (1000 / Math.max(1, fps)) * (safeShutter / 360);

    for (let frame = startFrame; frame < endFrame; frame += 1) {
      if (signal?.aborted) throw new Error('Render cancelled.');
      const timeMs = (frame / fps) * 1000;
      const sceneIdx = timeline ? sampleTimelineState(timeline, timeMs).sceneIndex : -2;
      if (sceneIdx !== preparedSceneIdx) {
        await bounded(page.evaluate((t) => window.__CV_STAGE__.prepare(t), timeMs), 12000, 'Scene initialization');
        preparedSceneIdx = sceneIdx;
      }

      if (subSamples === 1 || shutterMs <= 0.1) {
        const audioEnergy = energy[Math.floor(timeMs / 20)] || 0;
        await bounded(
          page.evaluate(({ t, f, e }) => window.__CV_STAGE__.seek(t, f, e, false, true), { t: timeMs, f: frame, e: audioEnergy }),
          frameTimeoutMs,
          'Stage frame',
        );
        if (errors.length) throw new Error(`Scene script failed: ${errors[0]}`);
        const shot = await bounded(cdp.send('Page.captureScreenshot', captureOpts), 4000, 'Frame capture');
        await pipe.write(Buffer.from(shot.data, 'base64'));
      } else {
        const pngSubs = [];
        for (let sIdx = 0; sIdx < subSamples; sIdx += 1) {
          const offsetFrac = (sIdx / (subSamples - 1)) - 0.5;
          const subTime = Math.max(0, timeMs + offsetFrac * shutterMs);
          const subIdx = timeline ? sampleTimelineState(timeline, subTime).sceneIndex : -2;
          if (subIdx !== preparedSceneIdx) {
            await bounded(page.evaluate((t) => window.__CV_STAGE__.prepare(t), subTime), 12000, 'Scene initialization');
            preparedSceneIdx = subIdx;
          }
          const subEnergy = energy[Math.floor(subTime / 20)] || 0;
          await bounded(
            page.evaluate(({ t, f, e }) => window.__CV_STAGE__.seek(t, f, e, false, true), { t: subTime, f: frame, e: subEnergy }),
            frameTimeoutMs,
            'Stage subframe',
          );
          if (errors.length) throw new Error(`Scene script failed: ${errors[0]}`);
          const subShot = await bounded(cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }), 4000, 'Subframe capture');
          pngSubs.push(Buffer.from(subShot.data, 'base64'));
        }
        const blended = await blendPngBuffers(pngSubs, width, height);
        await pipe.write(blended);
      }

      const done = frame - startFrame + 1;
      if (done % 15 === 0 || done === total) {
        onFrame?.(done, total);
      }
    }

    await pipe.finish();
    return { blockedRequests };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await Promise.allSettled([
      pipe?.kill(),
      browser ? bounded(browser.close(), 8000, 'Browser shutdown').catch(() => { try { browser.process?.()?.kill?.(); } catch {} }) : null,
    ]);
  }
}

/**
 * Runs a list of async segment jobs with bounded concurrency and fail-fast cancellation.
 */
export async function runWithConcurrency(items, concurrency, fn, signal) {
  const results = new Array(items.length);
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  let firstError = null;
  const localController = new AbortController();
  const onParentAbort = () => localController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  if (signal?.aborted) localController.abort();

  async function worker() {
    while (true) {
      if (firstError || localController.signal.aborted) return;
      const idx = cursor++;
      if (idx >= items.length) return;
      try {
        results[idx] = await fn(items[idx], idx, localController.signal);
      } catch (error) {
        if (!firstError) {
          firstError = error;
          localController.abort();
        }
        return;
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: limit }, () => worker()));
    if (firstError) throw firstError;
    if (signal?.aborted) throw new Error('Render cancelled.');
    return results;
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
  }
}
