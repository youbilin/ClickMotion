import { spawnSync } from 'node:child_process';
import { defaultFfmpegBinary } from './media.mjs';

const HW_CANDIDATES = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox'];

export function probeHardwareEncoders({ ffmpeg = defaultFfmpegBinary() } = {}) {
  const res = spawnSync(ffmpeg, ['-v', 'error', '-encoders'], { encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) {
    return { available: [], softwareFallback: 'libx264' };
  }
  const stdout = res.stdout || '';
  const available = HW_CANDIDATES.filter((enc) => new RegExp(`\\b${enc}\\b`).test(stdout));
  return {
    available,
    softwareFallback: 'libx264',
  };
}

export function resolveEncoder({ preferred = 'auto', ffmpeg = defaultFfmpegBinary() } = {}) {
  if (preferred && preferred !== 'auto' && preferred !== 'libx264') {
    const probed = probeHardwareEncoders({ ffmpeg });
    if (probed.available.includes(preferred)) return preferred;
  }
  if (preferred === 'auto' && process.env.CLICKMOTION_HW_ENCODER === '1') {
    const probed = probeHardwareEncoders({ ffmpeg });
    if (probed.available.length > 0) return probed.available[0];
  }
  return 'libx264';
}

export function videoCodecArgs(encoder = 'libx264', { crf = 18, preset = 'medium', fps = 60 } = {}) {
  const safeFps = Math.max(1, Math.round(Number(fps) || 60));
  const keyint = String(safeFps * 2);

  if (encoder === 'h264_nvenc') {
    return [
      '-c:v', 'h264_nvenc',
      '-preset', 'p5',
      '-rc', 'vbr',
      '-cq', String(crf),
      '-g', keyint,
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
    ];
  }
  if (encoder === 'h264_qsv') {
    return [
      '-c:v', 'h264_qsv',
      '-global_quality', String(crf),
      '-g', keyint,
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
    ];
  }
  if (encoder === 'h264_amf') {
    return [
      '-c:v', 'h264_amf',
      '-quality', 'quality',
      '-qp_i', String(crf),
      '-qp_p', String(crf),
      '-g', keyint,
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
    ];
  }
  if (encoder === 'h264_videotoolbox') {
    return [
      '-c:v', 'h264_videotoolbox',
      '-q:v', '65',
      '-g', keyint,
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
    ];
  }

  return [
    '-c:v', 'libx264',
    '-preset', preset,
    '-crf', String(crf),
    '-g', keyint,
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
  ];
}
