import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Compute SHA-256 hex digest of a local file without loading it all into memory.
 */
export async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

import {inventory,locate} from './inventory.mjs';

function parseFraction(frac) {
  if (!frac || typeof frac !== 'string') return 30;
  const parts = frac.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return num / den;
  }
  const n = Number(frac);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

/**
 * Probe an MP4/video file via ffprobe and return normalized media metadata.
 */
export async function probeMedia(filePath, { ffprobeBin = 'ffprobe' } = {}) {
  if (!existsSync(filePath)) {
    throw new Error(`Media file not found: ${filePath}`);
  }
  const raw = execFileSync(
    ffprobeBin,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { encoding: 'utf8' },
  );
  const info = JSON.parse(raw);
  const videoStream = (info.streams || []).find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audioStream = (info.streams || []).find((s) => s.codec_type === 'audio');
  if (!videoStream) {
    throw new Error(`No video stream found in ${filePath}`);
  }

  const fps = parseFraction(videoStream.avg_frame_rate || videoStream.r_frame_rate);
  const durationSec = Number(info.format?.duration || videoStream.duration || 0);
  const durationMs = Math.round(durationSec * 1000);
  const nbFrames = Number(videoStream.nb_frames) || Math.round(durationSec * fps);
  const digest = await sha256File(filePath);
  const index=inventory(info,digest,durationMs);
  const video=index.streams.find(s=>s.kind==='video');
  const [width,height]=video.displaySize??video.codedSize;

  return {
    kind: 'mp4',
    filePath,
    digest,
    width,height,
    inventory:index,
    fps,
    durationMs,
    videoEndMs: Number(videoStream.duration) > 0
      ? Math.round((Number(videoStream.duration) + Number(videoStream.start_time || 0) - Number(info.format?.start_time || 0)) * 1000)
      : durationMs,
    nbFrames,
    hasAudio: Boolean(audioStream),
    videoCodec: videoStream.codec_name || 'unknown',
    audioCodec: audioStream?.codec_name || null,
    timeBase: videoStream.time_base || '1/1000',
  };
}

/**
 * Compute compact analysis dimensions preserving aspect ratio and aligned to blockSize.
 */
function computeAnalysisDimensions(width, height, { maxAnalysisWidth = 320, blockSize = 8 } = {}) {
  const safeW = Math.max(blockSize, Number(width) || 320);
  const safeH = Math.max(blockSize, Number(height) || 180);
  const scale = safeW > maxAnalysisWidth ? maxAnalysisWidth / safeW : 1;
  const rawW = Math.max(blockSize, Math.round(safeW * scale));
  const rawH = Math.max(blockSize, Math.round(safeH * scale));
  const analysisWidth = Math.max(blockSize, Math.floor(rawW / blockSize) * blockSize);
  const analysisHeight = Math.max(blockSize, Math.floor(rawH / blockSize) * blockSize);
  return { analysisWidth, analysisHeight };
}

function computeFrameBlockMeans(frameBuf, width, blocksX, blocksY, blockSize) {
  const blockArea = blockSize * blockSize;
  const means = new Float32Array(blocksX * blocksY);
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      let sum = 0;
      const y0 = by * blockSize;
      const x0 = bx * blockSize;
      for (let dy = 0; dy < blockSize; dy++) {
        const rowStart = (y0 + dy) * width + x0;
        for (let dx = 0; dx < blockSize; dx++) {
          sum += frameBuf[rowStart + dx];
        }
      }
      means[by * blocksX + bx] = sum / blockArea;
    }
  }
  return means;
}

/**
 * Stream-based visual change detection at `sampleFps` using low-res preprocessing
 * and aligned `blockSize x blockSize` grayscale block mean differences.
 * Processes one frame at a time in O(1) memory to support long 1080p/4K videos.
 */
export async function detectVisualChanges(
  filePath,
  {
    width,
    height,
    sampleFps = 5,
    blockSize = 8,
    threshold = 30,
    maxAnalysisWidth = 320,
    ffmpegBin = 'ffmpeg',
  } = {},
) {
  if (!width || !height) {
    throw new Error('detectVisualChanges requires width and height');
  }
  const { analysisWidth, analysisHeight } = computeAnalysisDimensions(width, height, {
    maxAnalysisWidth,
    blockSize,
  });
  const frameSize = analysisWidth * analysisHeight;
  const blocksX = Math.floor(analysisWidth / blockSize);
  const blocksY = Math.floor(analysisHeight / blockSize);

  const changes = [];
  let prevMeans = null;
  let numSamples = 0;

  await new Promise((resolve, reject) => {
    const child = spawn(
      ffmpegBin,
      [
        '-v', 'error',
        '-i', filePath,
        '-vf', `fps=${sampleFps},scale=${analysisWidth}:${analysisHeight}:flags=area,format=gray`,
        '-f', 'rawvideo',
        '-pix_fmt', 'gray',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const frameBuf = Buffer.allocUnsafe(frameSize);
    let filled = 0;
    let stderr = '';

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.stdout.on('data', (chunk) => {
      let offset = 0;
      while (offset < chunk.length) {
        const needed = frameSize - filled;
        const toCopy = Math.min(needed, chunk.length - offset);
        chunk.copy(frameBuf, filled, offset, offset + toCopy);
        filled += toCopy;
        offset += toCopy;

        if (filled === frameSize) {
          const i = numSamples++;
          const means = computeFrameBlockMeans(frameBuf, analysisWidth, blocksX, blocksY, blockSize);
          if (prevMeans) {
            let maxDiff = 0;
            let maxBlockIdx = -1;
            for (let b = 0; b < means.length; b++) {
              const diff = Math.abs(means[b] - prevMeans[b]);
              if (diff > maxDiff) {
                maxDiff = diff;
                maxBlockIdx = b;
              }
            }
            if (maxDiff >= threshold) {
              const bx = maxBlockIdx % blocksX;
              const by = Math.floor(maxBlockIdx / blocksX);
              changes.push({
                observationId: `obs-${String(changes.length + 1).padStart(2, '0')}`,
                sampleIndex: i,
                timeMs: Math.round((i / sampleFps) * 1000),
                maxBlockDiff: Number(maxDiff.toFixed(2)),
                region: {
                  x: Number(((bx * blockSize) / analysisWidth).toFixed(4)),
                  y: Number(((by * blockSize) / analysisHeight).toFixed(4)),
                  w: Number((blockSize / analysisWidth).toFixed(4)),
                  h: Number((blockSize / analysisHeight).toFixed(4)),
                },
                reason: 'local-block-change',
              });
            }
          }
          prevMeans = means;
          filled = 0;
        }
      }
    });

    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg visual change detection failed (code ${code}): ${stderr.trim()}`));
      } else {
        resolve();
      }
    });
  });

  return {
    sampleFps,
    numSamples,
    blockSize,
    threshold,
    analysisWidth,
    analysisHeight,
    changes,
  };
}

// Spend scarce overview slots on the onset of separate bursts before showing
// follow-up changes such as the disappearance of a short-lived notification.
export function overviewCandidates(changes, limit) {
  if (limit <= 0) return [];
  if (changes.length <= limit) return changes;
  const starts = [];
  const rest = [];
  for (const change of changes) {
    if (!starts.length || change.timeMs - starts.at(-1).timeMs >= 600) starts.push(change);
    else rest.push(change);
  }
  const spread = (items, n) => Array.from({ length: n }, (_, index) =>
    items[n === 1 ? 0 : Math.round(index * (items.length - 1) / (n - 1))]);
  if (starts.length >= limit) return spread(starts, limit);
  return [...starts, ...spread(rest, limit - starts.length)].sort((a, b) => a.timeMs - b.timeMs);
}

function extractFrameAtMs({ assetPath, meta, timeMs, outDir, ffmpegBin = 'ffmpeg', ffprobeBin }) {
  // Never substitute another time or a prior file for an audio-only tail.
  const endMs = Math.min(meta.videoEndMs, meta.durationMs);
  if (!Number.isFinite(timeMs) || timeMs < 0 || timeMs > endMs ||
      (timeMs === endMs && endMs < meta.durationMs)) return { ok: false };
  const sample=locate(meta,Math.min(endMs-1,Math.floor(timeMs)),ffprobeBin);
  if(!sample)return {ok:false};
  // -ss at the requested instant could skip the frame covering it.
  const clampedMs=Math.max(0,Math.floor(sample.startMs*1000)/1000);
  const png = execFileSync(ffmpegBin, [
    '-v', 'error', '-ss', (clampedMs / 1000).toFixed(6), '-i', assetPath,
    '-map', '0:'+sample.streamIndex, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
  ], { maxBuffer: 128 * 1024 * 1024 });
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) return { ok: false };
  const dir = join(outDir, meta.digest);
  mkdirSync(dir, { recursive: true });
  const framePath = join(dir, `frame-${clampedMs}ms-${randomUUID()}.png`);
  writeFileSync(framePath, png, { flag: 'wx' });
  return { ok: true, clampedMs, framePath };
}

/**
 * Authorized `inspect_media` entrypoint enforcing E2 (client capabilities) and E3 (authScope & budget).
 */
export async function inspectMedia({
  action,
  assetPath,
  clientCapabilities = { vision: false },
  authScope = { allowed: false, allowImages: false, revoked: false },
  budget = { maxImageCalls: 4, usedImageCalls: 0 },
  timeMs = 0,
  offset = 0,
  startMs, endMs, observationId, version, evidenceCache,
  clickNumber,
  outDir = null,
  ffmpegBin = 'ffmpeg',
  ffprobeBin = 'ffprobe',
}) {
  if (action === 'capabilities') {
    return {
      ok: true,
      processingLocation: 'local',
      actions: ['capabilities', 'overview', 'detail', 'timing','inventory','locate','evidence'],
      clientVision: Boolean(clientCapabilities?.vision),
      authorized: Boolean(authScope?.allowed && !authScope?.revoked),
      allowImages: Boolean(authScope?.allowed && !authScope?.revoked && authScope?.allowImages),
      remainingImageCalls: Math.max(0, (budget?.maxImageCalls ?? 0) - (budget?.usedImageCalls ?? 0)),
    };
  }

  if (!authScope?.allowed || authScope?.revoked) {
    return {
      ok: false,
      error: 'AUTH_DENIED',
      message: 'Media inspection is not authorized or authorization was revoked.',
      sentImages: 0,
    };
  }

  if (action === 'timing') {
    const { inspectTiming } = await import('./delivery-timing.mjs');
    return inspectTiming(assetPath, authScope, offset, clickNumber, sha256File);
  }
  const meta = await probeMedia(assetPath, { ffprobeBin });
  if (authScope.assetDigest && meta.digest !== authScope.assetDigest) {
    return { ok: false, error: 'SOURCE_CHANGED', sentImages: 0 };
  }

  if(action==='evidence'){
    const {evidencePage}=await import('./evidence.mjs');
    return evidencePage(meta,{offset,startMs,endMs,observationId,version,
      scope:authScope.evidenceScope,cache:evidenceCache},
      settings=>detectVisualChanges(assetPath,{...settings,width:meta.width,height:meta.height,ffmpegBin}),
      ()=>sha256File(assetPath));
  }
  if (action==='inventory'||action==='locate') {
    const video=meta.inventory.streams.find(s=>s.kind==='video');
    return {ok:true,sentImages:0,inventory:meta.inventory,videoEndMs:meta.videoEndMs,
      ...(action==='locate' && {frame:locate(meta,timeMs,ffprobeBin)}),
      ...(!video.displaySize && {warning:'UNSUPPORTED_DISPLAY_MATRIX'})};
  }
  if (action === 'overview') {
    const {inventory:unused,...summary}=meta;
    const visual = await detectVisualChanges(assetPath, {
      width: meta.width,
      height: meta.height,
      ffmpegBin,
    });
    const canSendImages = Boolean(clientCapabilities?.vision && authScope?.allowImages);
    const remainingBudget = Math.max(0, (budget?.maxImageCalls ?? 0) - (budget?.usedImageCalls ?? 0));
    const overviewFrames = [];
    if (canSendImages && outDir && remainingBudget > 0) {
      const candidateTimes = visual.changes.length
        ? overviewCandidates(visual.changes, Math.min(remainingBudget, 4))
        : [{ timeMs: Math.round(meta.videoEndMs / 2), observationId: null }];
      for (const cand of candidateTimes) {
        const extracted = extractFrameAtMs({
          assetPath,ffprobeBin,
          meta,
          timeMs: cand.timeMs,
          outDir,
          ffmpegBin,
        });
        if (extracted.ok) {
          overviewFrames.push({
            observationId: cand.observationId,
            timeMs: extracted.clampedMs,
            framePath: extracted.framePath,
          });
        }
      }
    }
    return {
      ok: true,
      meta:summary,
      observations: visual.changes,
      coverage: {
        sampleFps: visual.sampleFps,
        numSamples: visual.numSamples,
        analysisWidth: visual.analysisWidth,
        analysisHeight: visual.analysisHeight,
        sampledImageTimesMs: overviewFrames.map(f => f.timeMs),
        unpicturedObservationIds: visual.changes.filter(c => !overviewFrames.some(f => f.observationId === c.observationId))
          .map(c => c.observationId),
      },
      overviewFrames,
      imagesReturned: overviewFrames.length,
      pendingConfirmation: !canSendImages && !meta.hasAudio
        ? visual.changes.map((c) => ({
            observationId: c.observationId,
            timeMs: c.timeMs,
            status: 'needs-visual-confirmation',
          }))
        : [],
    };
  }

  if (action === 'detail') {
    if (!authScope?.allowImages) {
      return {
        ok: false,
        error: 'IMAGE_SCOPE_DENIED',
        message: 'Image extraction is not permitted under current authorization scope.',
        sentImages: 0,
      };
    }
    if (!clientCapabilities?.vision) {
      return {
        ok: false,
        error: 'CLIENT_TEXT_ONLY',
        message: 'Client does not support vision; cannot return image frames.',
        sentImages: 0,
      };
    }
    const used = budget?.usedImageCalls ?? 0;
    const max = budget?.maxImageCalls ?? 0;
    if (used >= max) {
      return {
        ok: false,
        error: 'BUDGET_EXHAUSTED',
        message: `Image call budget exhausted (${used}/${max}).`,
        sentImages: 0,
      };
    }
    if (!outDir) {
      throw new Error('detail action requires outDir for frame extraction');
    }
    const extracted = extractFrameAtMs({
      assetPath,ffprobeBin,
      meta,
      timeMs,
      outDir,
      ffmpegBin,
    });
    if (!extracted.ok) {
      return {
        ok: false,
        error: 'FRAME_EXTRACTION_FAILED',
        message: `Failed to extract a video frame at ${timeMs}ms (duration ${meta.durationMs}ms).`,
        sentImages: 0,
      };
    }
    return {
      ok: true,
      timeMs: extracted.clampedMs,
      framePath: extracted.framePath,
      sentImages: 1,
      budgetUsed: used + 1,
    };
  }

  throw new Error(`Unsupported inspect_media action: ${action}`);
}
