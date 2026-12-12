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

/**
 * Dual-pass physical contact shadow (tight ambient-occlusion core + soft penumbra)
 * to ground 2D illustrated subjects, hardware modules, and callout frames.
 */
export function drawContactShadow(ctx, cx, cy, rx, ry = rx * 0.28, {
  opacity = 0.28,
  color = '10, 16, 28',
} = {}) {
  if (!ctx || rx <= 0 || ry <= 0 || opacity <= 0.001) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);

  // Outer soft ambient penumbra
  const outer = ctx.createRadialGradient(0, 0, rx * 0.08, 0, 0, rx);
  outer.addColorStop(0, `rgba(${color}, ${(opacity * 0.72).toFixed(3)})`);
  outer.addColorStop(0.55, `rgba(${color}, ${(opacity * 0.24).toFixed(3)})`);
  outer.addColorStop(1, `rgba(${color}, 0)`);
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.fill();

  // Inner tight contact AO
  const coreR = rx * 0.58;
  const inner = ctx.createRadialGradient(0, 0, 0, 0, 0, coreR);
  inner.addColorStop(0, `rgba(${color}, ${Math.min(0.95, opacity).toFixed(3)})`);
  inner.addColorStop(1, `rgba(${color}, 0)`);
  ctx.fillStyle = inner;
  ctx.beginPath();
  ctx.arc(0, 0, coreR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

const texTileCache = new Map();

function getSurfaceTextureTile(kind, { lineColor, spacing, seed }) {
  const key = `${kind}:${lineColor}:${spacing}:${seed}`;
  if (texTileCache.has(key)) return texTileCache.get(key);
  const s = Math.max(16, Math.min(128, Math.round(spacing * 4)));
  const tile = document.createElement('canvas');
  tile.width = s;
  tile.height = s;
  const g = tile.getContext('2d');
  g.strokeStyle = lineColor;
  g.fillStyle = lineColor;

  if (kind === 'drafting-grid') {
    g.lineWidth = 1;
    g.beginPath();
    for (let p = 0; p < s; p += spacing) {
      g.moveTo(p + 0.5, 0); g.lineTo(p + 0.5, s);
      g.moveTo(0, p + 0.5); g.lineTo(s, p + 0.5);
    }
    g.stroke();
  } else if (kind === 'fine-hatch' || kind === 'cross-hatch') {
    g.lineWidth = 1;
    g.beginPath();
    for (let p = -s; p < s * 2; p += spacing) {
      g.moveTo(p, 0); g.lineTo(p + s, s);
      if (kind === 'cross-hatch') {
        g.moveTo(p + s, 0); g.lineTo(p, s);
      }
    }
    g.stroke();
  } else if (kind === 'dot-matrix') {
    const r = Math.max(0.9, spacing * 0.11);
    for (let y = spacing * 0.5; y < s; y += spacing) {
      for (let x = spacing * 0.5; x < s; x += spacing) {
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      }
    }
  } else if (kind === 'brushed') {
    g.lineWidth = 1;
    for (let y = 0; y < s; y += 2) {
      g.globalAlpha = 0.25 + seededRandom(seed, y * 5) * 0.75;
      g.beginPath();
      g.moveTo(0, y + 0.5);
      g.lineTo(s, y + 0.5);
      g.stroke();
    }
  } else {
    // 'paper-fiber' subtle organic editorial fibers
    g.lineWidth = 0.8;
    const count = Math.max(12, Math.round(s * 0.45));
    for (let i = 0; i < count; i += 1) {
      const x = seededRandom(seed, i * 4) * s;
      const y = seededRandom(seed, i * 4 + 1) * s;
      const ang = seededRandom(seed, i * 4 + 2) * Math.PI * 2;
      const len = 3 + seededRandom(seed, i * 4 + 3) * 8;
      g.globalAlpha = 0.22 + seededRandom(seed + 7, i) * 0.5;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      g.stroke();
    }
  }
  texTileCache.set(key, tile);
  return tile;
}

/**
 * Clips to any user-traced Canvas2D path and fills it with a base tone + deterministic
 * procedural surface pattern ('drafting-grid' | 'fine-hatch' | 'cross-hatch' | 'dot-matrix' | 'brushed' | 'paper-fiber').
 */
export function drawTexturedFill(ctx, tracePathFn, {
  kind = 'fine-hatch',
  fillColor = null,
  lineColor = 'rgba(148, 163, 184, 0.18)',
  spacing = 12,
  alpha = 1,
  seed = 313,
} = {}) {
  if (!ctx || typeof tracePathFn !== 'function') return;
  ctx.save();
  ctx.beginPath();
  tracePathFn(ctx);
  if (fillColor) {
    ctx.fillStyle = fillColor;
    ctx.fill();
  }
  ctx.clip();
  const tile = getSurfaceTextureTile(kind, { lineColor, spacing: Math.max(4, spacing), seed });
  const pattern = ctx.createPattern(tile, 'repeat');
  if (pattern) {
    ctx.globalAlpha *= alpha;
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, ctx.canvas?.width || 4096, ctx.canvas?.height || 4096);
  }
  ctx.restore();
}

/**
 * Directional 2-pass specular bevel rim (top-left catch light + bottom-right recessed shade)
 * giving 2D mechanical/editorial shapes physical thickness.
 */
export function drawBevelStroke(ctx, tracePathFn, {
  lightColor = 'rgba(255, 255, 255, 0.42)',
  darkColor = 'rgba(2, 6, 23, 0.34)',
  width = 1.5,
  offset = 0.9,
} = {}) {
  if (!ctx || typeof tracePathFn !== 'function') return;
  ctx.save();
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  ctx.save();
  ctx.translate(offset, offset);
  ctx.strokeStyle = darkColor;
  ctx.beginPath();
  tracePathFn(ctx);
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.translate(-offset * 0.7, -offset * 0.7);
  ctx.strokeStyle = lightColor;
  ctx.beginPath();
  tracePathFn(ctx);
  ctx.stroke();
  ctx.restore();

  ctx.restore();
}

/**
 * Draws a crisp engineering/editorial 2-segment elbow leader callout with target reticle.
 */
export function drawTechnicalCallout(ctx, anchor, labelPos, {
  title = '',
  sub = '',
  accent = '#38BDF8',
  dark = true,
  fontPx = 20,
  alpha = 1,
} = {}) {
  if (!ctx || !anchor || !labelPos || alpha <= 0.02) return;
  const ax = anchor.x ?? anchor[0] ?? 0;
  const ay = anchor.y ?? anchor[1] ?? 0;
  const lx = labelPos.x ?? labelPos[0] ?? 0;
  const ly = labelPos.y ?? labelPos[1] ?? 0;
  const toRight = lx >= ax;
  const elbowX = ax + Math.sign(lx - ax || 1) * Math.min(Math.abs(lx - ax) * 0.45, Math.abs(ly - ay) * 0.75);

  ctx.save();
  ctx.globalAlpha *= alpha;

  // Target reticle + elbow leader line
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  ctx.arc(ax, ay, 5.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(ax, ay, 2.4, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(elbowX, ly);
  ctx.lineTo(lx, ly);
  ctx.stroke();

  // Crisp aligned label text
  const pad = 10;
  const textX = toRight ? lx + pad : lx - pad;
  ctx.textAlign = toRight ? 'left' : 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `700 ${fontPx}px "Noto Sans SC", "Inter", sans-serif`;
  ctx.fillStyle = dark ? '#F8FAFC' : '#181C20';
  ctx.fillText(title, textX, ly - (sub ? 5 : -Math.round(fontPx * 0.34)));

  if (sub) {
    ctx.font = `600 ${Math.max(14, Math.round(fontPx * 0.72))}px "IBM Plex Mono", "Noto Sans SC", monospace`;
    ctx.fillStyle = dark ? '#94A3B8' : '#57606A';
    ctx.fillText(sub, textX, ly + Math.round(fontPx * 0.85));
  }
  ctx.restore();
}

/**
 * Draws a calibrated engineering/editorial tick scale ruler (horizontal or vertical).
 */
export function drawScaleRuler(ctx, x, y, length, {
  orientation = 'horizontal',
  ticks = 20,
  majorEvery = 5,
  tickSize = 8,
  majorSize = 15,
  color = 'rgba(148, 163, 184, 0.55)',
  labelColor = 'rgba(203, 213, 225, 0.78)',
  fontPx = 14,
  labelFn = null,
} = {}) {
  if (!ctx || length <= 0 || ticks < 1) return;
  const horiz = orientation !== 'vertical';
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = labelColor;
  ctx.lineWidth = 1.25;
  ctx.font = `600 ${fontPx}px "IBM Plex Mono", monospace`;
  ctx.textAlign = horiz ? 'center' : 'right';
  ctx.textBaseline = horiz ? 'top' : 'middle';

  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(horiz ? x + length : x, horiz ? y : y + length);
  for (let i = 0; i <= ticks; i += 1) {
    const pos = (i / ticks) * length;
    const isMajor = majorEvery > 0 && i % majorEvery === 0;
    const sz = isMajor ? majorSize : tickSize;
    if (horiz) {
      ctx.moveTo(x + pos, y);
      ctx.lineTo(x + pos, y - sz);
    } else {
      ctx.moveTo(x, y + pos);
      ctx.lineTo(x + sz, y + pos);
    }
  }
  ctx.stroke();

  if (typeof labelFn === 'function') {
    for (let i = 0; i <= ticks; i += majorEvery || 1) {
      const text = labelFn(i, i / ticks);
      if (text == null || text === '') continue;
      const pos = (i / ticks) * length;
      if (horiz) ctx.fillText(String(text), x + pos, y + 6);
      else ctx.fillText(String(text), x - 8, y + pos);
    }
  }
  ctx.restore();
}
