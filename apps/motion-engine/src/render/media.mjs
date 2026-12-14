import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function defaultFfmpegBinary() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  return 'ffmpeg';
}

export function defaultFfprobeBinary() {
  if (process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH)) {
    return process.env.FFPROBE_PATH;
  }
  return 'ffprobe';
}

export function detectMediaBinaries() {
  const ffmpeg = defaultFfmpegBinary();
  const ffprobe = defaultFfprobeBinary();
  const check = (bin) => {
    const res = spawnSync(bin, ['-version'], { encoding: 'utf8', windowsHide: true });
    return res.status === 0
      ? { available: true, binary: bin, versionLine: (res.stdout || '').split(/\r?\n/)[0] || '' }
      : { available: false, binary: bin, versionLine: '' };
  };
  return {
    ffmpeg: check(ffmpeg),
    ffprobe: check(ffprobe),
  };
}

export async function runMediaCommand(binary, args, { input = null, timeoutMs = 120000, signal = null, maxBytes = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true, ...(signal ? { signal } : {}) });
    const stdoutChunks = [];
    const stderrChunks = [];
    let outLen = 0;
    let errLen = 0;
    let settled = false;

    const timer = timeoutMs > 0
      ? setTimeout(() => {
          child.kill('SIGKILL');
          if (!settled) {
            settled = true;
            reject(new Error(`Media command timed out after ${timeoutMs}ms: ${binary}`));
          }
        }, timeoutMs)
      : null;

    child.stdout.on('data', (chunk) => {
      outLen += chunk.length;
      if (outLen <= maxBytes) stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      errLen += chunk.length;
      if (errLen <= 1024 * 1024) stderrChunks.push(chunk);
    });
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      const stdout = Buffer.concat(stdoutChunks);
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${binary} exited with code ${code}: ${stderr.slice(-500)}`));
      }
    });

    if (input !== null && input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

export async function probeMedia(filePath, { ffprobe = defaultFfprobeBinary(), signal } = {}) {
  const abs = path.resolve(filePath);
  const { stdout } = await runMediaCommand(ffprobe, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    abs,
  ], { signal, timeoutMs: 20000 });
  const parsed = JSON.parse(stdout.toString('utf8'));
  const format = parsed.format || {};
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const durationSec = Number(format.duration) || Number(streams.find((s) => Number(s.duration) > 0)?.duration) || 0;
  return {
    filePath: abs,
    format,
    streams,
    durationMs: Math.max(0, Math.round(durationSec * 1000)),
  };
}

export async function decodeAudio(filePath, { ffmpeg = defaultFfmpegBinary(), sampleRate = 48000, channels = 1, signal, filter } = {}) {
  const abs = path.resolve(filePath);
  const { stdout } = await runMediaCommand(ffmpeg, [
    '-v', 'error',
    '-i', abs,
    ...(filter ? ['-af', filter] : []),
    '-f', 'f32le',
    '-acodec', 'pcm_f32le',
    '-ar', String(sampleRate),
    '-ac', String(channels),
    'pipe:1',
  ], { signal, maxBytes: 256 * 1024 * 1024 });
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4));
  return {
    sampleRate,
    channels,
    samples: new Float32Array(samples),
    durationMs: Math.round((samples.length / channels / sampleRate) * 1000),
  };
}

/**
 * Encodes Float32Array [-1, 1] interleaved PCM into a standard 16-bit PCM WAV Buffer.
 */
export function pcmToWav(samples, { sampleRate = 48000, channels = 1 } = {}) {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const v = Math.max(-1, Math.min(1, Number(samples[i]) || 0));
    buf.writeInt16LE(v < 0 ? Math.round(v * 32768) : Math.round(v * 32767), offset);
    offset += 2;
  }
  return buf;
}
