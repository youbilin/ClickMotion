import { spawn } from 'node:child_process';

const MAX_FRAME_BYTES = 512 * 1024 * 1024;

function ffmpegPath() {
  return process.env.CLICKVIDEO_FFMPEG_PATH?.trim() || 'ffmpeg';
}

export function ffv1EncoderArguments(width, height, nominalFps, outputPath) {
  return [
    '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`,
    '-r', String(nominalFps), '-i', 'pipe:0', '-an', '-c:v', 'ffv1', '-level', '3',
    '-coder', '1', '-context', '1', '-g', '1', '-slices', '16', '-slicecrc', '1',
    '-pix_fmt', 'rgba', '-fps_mode', 'cfr', '-f', 'matroska', outputPath,
  ];
}

export function startFfv1Encoder({ outputPath, width, height, nominalFps }) {
  if (width < 2 || height < 2 || nominalFps <= 0) throw new Error('Invalid FFV1 encoder dimensions or frame rate.');
  const child = spawn(ffmpegPath(), ffv1EncoderArguments(width, height, nominalFps, outputPath), {
    stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const closePromise = new Promise((resolve, reject) => {
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`FFV1 encoder failed (${code ?? `signal ${signal}`}): ${stderr.trim() || 'unknown error'}`));
    });
    child.once('error', reject);
  });
  let writeChain = Promise.resolve();
  return {
    writeFrame(rgba, expectedBytes) {
      if (!rgba || rgba.length < expectedBytes) return Promise.reject(new Error(`FFV1 RGBA frame too small: ${rgba?.length || 0} < ${expectedBytes}`));
      const bytes = Buffer.from(rgba.buffer, rgba.byteOffset, expectedBytes);
      writeChain = writeChain.then(async () => {
        if (!child.stdin.write(bytes)) await new Promise((resolve, reject) => {
          child.stdin.once('drain', resolve);
          child.stdin.once('error', reject);
        });
      });
      return writeChain;
    },
    async finish() {
      await writeChain;
      child.stdin.end();
      await closePromise;
    },
    async abort() {
      child.stdin.destroy();
      child.kill();
      try { await closePromise; } catch { /* preserve original failure */ }
    },
  };
}

export async function decodeFfv1Frame({ mkvPath, timeMs, width, height }) {
  const frameBytes = width * height * 4;
  if (!Number.isSafeInteger(frameBytes) || frameBytes <= 0 || frameBytes > MAX_FRAME_BYTES) throw new Error(`Invalid FFV1 output dimensions ${width}x${height}`);
  const sec = (Math.max(0, Number(timeMs) || 0) / 1000).toFixed(6);
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), ['-v', 'error', '-ss', sec, '-i', mkvPath, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(`FFV1 seek failed (${code}): ${stderr.trim()}`));
      const output = Buffer.concat(chunks);
      if (output.length < frameBytes) return reject(new Error(`Incomplete FFV1 frame buffer: ${output.length} < ${frameBytes}`));
      resolve(new Uint8Array(output.buffer, output.byteOffset, frameBytes));
    });
  });
}
