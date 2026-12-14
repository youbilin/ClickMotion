let nodeCanvasModulePromise = null;

async function tryLoadNodeCanvas() {
  if (globalThis.__CVCAP_NODE_CANVAS__) return globalThis.__CVCAP_NODE_CANVAS__;
  if (typeof process === 'undefined' || !process.versions?.node) return null;
  if (!nodeCanvasModulePromise) {
    nodeCanvasModulePromise = (async () => {
      const { createRequire } = await import('node:module');
      const { existsSync } = await import('node:fs');
      const { dirname, resolve } = await import('node:path');
      const { fileURLToPath } = await import('node:url');

      const here = dirname(fileURLToPath(import.meta.url));
      const candidates = [
        resolve(here, '../../package.json'),
        resolve(process.cwd(), 'package.json'),
      ];
      if (process.argv[1]) {
        try {
          candidates.push(resolve(process.argv[1]));
        } catch {
          // ignore invalid argv[1]
        }
      }

      for (const pkgPath of candidates) {
        if (!existsSync(pkgPath)) continue;
        try {
          const req = createRequire(pkgPath);
          const mod = req('@napi-rs/canvas');
          if (mod?.createCanvas && mod?.loadImage) return mod;
        } catch {
          // Try next caller resolution boundary; falls back cleanly to ffmpeg libwebp.
        }
      }
      return null;
    })();
  }
  return nodeCanvasModulePromise;
}

async function encodeWebpViaFfmpeg(rgba, width, height) {
  const { spawn } = await import('node:child_process');
  const ffmpeg = process.env.CLICKVIDEO_FFMPEG_PATH?.trim() || 'ffmpeg';
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      [
        '-v', 'error',
        '-f', 'rawvideo',
        '-pix_fmt', 'rgba',
        '-s', `${width}x${height}`,
        '-i', 'pipe:0',
        '-frames:v', '1',
        '-c:v', 'libwebp',
        '-lossless', '1',
        '-compression_level', '2',
        '-f', 'webp',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    const out = [];
    let err = '';
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => { err += c.toString(); });
    child.on('error', (e) => reject(new Error(`ffmpeg unavailable for WebP encoding: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve(new Uint8Array(Buffer.concat(out)));
      else reject(new Error(`ffmpeg WebP encode failed (${code}): ${err.trim()}`));
    });
    child.stdin.end(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength));
  });
}

async function decodeWebpViaFfmpeg(bytes) {
  const { spawn } = await import('node:child_process');
  const ffmpeg = process.env.CLICKVIDEO_FFMPEG_PATH?.trim() || 'ffmpeg';
  // Parse VP8X/VP8L dimensions or let ffprobe/ffmpeg handle; parse VP8L canvas size cleanly when possible,
  // or output PNG/raw via ffmpeg. Easiest deterministic approach: probe header or decode to PAM/PPM/PNG.
  // Actually ffmpeg `-f image2pipe -vcodec libwebp` -> `-f rawvideo -pix_fmt rgba` works directly; read dims via ffprobe or header.
  const dims = readWebpDimensions(bytes);
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      ['-v', 'error', '-f', 'webp_pipe', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    const out = [];
    let err = '';
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => { err += c.toString(); });
    child.on('error', (e) => reject(new Error(`ffmpeg unavailable for WebP decoding: ${e.message}`)));
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg WebP decode failed (${code}): ${err.trim()}`));
        return;
      }
      const buf = Buffer.concat(out);
      const rgba = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      let width = dims?.width || 0;
      let height = dims?.height || 0;
      if (!width || !height) {
        throw new Error('Unable to determine decoded WebP dimensions.');
      }
      resolve({ rgba, width, height });
    });
    child.stdin.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  });
}

/** Extracts width & height from RIFF WEBP (VP8X, VP8L, or VP8) headers. */
export function readWebpDimensions(bytes) {
  if (!bytes || bytes.length < 30) return null;
  if (bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46) return null;
  if (bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) return null;
  const tag = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (tag === 'VP8X' && bytes.length >= 30) {
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return { width, height };
  }
  if (tag === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
    const b0 = bytes[21];
    const b1 = bytes[22];
    const b2 = bytes[23];
    const b3 = bytes[24];
    const width = 1 + (b0 | ((b1 & 0x3f) << 8));
    const height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
    return { width, height };
  }
  if (tag === 'VP8 ' && bytes.length >= 30) {
    const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
    const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
    return { width, height };
  }
  return null;
}

/**
 * Lossless WebP encoder for RGBA buffers (works in Node via @napi-rs/canvas or ffmpeg, and Browser).
 * @param {Uint8Array | Uint8ClampedArray} rgba
 * @param {number} width
 * @param {number} height
 * @returns {Promise<Uint8Array>}
 */
export async function encodeWebp(rgba, width, height) {
  const w = width | 0;
  const h = height | 0;
  if (w <= 0 || h <= 0) throw new Error(`Invalid WebP dimensions: ${width}x${height}`);
  if (!rgba || rgba.length < w * h * 4) {
    throw new Error(`RGBA buffer too small for ${w}x${h}`);
  }

  const canvasMod = await tryLoadNodeCanvas();
  if (canvasMod) {
    const canvas = canvasMod.createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(w, h);
    imgData.data.set(rgba.subarray(0, w * h * 4));
    ctx.putImageData(imgData, 0, 0);
    const encoded = await canvas.encode('webp', 100);
    return new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  }

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    const imgData = new ImageData(new Uint8ClampedArray(rgba.subarray(0, w * h * 4)), w, h);
    ctx.putImageData(imgData, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 1 });
    return new Uint8Array(await blob.arrayBuffer());
  }

  if (typeof process !== 'undefined' && process.versions?.node) {
    return encodeWebpViaFfmpeg(rgba, w, h);
  }

  throw new Error('No lossless WebP encoder available in this environment.');
}

/**
 * Lossless WebP decoder returning RGBA pixels (works in Browser and Node).
 * @param {Uint8Array} bytes
 * @returns {Promise<{ rgba: Uint8Array, width: number, height: number }>}
 */
export async function decodeWebp(bytes) {
  if (!bytes || bytes.length < 16) {
    throw new Error('WebP buffer too short.');
  }

  // Browser path (fast GPU/native ImageBitmap)
  if (typeof createImageBitmap === 'function' && typeof Blob !== 'undefined') {
    const blob = new Blob([bytes], { type: 'image/webp' });
    const bitmap = await createImageBitmap(blob);
    const w = bitmap.width;
    const h = bitmap.height;
    let ctx;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(w, h);
      ctx = canvas.getContext('2d');
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      ctx = canvas.getContext('2d');
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close?.();
    const imgData = ctx.getImageData(0, 0, w, h);
    return {
      rgba: new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength),
      width: w,
      height: h,
    };
  }

  // Node path via @napi-rs/canvas
  const canvasMod = await tryLoadNodeCanvas();
  if (canvasMod) {
    const buf = Buffer.isBuffer(bytes)
      ? bytes
      : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const img = await canvasMod.loadImage(buf);
    const w = img.width;
    const h = img.height;
    const canvas = canvasMod.createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const imgData = ctx.getImageData(0, 0, w, h);
    return {
      rgba: new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength),
      width: w,
      height: h,
    };
  }

  return decodeWebpViaFfmpeg(bytes);
}
