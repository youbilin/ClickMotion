import { clamp01 } from 'cv/kit';
import { loadCaptureAssets, drawWebCardStack } from 'cv/web-stage';
import { createCanvasStage, createPlaceholderWebImage, drawHeaderBar, drawStudioBackdrop, isLightTheme, resolveThemeAccent } from '../../web-preset-shared.js';

export function createScene() {
  let ctx, W, H, s, loadedCaps = new Map(), fallbackCards = [], props = {}, contextRef = {}, dur = 7000;

  return {
    async init(input = {}, context = {}) {
      props = input || {};
      contextRef = context || {};
      dur = Math.max(1500, Number(context.durationMs) || 7000);
      ({ ctx, W, H, s } = createCanvasStage(document.getElementById('root'), context));

      const caps = context.captures || {};
      const entries = Object.entries(caps);
      await Promise.all(entries.map(async ([id, cap]) => {
        loadedCaps.set(id, await loadCaptureAssets(cap));
      }));
      const dark = !isLightTheme(context);
      const accent = props.accent || resolveThemeAccent(context);
      if (!loadedCaps.size) {
        fallbackCards = [
          { image: createPlaceholderWebImage('01 · 核心功能总览', accent, dark), title: '01 · 核心功能总览', badge: 'STEP 01' },
          { image: createPlaceholderWebImage('02 · 协作审查视图', accent, dark), title: '02 · 协作审查视图', badge: 'STEP 02' },
        ];
      }
      await document.fonts.ready;
    },
    seek(timeMs) {
      const dark = !isLightTheme(contextRef);
      const accent = props.accent || resolveThemeAccent(contextRef);
      const p = clamp01(timeMs / dur);
      drawStudioBackdrop(ctx, W, H, s, { dark, accent });
      drawHeaderBar(ctx, W, H, s, {
        badge: props.badge || '核心证据卡组回顾',
        rightText: props.rightText || 'REAL UI CROPS · SUMMARY',
        accent,
        dark,
        progress: p,
        schematic: props.schematic === true,
      });

      let cards = [];
      if (Array.isArray(props.cards) && props.cards.length && loadedCaps.size) {
        for (const item of props.cards) {
          const cap = (item.captureId && loadedCaps.get(item.captureId)) || [...loadedCaps.values()][0];
          const img = (item.cropKey && cap?.crops?.[item.cropKey]) || cap?.image;
          if (img) cards.push({ image: img, title: item.title || cap?.capture?.label || '', badge: item.badge || '' });
        }
      }
      if (!cards.length && loadedCaps.size) {
        for (const [id, cap] of loadedCaps.entries()) {
          const firstCrop = Object.values(cap.crops || {})[0];
          cards.push({ image: firstCrop || cap.image, title: cap.capture?.label || id, badge: id.toUpperCase() });
        }
      }
      if (!cards.length) cards = fallbackCards;

      const withPillars = props.variant !== 'deck-only';
      drawWebCardStack(ctx, cards, W, H, p, {
        dark,
        accent,
        safeBottomFraction: withPillars ? 0.34 : 0.20,
      });

      if (withPillars) {
        const pillars = Array.isArray(props.pillars) && props.pillars.length ? props.pillars.slice(0, 3) : [
          { id: '01', title: '可追溯历史', desc: '每次操作清晰记录', col: accent },
          { id: '02', title: '隔离与审核', desc: '对比差异先审后合', col: '#A78BFA' },
          { id: '03', title: '自动质量门', desc: '实时运行拦截隐患', col: '#22C55E' },
        ];
        const padX = Math.round(W * 0.06);
        const totalW = W - padX * 2;
        const stripY = Math.round(H * 0.675);
        const stripH = Math.round(H * 0.115);
        const gap = Math.round(20 * s);
        const cardW = (totalW - gap * Math.max(0, pillars.length - 1)) / pillars.length;
        const focusFloat = p * Math.max(1, pillars.length - 1);

        pillars.forEach((pl, idx) => {
          const x = padX + idx * (cardW + gap);
          const glow = clamp01(1 - Math.abs(idx - focusFloat) * 0.9);
          const col = pl.col || accent;
          ctx.save();
          ctx.fillStyle = glow > 0.3 ? (dark ? 'rgba(24, 35, 56, 0.96)' : '#FFFFFF') : (dark ? 'rgba(18, 27, 45, 0.86)' : '#F8FAFC');
          ctx.strokeStyle = glow > 0.3 ? col : (dark ? 'rgba(148, 163, 184, 0.25)' : 'rgba(15, 23, 42, 0.14)');
          ctx.lineWidth = (1.5 + 1.2 * glow) * s;
          ctx.beginPath(); ctx.roundRect(x, stripY, cardW, stripH, 16 * s); ctx.fill(); ctx.stroke();

          ctx.fillStyle = col;
          ctx.font = `700 ${Math.round(13 * s)}px "IBM Plex Mono", monospace`;
          ctx.textAlign = 'left'; ctx.textBaseline = 'top';
          ctx.fillText(`PILLAR ${pl.id || `0${idx + 1}`}`, x + 20 * s, stripY + 16 * s);

          ctx.fillStyle = dark ? '#F8FAFC' : '#0F172A';
          ctx.font = `700 ${Math.round(20 * s)}px "Noto Sans SC", sans-serif`;
          ctx.fillText(pl.title || '', x + 20 * s, stripY + 40 * s, cardW - 40 * s);

          ctx.fillStyle = dark ? '#94A3B8' : '#475569';
          ctx.font = `500 ${Math.round(14 * s)}px "Noto Sans SC", sans-serif`;
          ctx.fillText(pl.desc || '', x + 20 * s, stripY + 72 * s, cardW - 40 * s);

          ctx.fillStyle = dark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.08)';
          ctx.fillRect(x + 20 * s, stripY + stripH - 11 * s, cardW - 40 * s, 4 * s);
          ctx.fillStyle = col;
          mProgress(ctx, x + 20 * s, stripY + stripH - 11 * s, (cardW - 40 * s) * clamp01(0.2 + glow * 0.8), 4 * s);
          ctx.restore();
        });
      }

      return { focusAnchor: { cx: 0.5, cy: 0.42 } };
    },
    destroy() {
      for (const cap of loadedCaps.values()) cap?.destroy();
    },
  };
}

function mProgress(ctx, x, y, w, h) {
  ctx.fillRect(x, y, w, h);
}
