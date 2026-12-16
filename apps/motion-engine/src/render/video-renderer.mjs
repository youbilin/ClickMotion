import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CdpBeginFrameDriver, FrameDriverError, launchFrameBrowser, PlaywrightSeekDriver, withFrameDriver,
} from './frame-driver.mjs';
import { videoCodecArgs } from './hw-encoder.mjs';
import { runMediaCommand } from './media.mjs';
import { fileHash, physicalCpuCount, planSegments } from './segment-cache.mjs';
import { checkMountPrivacy } from './mount-privacy.mjs';
import { startStageHost } from './stage-host.mjs';
import { transitionDuration } from './carry-over.js';

const audioArgs = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'];

export function validateMaxWorkers(maxWorkers = 8) {
  if (!Number.isInteger(maxWorkers) || maxWorkers < 1 || maxWorkers > 8) {
    throw new Error('maxWorkers must be an integer from 1 to 8.');
  }
}

export function workerPlan({ width, height }, missing, maxWorkers = 8, {
  cores = physicalCpuCount(), availableBytes = process.availableMemory?.() ?? os.freemem(),
} = {}) {
  validateMaxWorkers(maxWorkers);
  const mib = 2 ** 20;
  // Allow for a browser per CDP worker plus compositor, conversion, encoder
  // lookahead and reference frames. This is a startup estimate, not a hard cap.
  const bytesPerWorker = 256 * mib + 80 * width * height * 4;
  const memoryLimit = Math.max(1, Math.floor((availableBytes - 512 * mib) / bytesPerWorker));
  const concurrency = Math.min(missing, cores, maxWorkers, memoryLimit);
  // A single 4K cache miss must not give x264 every core on a large host.
  const threadLimit = width * height >= 3840 * 2160 ? 4 : cores;
  const threadsPerWorker = concurrency ? Math.min(threadLimit, Math.floor(cores / concurrency)) : 0;
  return { concurrency, maxWorkers, cores, memoryLimit, availableBytes, bytesPerWorker, threadsPerWorker };
}

async function encodeFrames(driver, job, options, output) {
  const { timeline, ffmpeg, signal, encoder, audioPath, cached, threads, tick, crf, preset, lossless } = options;
  const { fps } = timeline;
  const png = lossless || job.segment?.renderQuality === 'lossless' || job.segment?.props?.renderQuality === 'lossless';
  const screenshot = png ? { format: 'png' } : { format: 'jpeg', quality: 95 };
  const args = [
    '-v', 'error', '-y', '-filter_threads', String(Math.min(threads, 2)),
    '-f', 'image2pipe', '-vcodec', png ? 'png' : 'mjpeg',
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
      const start = options.onFrame && performance.now();
      const bytes = await driver.captureFrameAt(frame * 1000 / fps, screenshot);
      const captured = options.onFrame && performance.now();
      // Wait for each write to finish, including early EPIPE and cancellation.
      await new Promise((resolve, reject) => ff.stdin.write(bytes, (err) => err ? reject(err) : resolve()));
      options.onFrame?.({ frame, bytes, encoder, captureMs: captured - start, writeMs: performance.now() - captured });
      tick();
    }
    ff.stdin.end();
    const status = await closed;
    if (error || status !== 0) throw error || new Error('FFmpeg exited with code ' + status);
  } catch (cause) {
    ff.kill('SIGKILL');
    await closed;
    signal?.throwIfAborted();
    if (cause instanceof FrameDriverError) throw cause;
    if (stderr || error) throw new EncoderError(stderr || error.message, { cause });
    throw cause;
  }
}

class EncoderError extends Error {}

async function renderMissing(jobs, options, concurrency) {
  const { timeline, cached, signal, frameDriver } = options;
  const host = await startStageHost(timeline);
  let browser;
  let next = 0;
  let failure;
  const stop = new AbortController();
  const workerSignal = signal ? AbortSignal.any([stop.signal, signal]) : stop.signal;
  const Driver = frameDriver === 'cdp' ? CdpBeginFrameDriver : PlaywrightSeekDriver;
  const viewport = { width: timeline.width, height: timeline.height };
  async function worker(driver) {
    while (next < jobs.length && !workerSignal.aborted) {
      const job = jobs[next++];
      const includePrevious = transitionDuration(job.segment) > 0 && job.index > 0;
      const segments = cached
        ? timeline.segments.slice(includePrevious ? job.index - 1 : job.index, job.index + 1)
        : timeline.segments;
      await driver.init(host.stageUrl, { ...timeline, segments }, viewport);
      const tmp = path.join(path.dirname(job.file), randomUUID() + '.partial.mp4');
      try {
        await encodeFrames(driver, job, { ...options, signal: workerSignal }, tmp);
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
    // Multiple controlled targets in one shell can lose their screenshot surfaces.
    // The conventional seek path can still share a browser across workers.
    if (frameDriver === 'seek') browser = await launchFrameBrowser(frameDriver);
    await Promise.all(Array.from({ length: concurrency }, async () => {
      let workerBrowser;
      let driver;
      try {
        workerBrowser = browser ?? await launchFrameBrowser(frameDriver);
        driver = new Driver(workerBrowser);
        await worker(driver);
      } catch (err) {
        failure ??= err;
        stop.abort();
      } finally {
        await driver?.close().catch(() => {});
        if (!browser) await workerBrowser?.close().catch(() => {});
      }
    }));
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
  const { timeline, outDir, outputPath, signal, encoder, crf, preset, lossless, cached, onProgress, frameDriver } = options;
  const frameCount = Math.ceil(timeline.totalDurationMs * timeline.fps / 1000);
  const dir = path.join(outDir, '.clickmotion-cache');
  if (cached) fs.mkdirSync(dir, { recursive: true });
  const jobs = cached
    ? await planSegments(timeline, dir, { encoder, crf, preset, lossless, pixFmt: 'yuv420p', frameDriver }, signal)
    : [{ start: 0, end: frameCount, file: outputPath }];
  const missing = jobs.filter((job) => !job.hit);
  const hits = jobs.filter((job) => job.hit).map((job) => job.segment.id);
  let frame = frameCount - missing.reduce((n, j) => n + j.end - j.start, 0);
  const tick = () => {
    frame++;
    if (frame === frameCount || (frame - 1) % timeline.fps === 0) onProgress?.({ frame, frameCount });
  };
  const plan = workerPlan(timeline, missing.length, options.maxWorkers);
  const { concurrency } = plan;
  if (concurrency) {
    await renderMissing(missing, { ...options, tick, threads: plan.threadsPerWorker }, concurrency);
  } else {
    onProgress?.({ frame, frameCount });
  }
  if (cached) await concatenate(jobs, options, dir);
  return { encoder, frameDriver, frameCount, concurrency, workerPlan: plan,
    cache: { enabled: cached, hits, misses: cached ? missing.map((j) => j.segment.id) : [] } };
}

async function renderWithEncoder(options) {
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

export async function renderVideo(options) {
  const blocked = checkMountPrivacy(options.timeline);
  if (blocked) throw new Error(blocked);
  const requested = options.frameDriver ?? (process.env.CLICKMOTION_FRAME_DRIVER || 'auto');
  return withFrameDriver(requested, (frameDriver) =>
    renderWithEncoder({ ...options, frameDriver }), options.signal);
}
