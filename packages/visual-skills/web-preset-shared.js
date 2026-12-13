/**
 * ClickVideo V10 Canvas2D & `cv/web-stage` Shared Preset Helpers.
 */

import { clamp01 } from 'cv/kit';

export const V10_THEMES = Object.freeze([
  'obsidian-glass',
  'apple-ceramic',
  'editorial-paper',
  'cyber-terminal',
  'blueprint-chalk',
  'kinetic-punch',
  'warm-studio',
  'broadcast-data',
  'painted-ink',
]);

function parseHexRgb(hex) {
  if (typeof hex !== 'string') return null;
  let clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) clean = clean.split('').map((ch) => ch + ch).join('');
  if (clean.length !== 6 || !/^[0-9a-f]+$/i.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function hexLuminance(hex) {
  const rgb = parseHexRgb(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function shiftHex(hex, delta = 0) {
  const rgb = parseHexRgb(hex);
  if (!rgb) return hex;
  const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${rgb.map((v) => toHex(v + delta)).join('')}`;
}

export function hexRgba(hex, alpha = 1, fallback = 'rgba(148, 163, 184, 0.2)') {
  const rgb = parseHexRgb(hex);
  if (!rgb) return fallback;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamp01(alpha).toFixed(3)})`;
}

export function isLightTheme(context, darkOverride) {
  if (typeof darkOverride === 'boolean') return !darkOverride;
  const activeBg = String(context?.style?.activeGround?.bg || '');
  if (parseHexRgb(activeBg)) return hexLuminance(activeBg) > 0.45;
  const themeId = context?.style?.id || context?.theme || '';
  return ['apple-ceramic', 'editorial-paper', 'warm-studio', 'painted-ink'].includes(themeId);
}

export function resolveThemeAccent(context, fallback = '#38BDF8') {
  const accent = context?.style?.cssVars?.['--cv-accent'] || context?.style?.activeGround?.accent;
  return typeof accent === 'string' && accent.trim() ? accent.trim() : fallback;
}

/**
 * Resolves the complete active ground palette (bg, surface, ink, muted, accent, line, danger, mark)
 * from context.style.activeGround so presets strictly honor warm/editorial/terminal/ink themes.
 */
export function resolveGroundPalette(context = {}) {
  const light = isLightTheme(context);
  const dark = !light;
  const styleId = context?.style?.id || context?.theme || '';
  const g = context?.style?.activeGround || {};
  const css = context?.style?.cssVars || {};

  const pick = (a, b, fb) => (typeof a === 'string' && a.trim() ? a.trim() : typeof b === 'string' && b.trim() ? b.trim() : fb);
  return {
    dark,
    styleId,
    bg: pick(g.bg, css['--cv-bg'], dark ? '#0D1528' : '#F4F0E6'),
    surface: pick(g.surface, css['--cv-surface'], dark ? '#182338' : '#FFFFFF'),
    ink: pick(g.ink, css['--cv-ink'], dark ? '#F8FAFC' : '#1C211D'),
    muted: pick(g.muted, css['--cv-muted'], dark ? '#94A3B8' : '#5C635A'),
    accent: pick(css['--cv-accent'], g.accent, dark ? '#38BDF8' : '#1E5649'),
    line: pick(g.line, css['--cv-line'], dark ? 'rgba(148, 163, 184, 0.24)' : 'rgba(28, 33, 29, 0.16)'),
    danger: pick(g.danger, css['--cv-danger'], dark ? '#F87171' : '#C53A2B'),
    mark: pick(g.mark, css['--cv-mark'], dark ? '#E8C568' : '#EFE375'),
  };
}

export function createCanvasStage(root, context) {
  const W = Math.max(320, Number(context?.width) || 1920);
  const H = Math.max(240, Number(context?.height) || 1080);
  const s = Math.min(W / 1920, H / 1080);
  if (root) {
    root.innerHTML = '';
    root.style.margin = '0';
    root.style.width = '100%';
    root.style.height = '100%';
    root.style.overflow = 'hidden';
  }
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  if (root) root.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  return { canvas, ctx, W, H, s };
}

export function drawStudioBackdrop(ctx, W, H, s, { dark = true, accent = '#38BDF8', grid = true, palette = null, context = null } = {}) {
  const pal = palette || (context ? resolveGroundPalette(context) : null);
  const useDark = pal ? pal.dark : dark;
  const baseBg = pal?.bg || (useDark ? '#0D1528' : '#F1F5F9');

  const bg = ctx.createRadialGradient(W * 0.5, H * 0.42, W * 0.05, W * 0.5, H * 0.5, W * 0.78);
  bg.addColorStop(0, shiftHex(baseBg, useDark ? 14 : 9));
  bg.addColorStop(0.58, baseBg);
  bg.addColorStop(1, shiftHex(baseBg, useDark ? -12 : -10));
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  if (pal?.styleId === 'warm-studio') {
    const halo = ctx.createRadialGradient(W * 0.25, H * 0.2, 0, W * 0.25, H * 0.2, W * 0.55);
    halo.addColorStop(0, hexRgba(pal.accent || accent, useDark ? 0.14 : 0.09));
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, W, H);
  }

  if (grid) {
    ctx.save();
    if (pal?.styleId === 'editorial-paper') {
      ctx.fillStyle = hexRgba(pal.line, useDark ? 0.32 : 0.42);
      const step = Math.max(26, Math.round(48 * s));
      const dotR = Math.max(1.2, 1.5 * s);
      for (let x = Math.round(step / 2); x < W; x += step) {
        for (let y = Math.round(step / 2); y < H; y += step) {
          ctx.beginPath();
          ctx.arc(x, y, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (pal?.styleId !== 'warm-studio') {
      ctx.strokeStyle = pal?.line ? hexRgba(pal.line, useDark ? 0.20 : 0.26) : (useDark ? 'rgba(148, 163, 184, 0.045)' : 'rgba(15, 23, 42, 0.045)');
      ctx.lineWidth = 1;
      const step = Math.max(28, Math.round(64 * s));
      for (let x = 0; x < W; x += step) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
      for (let y = 0; y < H; y += step) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }
    }
    ctx.restore();
  }
}

export function drawHeaderBar(ctx, W, H, s, {
  badge = '',
  rightText = '',
  accent = '#38BDF8',
  dark = true,
  progress = null,
  beats = [],
  activeBeat = 0,
  schematic = false,
  palette = null,
  context = null,
} = {}) {
  const pal = palette || (context ? resolveGroundPalette(context) : null);
  const useDark = pal ? pal.dark : dark;
  const effAccent = accent || pal?.accent || '#38BDF8';
  const surfaceFill = pal?.surface ? hexRgba(pal.surface, 0.94) : (useDark ? 'rgba(24, 35, 56, 0.92)' : 'rgba(255, 255, 255, 0.94)');
  const mutedSurfaceFill = pal?.surface ? hexRgba(pal.surface, 0.78) : (useDark ? 'rgba(24, 35, 56, 0.78)' : 'rgba(255, 255, 255, 0.85)');
  const inkCol = pal?.ink || (useDark ? '#F8FAFC' : '#0F172A');
  const mutedCol = pal?.muted || (useDark ? '#CBD5E1' : '#334155');
  const lineCol = pal?.line ? hexRgba(pal.line, 0.65) : (useDark ? 'rgba(148, 163, 184, 0.28)' : 'rgba(15, 23, 42, 0.18)');

  const padX = Math.round(W * 0.042);
  const topY = Math.round(H * 0.022);
  const pillH = Math.round(34 * s);

  ctx.save();
  if (badge) {
    ctx.font = `700 ${Math.max(12, Math.round(15 * s))}px "Noto Sans SC", "Inter", sans-serif`;
    const pillW = Math.min(W * 0.56, Math.ceil(ctx.measureText(badge).width + 54 * s));
    ctx.fillStyle = surfaceFill;
    ctx.strokeStyle = effAccent;
    ctx.lineWidth = 1.4 * s;
    ctx.beginPath();
    ctx.roundRect(padX, topY, pillW, pillH, pillH / 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = effAccent;
    ctx.beginPath();
    ctx.arc(padX + 18 * s, topY + pillH / 2, 4.8 * s, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = inkCol;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(badge, padX + 32 * s, topY + pillH / 2 + 1, pillW - 44 * s);
  }

  if (Array.isArray(beats) && beats.length) {
    let rx = W - padX;
    for (let i = beats.length - 1; i >= 0; i -= 1) {
      const label = String(beats[i] || '');
      ctx.font = `700 ${Math.max(11, Math.round(13 * s))}px "Noto Sans SC", sans-serif`;
      const pw = Math.max(Math.round(86 * s), Math.ceil(ctx.measureText(label).width + 30 * s));
      const x = rx - pw;
      const on = i === activeBeat;
      ctx.fillStyle = on ? hexRgba(effAccent, useDark ? 0.24 : 0.16) : mutedSurfaceFill;
      ctx.strokeStyle = on ? effAccent : lineCol;
      ctx.lineWidth = 1.2 * s;
      ctx.beginPath();
      ctx.roundRect(x, topY, pw, pillH, pillH / 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = on ? inkCol : mutedCol;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + pw / 2, topY + pillH / 2 + 1, pw - 16 * s);
      rx = x - Math.round(8 * s);
    }
  } else if (rightText || schematic) {
    const label = schematic ? `示意图 · ${rightText || 'SCHEMATIC'}` : rightText;
    ctx.fillStyle = mutedCol;
    ctx.font = `600 ${Math.max(11, Math.round(14 * s))}px "IBM Plex Mono", "Noto Sans SC", monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, W - padX, topY + pillH / 2 + 1, W * 0.42);
  }

  if (Number.isFinite(progress)) {
    const p = clamp01(progress);
    const barY = topY + pillH + Math.round(7 * s);
    ctx.fillStyle = hexRgba(effAccent, useDark ? 0.18 : 0.14);
    ctx.fillRect(padX, barY, W - padX * 2, Math.max(2, Math.round(3 * s)));
    ctx.fillStyle = effAccent;
    ctx.fillRect(padX, barY, (W - padX * 2) * p, Math.max(2, Math.round(3 * s)));
  }
  ctx.restore();
}

export function createPlaceholderWebImage(title = 'Product Preview', accent = '#38BDF8', dark = true) {
  const c = document.createElement('canvas');
  c.width = 1440;
  c.height = 810;
  const g = c.getContext('2d');
  g.fillStyle = dark ? '#0F172A' : '#FFFFFF';
  g.fillRect(0, 0, 1440, 810);
  g.fillStyle = dark ? '#182338' : '#F1F5F9';
  g.fillRect(0, 0, 260, 810);
  g.fillStyle = dark ? '#1E293B' : '#E2E8F0';
  g.beginPath(); g.roundRect(300, 36, 1080, 96, 16); g.fill();
  g.beginPath(); g.roundRect(300, 160, 520, 280, 16); g.fill();
  g.beginPath(); g.roundRect(850, 160, 530, 280, 16); g.fill();
  g.fillStyle = accent;
  g.beginPath(); g.roundRect(340, 62, 220, 44, 10); g.fill();
  g.fillStyle = dark ? '#F8FAFC' : '#0F172A';
  g.font = '700 26px "Noto Sans SC", "Inter", sans-serif';
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillText(title, 588, 84);
  return c;
}
