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

export function isLightTheme(context, darkOverride) {
  if (typeof darkOverride === 'boolean') return !darkOverride;
  const themeId = context?.style?.id || context?.theme || '';
  if (['apple-ceramic', 'editorial-paper', 'warm-studio'].includes(themeId)) return true;
  const bg = String(context?.style?.activeGround?.bg || '');
  return /^#(?:[ef]|d[89a-f])/i.test(bg);
}

export function resolveThemeAccent(context, fallback = '#38BDF8') {
  const accent = context?.style?.cssVars?.['--cv-accent'] || context?.style?.activeGround?.accent;
  return typeof accent === 'string' && accent.trim() ? accent.trim() : fallback;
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

export function drawStudioBackdrop(ctx, W, H, s, { dark = true, accent = '#38BDF8', grid = true } = {}) {
  const bg = ctx.createRadialGradient(W * 0.5, H * 0.42, W * 0.05, W * 0.5, H * 0.5, W * 0.76);
  if (dark) {
    bg.addColorStop(0, '#162442');
    bg.addColorStop(0.58, '#0D1528');
    bg.addColorStop(1, '#080C17');
  } else {
    bg.addColorStop(0, '#FFFFFF');
    bg.addColorStop(0.6, '#F1F5F9');
    bg.addColorStop(1, '#E2E8F0');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  if (grid) {
    ctx.save();
    ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.045)' : 'rgba(15, 23, 42, 0.045)';
    ctx.lineWidth = 1;
    const step = Math.max(28, Math.round(64 * s));
    for (let x = 0; x < W; x += step) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += step) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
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
} = {}) {
  const padX = Math.round(W * 0.042);
  const topY = Math.round(H * 0.022);
  const pillH = Math.round(34 * s);

  ctx.save();
  if (badge) {
    ctx.font = `700 ${Math.max(12, Math.round(15 * s))}px "Noto Sans SC", "Inter", sans-serif`;
    const pillW = Math.min(W * 0.56, Math.ceil(ctx.measureText(badge).width + 54 * s));
    ctx.fillStyle = dark ? 'rgba(24, 35, 56, 0.92)' : 'rgba(255, 255, 255, 0.94)';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.4 * s;
    ctx.beginPath();
    ctx.roundRect(padX, topY, pillW, pillH, pillH / 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(padX + 18 * s, topY + pillH / 2, 4.8 * s, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = dark ? '#F8FAFC' : '#0F172A';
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
      ctx.fillStyle = on
        ? (dark ? 'rgba(56, 189, 248, 0.24)' : 'rgba(14, 165, 233, 0.16)')
        : (dark ? 'rgba(24, 35, 56, 0.78)' : 'rgba(255, 255, 255, 0.85)');
      ctx.strokeStyle = on ? accent : (dark ? 'rgba(148, 163, 184, 0.28)' : 'rgba(15, 23, 42, 0.18)');
      ctx.lineWidth = 1.2 * s;
      ctx.beginPath();
      ctx.roundRect(x, topY, pw, pillH, pillH / 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = on ? (dark ? '#F8FAFC' : '#0F172A') : (dark ? '#94A3B8' : '#475569');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + pw / 2, topY + pillH / 2 + 1, pw - 16 * s);
      rx = x - Math.round(8 * s);
    }
  } else if (rightText || schematic) {
    const label = schematic ? `示意图 · ${rightText || 'SCHEMATIC'}` : rightText;
    ctx.fillStyle = dark ? 'rgba(203, 213, 225, 0.85)' : 'rgba(51, 65, 85, 0.85)';
    ctx.font = `600 ${Math.max(11, Math.round(14 * s))}px "IBM Plex Mono", "Noto Sans SC", monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, W - padX, topY + pillH / 2 + 1, W * 0.42);
  }

  if (Number.isFinite(progress)) {
    const p = clamp01(progress);
    const barY = topY + pillH + Math.round(7 * s);
    ctx.fillStyle = dark ? 'rgba(56, 189, 248, 0.16)' : 'rgba(15, 23, 42, 0.10)';
    ctx.fillRect(padX, barY, W - padX * 2, Math.max(2, Math.round(3 * s)));
    ctx.fillStyle = accent;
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
