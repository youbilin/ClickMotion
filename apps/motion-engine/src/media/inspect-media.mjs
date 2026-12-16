import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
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
  const videoStream = (info.streams || []).find((s) => s.codec_type === 'video');
  const audioStream = (info.streams || []).find((s) => s.codec_type === 'audio');
  if (!videoStream) {
    throw new Error(`No video stream found in ${filePath}`);
  }

  const fps = parseFraction(videoStream.avg_frame_rate || videoStream.r_frame_rate);
  const durationSec = Number(info.format?.duration || videoStream.duration || 0);
  const durationMs = Math.round(durationSec * 1000);
  const nbFrames = Number(videoStream.nb_frames) || Math.round(durationSec * fps);
  const digest = await sha256File(filePath);

  return {
    kind: 'mp4',
    filePath,
    digest,
    width: Number(videoStream.width) || 0,
    height: Number(videoStream.height) || 0,
    fps,
    durationMs,
    nbFrames,
    hasAudio: Boolean(audioStream),
    videoCodec: videoStream.codec_name || 'unknown',
    audioCodec: audioStream?.codec_name || null,
    timeBase: videoStream.time_base || '1/1000',
  };
}

/**
 * Detect visual changes at `sampleFps` using aligned `blockSize x blockSize`
 * grayscale block mean differences (V4 Dayboard baseline: 5 fps, 8x8, threshold 30).
 */
export function detectVisualChanges(
  filePath,
  {
    width,
    height,
    sampleFps = 5,
    blockSize = 8,
    threshold = 30,
    ffmpegBin = 'ffmpeg',
  } = {},
) {
  if (!width || !height) {
    throw new Error('detectVisualChanges requires width and height');
  }
  const rawBuf = execFileSync(
    ffmpegBin,
    [
      '-v', 'error',
      '-i', filePath,
      '-vf', `fps=${sampleFps},format=gray`,
      '-f', 'rawvideo',
      '-pix_fmt', 'gray',
      'pipe:1',
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  );

  const frameSize = width * height;
  const numSamples = Math.floor(rawBuf.length / frameSize);
  const blocksX = Math.floor(width / blockSize);
  const blocksY = Math.floor(height / blockSize);
  const blockArea = blockSize * blockSize;

  const computeBlockMeans = (frameIdx) => {
    const offset = frameIdx * frameSize;
    const means = new Float32Array(blocksX * blocksY);
    for (let by = 0; by < blocksY; by++) {
      for (let bx = 0; bx < blocksX; bx++) {
        let sum = 0;
        const y0 = by * blockSize;
        const x0 = bx * blockSize;
        for (let dy = 0; dy < blockSize; dy++) {
          const rowStart = offset + (y0 + dy) * width + x0;
          for (let dx = 0; dx < blockSize; dx++) {
            sum += rawBuf[rowStart + dx];
          }
        }
        means[by * blocksX + bx] = sum / blockArea;
      }
    }
    return means;
  };

  const changes = [];
  let prevMeans = null;
  for (let i = 0; i < numSamples; i++) {
    const means = computeBlockMeans(i);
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
            x: Number(((bx * blockSize) / width).toFixed(4)),
            y: Number(((by * blockSize) / height).toFixed(4)),
            w: Number((blockSize / width).toFixed(4)),
            h: Number((blockSize / height).toFixed(4)),
          },
          reason: 'local-block-change',
        });
      }
    }
    prevMeans = means;
  }

  return {
    sampleFps,
    numSamples,
    blockSize,
    threshold,
    changes,
  };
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
  outDir = null,
  ffmpegBin = 'ffmpeg',
  ffprobeBin = 'ffprobe',
}) {
  if (action === 'capabilities') {
    return {
      ok: true,
      processingLocation: 'local',
      actions: ['capabilities', 'overview', 'detail'],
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

  const meta = await probeMedia(assetPath, { ffprobeBin });

  if (action === 'overview') {
    const visual = detectVisualChanges(assetPath, {
      width: meta.width,
      height: meta.height,
      ffmpegBin,
    });
    const canSendImages = Boolean(clientCapabilities?.vision && authScope?.allowImages);
    return {
      ok: true,
      meta,
      observations: visual.changes,
      coverage: { sampleFps: visual.sampleFps, numSamples: visual.numSamples },
      imagesReturned: 0,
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
    mkdirSync(outDir, { recursive: true });
    const clampedMs = Math.max(0, Math.min(meta.durationMs, Math.round(timeMs)));
    const framePath = join(outDir, `frame-${clampedMs}ms.png`);
    execFileSync(
      ffmpegBin,
      [
        '-v', 'error',
        '-y',
        '-ss', (clampedMs / 1000).toFixed(3),
        '-i', assetPath,
        '-frames:v', '1',
        framePath,
      ],
    );
    return {
      ok: true,
      timeMs: clampedMs,
      framePath,
      sentImages: 1,
      budgetUsed: used + 1,
    };
  }

  throw new Error(`Unsupported inspect_media action: ${action}`);
}
