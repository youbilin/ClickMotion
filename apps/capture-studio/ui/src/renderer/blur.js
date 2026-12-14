// Separable Gaussian. Limit the kernel to pixels inside the selection.
const weights = Array.from({ length: 37 }, (_, i) => Math.exp(-((i - 18) ** 2) / 72));
const sum = weights.reduce((a, b) => a + b);

export function blurRegion(data, w, h) {
  const tmp = new Uint8ClampedArray(data.length);
  function pass(src, dst, vertical) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < weights.length; i++) {
          const cx = vertical ? x : Math.max(0, Math.min(w - 1, x + i - 18));
          const cy = vertical ? Math.max(0, Math.min(h - 1, y + i - 18)) : y;
          const j = (cy * w + cx) * 4;
          r += src[j] * weights[i];
          g += src[j + 1] * weights[i];
          b += src[j + 2] * weights[i];
        }
        const k = (y * w + x) * 4;
        dst[k] = r / sum;
        dst[k + 1] = g / sum;
        dst[k + 2] = b / sum;
      }
    }
  }
  pass(data, tmp, false);
  pass(tmp, data, true);
}
