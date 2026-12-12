/**
 * ClickVideo Universal Surface, Lighting & Canvas-Icon Primitives (`cv/kit`).
 * 100% domain-agnostic — reused in every video to replace flat demo `roundRect` styling
 * with studio-grade specular glass/paper surfaces, volumetric beams, deterministic film grain,
 * and direct Canvas2D rendering of all 250 offline Lucide vector icons.
 */

import { LUCIDE_ICONS, resolveIconName } from 'cv/icons';
import { seededRandom } from './choreo.js';

const grainCache = new Map();
const patternCache = new WeakMap();
const path2dCache = new Map();

function getGrainPattern(ctx, dark = false) {
  const key = dark ? 'dark' : 'light';
  let byCtx = patternCache.get(ctx);
  if (!byCtx) { byCtx = {}; patternCache.set(ctx, byCtx); }
  if (byCtx[key]) return byCtx[key];
  let tile = grainCache.get(key);
  if (!tile) {
    tile = document.createElement('canvas');
    tile.width = 128;
    tile.height = 128;
    const tg = tile.getContext('2d');
    const img = tg.createImageData(128, 128);
    const d = img.data;
    for (let i = 0; i < 128 * 128; i += 1) {
      const v = seededRandom(dark ? 701 : 709, i);
      const bright = v > 0.5 ? (dark ? 255 : 220) : (dark ? 0 : 40);
      const a = Math.round((Math.abs(v - 0.5) * 2) * (dark ? 11 : 9));
      d[i * 4] = bright;
      d[i * 4 + 1] = bright;
      d[i * 4 + 2] = bright;
      d[i * 4 + 3] = a;
    }
    tg.putImageData(img, 0, 0);
    grainCache.set(key, tile);
  }
  byCtx[key] = ctx.createPattern(tile, 'repeat');
  return byCtx[key];
}

/**
 * Draw a broadcast-grade studio panel (warm editorial paper or deep frosted glass)
 * with dual-layer contact/ambient shadows, subtle vertical gradient sheen, and a 1px top specular rim.
 */
export function drawSurfacePanel(ctx, x, y, w, h, r = 24, {
  dark = false,
  fillTop = null,
  fillBottom = null,
  borderColor = null,
  accentRim = null,
  shadow = true,
  specular = true,
} = {}) {
  ctx.save();
  const topCol = fillTop || (dark ? 'rgba(30, 41, 59, 0.90)' : 'rgba(255, 253, 249, 0.96)');
  const botCol = fillBottom || (dark ? 'rgba(15, 23, 42, 0.95)' : 'rgba(248, 244, 236, 0.96)');
  const strokeCol = borderColor || (dark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(148, 134, 114, 0.28)');

  // Ambient soft shadow
  if (shadow) {
    ctx.shadowColor = dark ? 'rgba(2, 6, 23, 0.52)' : 'rgba(62, 48, 32, 0.12)';
    ctx.shadowBlur = dark ? 24 : 20;
    ctx.shadowOffsetY = dark ? 14 : 11;
  }
  const grad = ctx.createLinearGradient(x, y, x, y + h);
  grad.addColorStop(0, topCol);
  grad.addColorStop(1, botCol);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();

  // Contact tight shadow reset before crisp stroke
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = strokeCol;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 1px inner top specular highlight rim (glass / paper sheen)
  if (specular) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x + 1, y + 1, w - 2, h - 2, Math.max(2, r - 1));
    ctx.clip();
    const rimGrad = ctx.createLinearGradient(x, y, x + w, y);
    const rim = accentRim || (dark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.92)');
    rimGrad.addColorStop(0, 'rgba(255,255,255,0)');
    rimGrad.addColorStop(0.22, rim);
    rimGrad.addColorStop(0.78, rim);
    rimGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + r * 0.5, y + 1.5);
    ctx.lineTo(x + w - r * 0.5, y + 1.5);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

/**
 * Multi-pass volumetric optical light beam (outer bloom + core + crisp white inner filament).
 */
export function drawGlowBeam(ctx, tracePathFn, {
  color = '#07C160',
  width = 6,
  glowWidth = null,
  coreColor = 'rgba(255, 255, 255, 0.72)',
  alpha = 1,
} = {}) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Pass 1: Soft outer volumetric halo
  ctx.globalAlpha = alpha * 0.22;
  ctx.strokeStyle = color;
  ctx.lineWidth = glowWidth || width * 3.2;
  ctx.beginPath();
  tracePathFn(ctx);
  ctx.stroke();
  // Pass 2: Saturated body
  ctx.globalAlpha = alpha * 0.92;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  tracePathFn(ctx);
  ctx.stroke();
  // Pass 3: Crisp bright center filament
  ctx.globalAlpha = alpha * 0.85;
  ctx.strokeStyle = coreColor;
  ctx.lineWidth = Math.max(1.5, width * 0.34);
  ctx.beginPath();
  tracePathFn(ctx);
  ctx.stroke();
  ctx.restore();
}

const finishOverlayCache = new Map();

/**
 * Deterministic film/paper finish pass: subtle directional studio light wash,
 * crisp micro-grain texture, and gentle edge vignette (cached per resolution/options for 1-blit speed).
 */
export function drawFilmFinish(ctx, W = 1920, H = 1080, {
  dark = false,
  grain = true,
  vignette = 0.26,
  lightWash = true,
} = {}) {
  const cacheKey = `${W}x${H}:${dark ? 1 : 0}:${grain ? 1 : 0}:${vignette}:${lightWash ? 1 : 0}`;
  let overlay = finishOverlayCache.get(cacheKey);
  if (!overlay) {
    overlay = document.createElement('canvas');
    overlay.width = W;
    overlay.height = H;
    const og = overlay.getContext('2d');
    if (lightWash) {
      const lw = og.createRadialGradient(W * 0.32, H * 0.14, 40, W * 0.45, H * 0.3, W * 0.85);
      if (dark) {
        lw.addColorStop(0, 'rgba(56, 189, 248, 0.06)');
        lw.addColorStop(0.5, 'rgba(7, 193, 96, 0.025)');
        lw.addColorStop(1, 'rgba(2, 6, 23, 0)');
      } else {
        lw.addColorStop(0, 'rgba(255, 250, 238, 0.36)');
        lw.addColorStop(1, 'rgba(255, 248, 235, 0)');
      }
      og.fillStyle = lw;
      og.fillRect(0, 0, W, H);
    }
    if (vignette > 0) {
      const vg = og.createRadialGradient(W * 0.5, H * 0.46, W * 0.26, W * 0.5, H * 0.5, W * 0.72);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, dark ? `rgba(2, 6, 23, ${(vignette * 1.15).toFixed(3)})` : `rgba(120, 96, 68, ${(vignette * 0.55).toFixed(3)})`);
      og.fillStyle = vg;
      og.fillRect(0, 0, W, H);
    }
    if (grain) {
      const pat = getGrainPattern(og, dark);
      if (pat) {
        og.fillStyle = pat;
        og.fillRect(0, 0, W, H);
      }
    }
    finishOverlayCache.set(cacheKey, overlay);
  }
  ctx.drawImage(overlay, 0, 0);
}

/**
 * Draw any of the 250 offline Lucide vector icons cleanly onto Canvas2D.
 */
export function drawLucideIcon(ctx, name, cx, cy, size = 28, {
  color = '#FFFFFF',
  strokeWidth = 2,
  alpha = 1,
} = {}) {
  const key = resolveIconName(name);
  const nodes = LUCIDE_ICONS[key];
  if (!nodes) return;
  const scale = size / 24;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(scale, scale);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const [tag, attrs] of nodes) {
    if (tag === 'path' && attrs.d) {
      let p2d = path2dCache.get(attrs.d);
      if (!p2d) { p2d = new Path2D(attrs.d); path2dCache.set(attrs.d, p2d); }
      ctx.stroke(p2d);
    } else if (tag === 'circle') {
      ctx.beginPath();
      ctx.arc(Number(attrs.cx || 0), Number(attrs.cy || 0), Number(attrs.r || 0), 0, Math.PI * 2);
      if (attrs.fill === 'currentColor') ctx.fill(); else ctx.stroke();
    } else if (tag === 'rect') {
      ctx.beginPath();
      ctx.roundRect(Number(attrs.x || 0), Number(attrs.y || 0), Number(attrs.width || 0), Number(attrs.height || 0), Number(attrs.rx || 0));
      ctx.stroke();
    } else if (tag === 'line') {
      ctx.beginPath();
      ctx.moveTo(Number(attrs.x1 || 0), Number(attrs.y1 || 0));
      ctx.lineTo(Number(attrs.x2 || 0), Number(attrs.y2 || 0));
      ctx.stroke();
    } else if (tag === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(Number(attrs.cx || 0), Number(attrs.cy || 0), Number(attrs.rx || 0), Number(attrs.ry || 0), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (tag === 'polyline' && attrs.points) {
      const nums = attrs.points.trim().split(/[\s,]+/).map(Number);
      if (nums.length >= 4) {
        ctx.beginPath();
        ctx.moveTo(nums[0], nums[1]);
        for (let i = 2; i < nums.length; i += 2) ctx.lineTo(nums[i], nums[i + 1]);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}
