const QOI_OP_INDEX = 0x00;
const QOI_OP_DIFF = 0x40;
const QOI_OP_LUMA = 0x80;
const QOI_OP_RUN = 0xc0;
const QOI_OP_RGB = 0xfe;
const QOI_OP_RGBA = 0xff;
const QOI_MASK_2 = 0xc0;

const QOI_HEADER_SIZE = 14;
const QOI_PADDING_SIZE = 8;

function signedByte(v) {
  return ((v & 0xff) << 24) >> 24;
}

/**
 * Lossless QOI (Quite OK Image) encoder for RGBA buffers (works in Node and Browser).
 * @param {Uint8Array | Uint8ClampedArray} rgba
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array}
 */
export function encodeQoi(rgba, width, height) {
  const w = width | 0;
  const h = height | 0;
  if (w <= 0 || h <= 0) {
    throw new Error(`Invalid QOI dimensions: ${width}x${height}`);
  }
  const pixelCount = w * h;
  if (!rgba || rgba.length < pixelCount * 4) {
    throw new Error(`RGBA buffer too small for ${w}x${h}: ${rgba?.length || 0}`);
  }

  const maxSize = QOI_HEADER_SIZE + pixelCount * 5 + QOI_PADDING_SIZE;
  const out = new Uint8Array(maxSize);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  // Magic 'qoif'
  out[0] = 0x71;
  out[1] = 0x6f;
  out[2] = 0x69;
  out[3] = 0x66;
  view.setUint32(4, w >>> 0, false);
  view.setUint32(8, h >>> 0, false);
  out[12] = 4; // RGBA
  out[13] = 0; // sRGB with linear alpha

  let p = QOI_HEADER_SIZE;
  const indexR = new Uint8Array(64);
  const indexG = new Uint8Array(64);
  const indexB = new Uint8Array(64);
  const indexA = new Uint8Array(64);

  let pr = 0;
  let pg = 0;
  let pb = 0;
  let pa = 255;
  let run = 0;

  const totalBytes = pixelCount * 4;
  const lastOffset = totalBytes - 4;

  for (let offset = 0; offset < totalBytes; offset += 4) {
    const r = rgba[offset];
    const g = rgba[offset + 1];
    const b = rgba[offset + 2];
    const a = rgba[offset + 3];

    if (r === pr && g === pg && b === pb && a === pa) {
      run += 1;
      if (run === 62 || offset === lastOffset) {
        out[p++] = QOI_OP_RUN | (run - 1);
        run = 0;
      }
      continue;
    }

    if (run > 0) {
      out[p++] = QOI_OP_RUN | (run - 1);
      run = 0;
    }

    const idx = (r * 3 + g * 5 + b * 7 + a * 11) & 63;
    if (indexR[idx] === r && indexG[idx] === g && indexB[idx] === b && indexA[idx] === a) {
      out[p++] = QOI_OP_INDEX | idx;
    } else {
      indexR[idx] = r;
      indexG[idx] = g;
      indexB[idx] = b;
      indexA[idx] = a;

      if (a === pa) {
        const vr = signedByte(r - pr);
        const vg = signedByte(g - pg);
        const vb = signedByte(b - pb);

        const vgR = vr - vg;
        const vgB = vb - vg;

        if (vr > -3 && vr < 2 && vg > -3 && vg < 2 && vb > -3 && vb < 2) {
          out[p++] = QOI_OP_DIFF | ((vr + 2) << 4) | ((vg + 2) << 2) | (vb + 2);
        } else if (vgR > -9 && vgR < 8 && vg > -33 && vg < 32 && vgB > -9 && vgB < 8) {
          out[p++] = QOI_OP_LUMA | (vg + 32);
          out[p++] = ((vgR + 8) << 4) | (vgB + 8);
        } else {
          out[p++] = QOI_OP_RGB;
          out[p++] = r;
          out[p++] = g;
          out[p++] = b;
        }
      } else {
        out[p++] = QOI_OP_RGBA;
        out[p++] = r;
        out[p++] = g;
        out[p++] = b;
        out[p++] = a;
      }
    }

    pr = r;
    pg = g;
    pb = b;
    pa = a;
  }

  // 8-byte end marker: 7 zeros + 1
  for (let i = 0; i < 7; i += 1) out[p++] = 0;
  out[p++] = 1;

  return out.subarray(0, p);
}

/**
 * Lossless QOI decoder returning RGBA pixels (works in Node and Browser).
 * @param {Uint8Array} bytes
 * @returns {{ rgba: Uint8Array, width: number, height: number }}
 */
export function decodeQoi(bytes) {
  if (!bytes || bytes.length < QOI_HEADER_SIZE + QOI_PADDING_SIZE) {
    throw new Error('QOI buffer too short.');
  }
  if (bytes[0] !== 0x71 || bytes[1] !== 0x6f || bytes[2] !== 0x69 || bytes[3] !== 0x66) {
    throw new Error('Invalid QOI magic header.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(4, false);
  const height = view.getUint32(8, false);
  const channels = bytes[12];
  if (width === 0 || height === 0 || (channels !== 3 && channels !== 4)) {
    throw new Error(`Invalid QOI header dimensions/channels: ${width}x${height} ch=${channels}`);
  }

  const pixelCount = width * height;
  if (pixelCount * 4 > 512 * 1024 * 1024) throw new Error('Oversized QOI dimensions.');
  const chunksEnd = bytes.length - QOI_PADDING_SIZE;
  if (view.getUint32(chunksEnd) !== 0 || view.getUint32(chunksEnd + 4) !== 1) {
    throw new Error('Invalid QOI end marker.');
  }
  if (chunksEnd - QOI_HEADER_SIZE < Math.ceil(pixelCount / 62)) {
    throw new Error('Truncated QOI pixel data.');
  }
  const rgba = new Uint8Array(pixelCount * 4);
  const indexR = new Uint8Array(64);
  const indexG = new Uint8Array(64);
  const indexB = new Uint8Array(64);
  const indexA = new Uint8Array(64);

  let r = 0;
  let g = 0;
  let b = 0;
  let a = 255;
  let run = 0;
  let p = QOI_HEADER_SIZE;

  for (let offset = 0; offset < pixelCount * 4; offset += 4) {
    if (run > 0) {
      run -= 1;
    } else if (p < chunksEnd) {
      const b1 = bytes[p++];
      if (b1 === QOI_OP_RGB) {
        if (p + 3 > chunksEnd) throw new Error('Truncated QOI_OP_RGB.');
        r = bytes[p++];
        g = bytes[p++];
        b = bytes[p++];
      } else if (b1 === QOI_OP_RGBA) {
        if (p + 4 > chunksEnd) throw new Error('Truncated QOI_OP_RGBA.');
        r = bytes[p++];
        g = bytes[p++];
        b = bytes[p++];
        a = bytes[p++];
      } else {
        const tag = b1 & QOI_MASK_2;
        if (tag === QOI_OP_INDEX) {
          const idx = b1 & 0x3f;
          r = indexR[idx];
          g = indexG[idx];
          b = indexB[idx];
          a = indexA[idx];
        } else if (tag === QOI_OP_DIFF) {
          r = (r + ((b1 >> 4) & 0x03) - 2) & 0xff;
          g = (g + ((b1 >> 2) & 0x03) - 2) & 0xff;
          b = (b + (b1 & 0x03) - 2) & 0xff;
        } else if (tag === QOI_OP_LUMA) {
          if (p >= chunksEnd) throw new Error('Truncated QOI_OP_LUMA.');
          const b2 = bytes[p++];
          const vg = (b1 & 0x3f) - 32;
          r = (r + vg - 8 + ((b2 >> 4) & 0x0f)) & 0xff;
          g = (g + vg) & 0xff;
          b = (b + vg - 8 + (b2 & 0x0f)) & 0xff;
        } else if (tag === QOI_OP_RUN) {
          run = b1 & 0x3f;
        }
      }

      const idx = (r * 3 + g * 5 + b * 7 + a * 11) & 63;
      indexR[idx] = r;
      indexG[idx] = g;
      indexB[idx] = b;
      indexA[idx] = a;
    } else {
      throw new Error('Truncated QOI pixel data.');
    }

    rgba[offset] = r;
    rgba[offset + 1] = g;
    rgba[offset + 2] = b;
    rgba[offset + 3] = a;
  }

  if (run || p !== chunksEnd) throw new Error('QOI pixel count mismatch.');
  return { rgba, width, height };
}
