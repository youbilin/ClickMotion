import { spawnSync } from 'node:child_process';
import { defaultFfmpegBinary } from './media.mjs';

const SUPPORTED = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox'];
const HW_CANDIDATES = process.platform === 'darwin'
  ? ['h264_videotoolbox']
  : process.platform === 'win32'
    ? ['h264_nvenc', 'h264_qsv', 'h264_amf']
    : ['h264_nvenc', 'h264_qsv'];
const HW_PROBE_CACHE = new Map();
const DISABLED_VALUES = new Set(['0', 'false', 'off', 'disabled', 'libx264']);

function testHardwareEncoder(ffmpeg, encoder, runProbe) {
  const output = process.platform === 'win32' ? 'NUL' : '-';
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=1920x1080:r=30',
    '-frames:v', '1', '-an', '-c:v', encoder,
    ...encoderOptions(encoder, 18),
    '-pix_fmt', 'yuv420p', '-f', 'null', output,
  ];
  const result = runProbe(ffmpeg, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 8000,
    maxBuffer: 1024 * 1024,
  });
  return result?.status === 0;
}

function encoderOptions(encoder, quality) {
  if (encoder === 'h264_nvenc') return ['-preset', 'p5', '-rc', 'vbr', '-cq', String(quality)];
  if (encoder === 'h264_qsv') return ['-global_quality', String(quality)];
  if (encoder === 'h264_amf') return ['-quality', 'quality', '-qp_i', String(quality), '-qp_p', String(quality)];
  if (encoder === 'h264_videotoolbox') return ['-q:v', '65'];
  return [];
}

export function probeHardwareEncoders({ ffmpeg = defaultFfmpegBinary(), runProbe = spawnSync, candidates = HW_CANDIDATES } = {}) {
  const cacheKey = String(ffmpeg);
  if (runProbe === spawnSync && candidates === HW_CANDIDATES && HW_PROBE_CACHE.has(cacheKey)) {
    return { ...HW_PROBE_CACHE.get(cacheKey), available: [...HW_PROBE_CACHE.get(cacheKey).available] };
  }

  const available = candidates.filter((encoder) => testHardwareEncoder(ffmpeg, encoder, runProbe));
  const result = { available, softwareFallback: 'libx264' };
  if (runProbe === spawnSync && candidates === HW_CANDIDATES) {
    HW_PROBE_CACHE.set(cacheKey, result);
  }
  return { ...result, available: [...available] };
}

export function resolveEncoder({
  preferred = 'auto',
  ffmpeg = defaultFfmpegBinary(),
  hardwareEncoder = process.env.CLICKMOTION_HW_ENCODER || 'auto',
  probe = probeHardwareEncoders,
} = {}) {
  const choice = String(preferred || 'auto').trim().toLowerCase();
  const requested = choice === 'auto' ? String(hardwareEncoder).trim().toLowerCase() : choice;
  if (DISABLED_VALUES.has(requested)) return 'libx264';
  const automatic = ['auto', '1', 'true', 'on'].includes(requested);
  if (!automatic && !SUPPORTED.includes(requested)) return 'libx264';
  const candidates = automatic ? HW_CANDIDATES : [requested];
  const { available } = probe({ ffmpeg, candidates });
  return candidates.find((name) => available.includes(name)) ?? 'libx264';
}

export function videoCodecArgs(encoder = 'libx264', { crf = 18, preset = 'medium', fps = 60 } = {}) {
  const safeFps = Math.max(1, Math.round(Number(fps) || 60));
  const keyint = String(safeFps * 2);
  // JPEG screenshots are full-range YCbCr, PNG screenshots are RGB. Convert
  // both before encoding so concatenation never changes range or matrix.
  const output = [
    '-g', keyint, '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709',
    '-color_range', 'tv', '-colorspace', 'bt709', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
  ];

  if (SUPPORTED.includes(encoder)) {
    return ['-c:v', encoder, ...encoderOptions(encoder, crf), ...output];
  }

  return [
    '-c:v', 'libx264',
    '-preset', preset,
    '-crf', String(crf),
    ...output,
  ];
}
