import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { launchBrowser } from './browser.mjs';
import { videoCodecArgs } from './hw-encoder.mjs';
import { runMediaCommand } from './media.mjs';
import { fileHash, physicalCpuCount, planSegments } from './segment-cache.mjs';
import { startStageHost } from './stage-host.mjs';

const audioArgs = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'];

async function encodeFrames(page, job, options, output) {
  const { timeline, ffmpeg, signal, encoder, audioPath, cached, threads, tick, crf, preset, lossless } = options;
  const { fps } = timeline;
  const png = lossless || job.segment?.renderQuality === 'lossless' || job.segment?.props?.renderQuality === 'lossless';
  const screenshot = png ? { type: 'png' } : { type: 'jpeg', quality: 95 };
  const args = [
    '-v', 'error', '-y', '-f', 'image2pipe', '-vcodec', png ? 'png' : 'mjpeg',
    '-threads', '1', '-framerate', String(fps), '-i', 'pipe:0',
    ...(cached ? ['-an'] : ['-i', audioPath, '-map', '0:v:0', '-map', '1:a:0', ...audioArgs]),
    ...videoCodecArgs(encoder, { crf, preset, fps }),
    '-threads', String(threads), '-bf', '0', '-video_track_timescale', String(fps * 1000), output,
  ];
  const ff = spawn(ffmpeg, args, { windowsHide: true, ...(signal ? { signal } : {}) });
  let error;
  let stderr = '';
  ff.stderr.on('data', (d) => { stderr = (stderr + d).slice(-3000); });
  ff.on('error', (err) => { error = err; });
  ff.stdin.on('error', (err) => { error = err; });
  const closed = new Promise((resolve) => ff.once('close', resolve));
  try {
    for (let frame = job.start; frame < job.end; frame++) {
      signal?.throwIfAborted();
      if (error) throw error;
      await page.evaluate(async (ms) => {
        await window.__CLICKMOTION_STAGE__.seek(ms);
        await document.fonts.ready;
      }, Math.round(frame * 1000 / fps));
      const bytes = await page.screenshot({ ...screenshot, animations: 'disabled' });
      // Wait for each write to finish, including early EPIPE and cancellation.
      await new Promise((resolve, reject) => ff.stdin.write(bytes, (err) => err ? reject(err) : resolve()));
      tick();
    }
    ff.stdin.end();
    const status = await closed;
    if (error || status !== 0) throw error || new Error('FFmpeg exited with code ' + status);
  } catch (cause) {
    ff.kill('SIGKILL');
    await closed;
    signal?.throwIfAborted();
    if (stderr || error) throw new EncoderError(stderr || error.message, { cause });
    throw cause;
  }
}

class EncoderError extends Error {}

async function renderMissing(jobs, options, concurrency) {
  const { timeline, cached, signal } = options;
  const host = await startStageHost(timeline);
  let browser;
  let next = 0;
  let failure;
  const stop = new AbortController();
  const workerSignal = signal ? AbortSignal.any([stop.signal, signal]) : stop.signal;
  async function worker() {
    const page = await browser.newPage({
      viewport: { width: timeline.width, height: timeline.height }, deviceScaleFactor: 1,
    });
    await page.goto(host.stageUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__CLICKMOTION_READY__);
    while (next < jobs.length && !workerSignal.aborted) {
      const job = jobs[next++];
      const transition = job.segment?.carryOver?.mechanism;
      const includePrevious = transition && transition !== 'hard-contrast-cut' && job.index > 0;
      const segments = cached
        ? timeline.segments.slice(includePrevious ? job.index - 1 : job.index, job.index + 1)
        : timeline.segments;
      await page.evaluate((tl) => window.__CLICKMOTION_STAGE__.init(tl), { ...timeline, segments });
      const tmp = path.join(path.dirname(job.file), randomUUID() + '.partial.mp4');
      try {
        await encodeFrames(page, job, { ...options, signal: workerSignal }, tmp);
        const digest = cached ? await fileHash(tmp, workerSignal) : null;
        workerSignal.throwIfAborted();
        fs.renameSync(tmp, job.file);
        if (cached) fs.writeFileSync(job.checksum, digest);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
  }

  try {
    browser = await launchBrowser();
    await Promise.all(Array.from({ length: concurrency }, () => worker().catch((err) => {
      failure ??= err;
      stop.abort();
    })));
    if (failure) throw failure;
    signal?.throwIfAborted();
  } finally {
    await browser?.close().catch(() => {});
    await host.close();
  }
}

async function concatenate(jobs, options, dir) {
  const { ffmpeg, audioPath, outputPath, signal, timeline } = options;
  const list = path.join(dir, randomUUID() + '.ffconcat');
  const tmp = path.join(path.dirname(outputPath), randomUUID() + '.partial.mp4');
  // Relative hash names work on Windows and keep the concat demuxer's safe mode enabled.
  const lines = jobs.map(({ file, start, end }) =>
    `file ${path.basename(file)}\nduration ${((end - start) / timeline.fps).toFixed(9)}\n`);
  try {
    fs.writeFileSync(list, lines.join(''));
    await runMediaCommand(ffmpeg, [
      '-v', 'error', '-y', '-f', 'concat', '-safe', '1', '-i', list, '-i', audioPath,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', ...audioArgs, '-movflags', '+faststart', tmp,
    ], { signal });
    signal?.throwIfAborted();
    fs.renameSync(tmp, outputPath);
  } finally {
    fs.rmSync(list, { force: true });
    fs.rmSync(tmp, { force: true });
  }
}

async function renderAttempt(options) {
  const { timeline, outDir, outputPath, signal, encoder, crf, preset, lossless, cached, onProgress } = options;
  const frameCount = Math.ceil(timeline.totalDurationMs * timeline.fps / 1000);
  const dir = path.join(outDir, '.clickmotion-cache');
  if (cached) fs.mkdirSync(dir, { recursive: true });
  const jobs = cached
    ? await planSegments(timeline, dir, { encoder, crf, preset, lossless, pixFmt: 'yuv420p' }, signal)
    : [{ start: 0, end: frameCount, file: outputPath }];
  const missing = jobs.filter((job) => !job.hit);
  const hits = jobs.filter((job) => job.hit).map((job) => job.segment.id);
  let frame = frameCount - missing.reduce((n, j) => n + j.end - j.start, 0);
  const tick = () => {
    frame++;
    if (frame === frameCount || (frame - 1) % timeline.fps === 0) onProgress?.({ frame, frameCount });
  };
  const concurrency = missing.length ? Math.min(missing.length, physicalCpuCount(), 8) : 0;
  if (concurrency) {
    const threads = Math.max(1, Math.floor(physicalCpuCount() / concurrency));
    await renderMissing(missing, { ...options, tick, threads }, concurrency);
  } else {
    onProgress?.({ frame, frameCount });
  }
  if (cached) await concatenate(jobs, options, dir);
  return { encoder, frameCount, concurrency, cache: { enabled: cached, hits, misses: cached ? missing.map((j) => j.segment.id) : [] } };
}

export async function renderVideo(options) {
  options.signal?.throwIfAborted();
  try {
    return await renderAttempt(options);
  } catch (err) {
    options.signal?.throwIfAborted();
    if (!(err instanceof EncoderError) || options.encoder === 'libx264') throw err;
    // Retry the whole set with one codec configuration if hardware runs out of sessions.
    return renderAttempt({ ...options, encoder: 'libx264' });
  }
}
