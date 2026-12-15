import { isLightBg, resolvePalette } from '../primitives/palette.js';

export function usesGrain(segment, palette) {
  const colors = resolvePalette(segment.palette || palette);
  return segment.primitive !== 'cvcap-stage' && !colors.light && !isLightBg(colors.bg);
}

// Bake one small, seeded alpha texture. At seek time only move the two CSS
// backgrounds, so the cost of generating noise is independent of the output size.
const SIZE = 128;

export function grainOpacity(value = 0) {
  const opacity = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 0.03) {
    throw new Error('filmGrain must be a number from 0 to 0.03.');
  }
  return opacity;
}

export async function makeGrainTexture(opacity) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(SIZE, SIZE);
  let seed = 0x5eeda11;
  for (let i = 0; i < image.data.length; i += 4) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    // Keep contrast low enough to preserve dark tones and limit JPEG entropy.
    const gray = (seed & 63) + ((seed >>> 8) & 63);
    image.data[i] = image.data[i + 1] = image.data[i + 2] = gray;
    image.data[i + 3] = 255 * opacity;
  }
  ctx.putImageData(image, 0, 0);
  const tile = new Image();
  tile.src = canvas.toDataURL();
  await tile.decode();
  return tile;
}

export function mountGrain(root, tile, opacity, fps) {
  // Keep the content and the two painted textures on independent planes. Updating
  // background-position would repaint the full gradient and noise on every seek.
  const backdrop = document.createElement('div');
  backdrop.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;';
  backdrop.style.background = root.style.background;
  root.style.background = 'transparent';
  root.style.position = 'relative';
  const grain = document.createElement('div');
  grain.style.cssText = 'position:absolute;will-change:transform;';
  grain.style.inset = '-' + SIZE + 'px 0 0 -' + SIZE + 'px';
  grain.style.backgroundImage = 'url("' + tile.src + '")';
  const glow = document.createElement('div');
  glow.style.cssText = 'position:absolute;inset:0;will-change:transform;';
  glow.style.background = 'radial-gradient(ellipse closest-side, rgba(184,206,255,' + opacity + '), transparent)';
  backdrop.append(grain, glow);
  root.before(backdrop);
  return (localMs) => {
    // Use shot-local time so moving an unchanged shot does not invalidate its cache.
    const frame = Math.round(localMs * fps / 1000);
    const offset = Math.imul(frame, 0x9e3779b1) >>> 0;
    grain.style.transform = 'translate(' + (offset % SIZE) + 'px,' + ((offset >>> 16) % SIZE) + 'px)';
    const x = 16 * Math.sin(localMs / 2450);
    const y = -6 + 12 * Math.cos(localMs / 3100);
    glow.style.transform = 'translate(' + x.toFixed(3) + '%,' + y.toFixed(3) + '%)';
  };
}
