import { clamp01, drawSurfacePanel, easeInOutCubic, easeOutCubic } from 'cv/kit';
import { createCanvasStage, drawHeaderBar, drawStudioBackdrop, isLightTheme, resolveThemeAccent } from '../../web-preset-shared.js';

export function createScene() {
  let ctx, W, H, s, props = {}, contextRef = {}, cues = {}, dur = 7000;

  return {
    async init(input = {}, context = {}) {
      props = input || {};
      contextRef = context || {};
      dur = Math.max(1500, Number(context.durationMs) || 7000);
      cues = context.narration?.cuesById || props.cues || {};
      ({ ctx, W, H, s } = createCanvasStage(document.getElementById('root'), context));
      await document.fonts.ready;
    },
    seek(timeMs) {
      const dark = !isLightTheme(contextRef);
      const accent = props.accent || resolveThemeAccent(contextRef);
      const p = clamp01(timeMs / dur);
      const clashAt = Number.isFinite(Number(cues.clash)) ? cues.clash : dur * 0.34;
      const snapAt = Number.isFinite(Number(cues.snapshot)) ? cues.snapshot : dur * 0.62;
      const clashP = easeOutCubic(clamp01((timeMs - clashAt) / 850));
      const snapP = easeInOutCubic(clamp01((timeMs - snapAt) / 1000));

      drawStudioBackdrop(ctx, W, H, s, { dark, accent });
      drawHeaderBar(ctx, W, H, s, {
        badge: props.badge || '01 · 痛点冲突与秩序重构',
        rightText: props.rightText || 'CHAOS  -->  TIMELINE ORDER',
        accent,
        dark,
        progress: p,
        schematic: props.schematic === true,
      });

      const vertical = props.variant === 'vertical-reveal';
      const safeBottom = H * 0.79;
      const stageTop = H * 0.102;
      const stageH = safeBottom - stageTop;
      const leftBox = vertical
        ? { x: W * 0.045, y: stageTop, w: W * 0.91, h: stageH * 0.44 }
        : { x: W * 0.042, y: stageTop, w: W * 0.40, h: stageH };
      const rightBox = vertical
        ? { x: W * 0.045, y: stageTop + stageH * 0.50, w: W * 0.91, h: stageH * 0.50 }
        : { x: W * 0.51, y: stageTop, w: W * 0.448, h: stageH };

      // 1. LEFT CHAOS PANEL
      ctx.save();
      ctx.globalAlpha = 1 - snapP * 0.38;
      drawSurfacePanel(ctx, leftBox.x, leftBox.y, leftBox.w, leftBox.h, Math.round(20 * s), {
        dark,
        accentRim: clashP > 0.2 ? '#F43F5E' : (dark ? '#475569' : '#CBD5E1'),
        shadow: true,
      });
      ctx.fillStyle = dark ? '#F8FAFC' : '#0F172A';
      ctx.font = `700 ${Math.round(22 * s)}px "Noto Sans SC", "Inter", sans-serif`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(props.leftTitle || '传统手工协作', leftBox.x + 26 * s, leftBox.y + 22 * s);

      ctx.fillStyle = clashP > 0.15 ? '#F43F5E' : (dark ? '#94A3B8' : '#64748B');
      ctx.font = `600 ${Math.round(14 * s)}px "Noto Sans SC", sans-serif`;
      ctx.fillText(props.leftSubtitle || '同名覆盖与混乱版本导致工作丢失', leftBox.x + 26 * s, leftBox.y + 54 * s, leftBox.w - 52 * s);

      const leftItems = Array.isArray(props.leftItems) && props.leftItems.length ? props.leftItems.slice(0, 3) : [
        { name: '项目源码_最终版.zip', tag: '昨天 23:10' },
        { name: '项目源码_再改一版.zip', tag: '今天 09:42' },
        { name: '项目源码_千万别覆盖.zip', tag: '冲突写入!' },
      ];
      const jitter = Math.sin(p * Math.PI * 10);
      leftItems.forEach((item, idx) => {
        const enter = easeOutCubic(clamp01((p - idx * 0.08) / 0.26));
        const shakeX = clashP * (1 - snapP * 0.6) * Math.sin(p * Math.PI * 12 + idx * 2.1) * 7 * s;
        const cw = vertical ? (leftBox.w - 84 * s) / leftItems.length : leftBox.w * 0.78;
        const ch = vertical ? Math.round(92 * s) : Math.round(84 * s);
        const cx = vertical
          ? leftBox.x + 36 * s + cw / 2 + idx * (cw + 12 * s) + shakeX * 0.4
          : leftBox.x + leftBox.w * 0.5 + (idx === 1 ? 16 : -8) * s + shakeX;
        const cy = vertical
          ? leftBox.y + leftBox.h * 0.58 + jitter * 2 * s
          : leftBox.y + leftBox.h * (0.31 + idx * 0.19) - (1 - enter) * 20 * s + jitter * 2 * s;
        const isHot = idx === leftItems.length - 1;
        ctx.save();
        ctx.globalAlpha *= enter;
        ctx.translate(cx, cy);
        ctx.rotate((idx % 2 === 0 ? -0.032 : 0.032) + clashP * 0.01);
        ctx.fillStyle = dark ? '#1E293B' : '#F8FAFC';
        ctx.strokeStyle = isHot && clashP > 0.2 ? '#F43F5E' : (dark ? 'rgba(148,163,184,0.34)' : 'rgba(15,23,42,0.16)');
        ctx.lineWidth = (isHot && clashP > 0.2 ? 2.4 : 1.4) * s;
        ctx.beginPath(); ctx.roundRect(-cw / 2, -ch / 2, cw, ch, 13 * s); ctx.fill(); ctx.stroke();

        ctx.fillStyle = dark ? '#F8FAFC' : '#0F172A';
        ctx.font = `700 ${Math.round(17 * s)}px "Noto Sans SC", sans-serif`;
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(item.name || '', -cw / 2 + 18 * s, -10 * s, cw - 36 * s);

        ctx.fillStyle = isHot && clashP > 0.2 ? '#FB7185' : (dark ? '#94A3B8' : '#64748B');
        ctx.font = `600 ${Math.round(13 * s)}px "IBM Plex Mono", monospace`;
        ctx.fillText(item.tag || '', -cw / 2 + 18 * s, 16 * s, cw - 36 * s);
        ctx.restore();
      });

      if (!vertical && clashP > 0.1) {
        const by = leftBox.y + leftBox.h - Math.round(64 * s);
        ctx.save();
        ctx.globalAlpha *= clashP;
        ctx.fillStyle = 'rgba(244, 63, 94, 0.18)';
        ctx.strokeStyle = 'rgba(251, 113, 133, 0.78)';
        ctx.lineWidth = 1.5 * s;
        ctx.beginPath(); ctx.roundRect(leftBox.x + 26 * s, by, leftBox.w - 52 * s, 42 * s, 12 * s); ctx.fill(); ctx.stroke();
        ctx.fillStyle = dark ? '#FECDD3' : '#BE123C';
        ctx.font = `700 ${Math.round(15 * s)}px "Noto Sans SC", sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(props.leftAlert || '✖ 多端改动冲突，历史版本无从回退', leftBox.x + leftBox.w / 2, by + 21 * s, leftBox.w - 72 * s);
        ctx.restore();
      }
      ctx.restore();

      // 2. BRIDGE PARTICLES
      if (!vertical) {
        const bx0 = leftBox.x + leftBox.w + 8 * s;
        const bx1 = rightBox.x - 8 * s;
        const by = stageTop + stageH * 0.48;
        ctx.save();
        const grad = ctx.createLinearGradient(bx0, by, bx1, by);
        grad.addColorStop(0, 'rgba(244, 63, 94, 0.5)');
        grad.addColorStop(1, accent);
        ctx.strokeStyle = grad; ctx.lineWidth = 4 * s;
        ctx.beginPath(); ctx.moveTo(bx0, by); ctx.lineTo(bx1, by); ctx.stroke();
        for (let i = 0; i < 3; i += 1) {
          const tp = (p * 2.2 + i * 0.33) % 1;
          ctx.fillStyle = accent;
          ctx.shadowColor = accent; ctx.shadowBlur = 14 * s;
          ctx.beginPath(); ctx.arc(bx0 + (bx1 - bx0) * tp, by, 6 * s, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }

      // 3. RIGHT ORDER TIMELINE PANEL
      drawSurfacePanel(ctx, rightBox.x, rightBox.y, rightBox.w, rightBox.h, Math.round(20 * s), {
        dark,
        accentRim: snapP > 0.15 ? accent : 'rgba(56, 189, 248, 0.45)',
        shadow: true,
      });
      ctx.fillStyle = dark ? '#F8FAFC' : '#0F172A';
      ctx.font = `700 ${Math.round(22 * s)}px "Noto Sans SC", "Inter", sans-serif`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(props.rightTitle || '结构化时间线快照', rightBox.x + 26 * s, rightBox.y + 22 * s);

      ctx.fillStyle = dark ? '#7DD3FC' : '#0284C7';
      ctx.font = `600 ${Math.round(14 * s)}px "Noto Sans SC", sans-serif`;
      ctx.fillText(props.rightSubtitle || '每次变更生成唯一印记，随时对比回退', rightBox.x + 26 * s, rightBox.y + 54 * s);

      const rightItems = Array.isArray(props.rightItems) && props.rightItems.length ? props.rightItems.slice(0, 4) : [
        { sha: '#a18f2c', title: '初始化项目骨架与文档', meta: 'Lin · 3天前', diff: '+412 -0' },
        { sha: '#b49e10', title: '重构响应式核心布局', meta: 'Chen · 昨天', diff: '+186 -42' },
        { sha: '#c72a09', title: '修复协作提交权限边界', meta: 'Lin · 今天', diff: '+64 -19' },
        { sha: '#d90f4b', title: '自动检查全部亮绿灯发布', meta: '团队合入', diff: '+92 -11' },
      ];

      const railX = rightBox.x + Math.round(58 * s);
      const railTop = rightBox.y + Math.round(108 * s);
      const railBot = rightBox.y + rightBox.h - Math.round(40 * s);
      const railSpan = Math.max(40, railBot - railTop);

      ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.25)' : 'rgba(15, 23, 42, 0.12)';
      ctx.lineWidth = 5 * s;
      ctx.beginPath(); ctx.moveTo(railX, railTop); ctx.lineTo(railX, railBot); ctx.stroke();

      const activeH = railSpan * clamp01(0.20 + p * 0.78);
      ctx.strokeStyle = accent;
      ctx.beginPath(); ctx.moveTo(railX, railTop); ctx.lineTo(railX, railTop + activeH); ctx.stroke();

      const scanPos = p * (rightItems.length - 1);
      rightItems.forEach((cm, idx) => {
        const ny = railTop + (idx / Math.max(1, rightItems.length - 1)) * Math.max(1, railSpan - 44 * s) + 16 * s;
        const focus = clamp01(1 - Math.abs(idx - scanPos) * 0.85);
        ctx.save();
        ctx.fillStyle = focus > 0.35 ? accent : '#475569';
        ctx.beginPath(); ctx.arc(railX, ny, (10 + 3.5 * focus) * s, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = dark ? '#0F172A' : '#FFFFFF'; ctx.lineWidth = 2.5 * s; ctx.stroke();

        const cardX = railX + 32 * s;
        const cardW = rightBox.w - 110 * s;
        const cardH = Math.min(Math.round(86 * s), Math.floor((railSpan - 20 * s) / rightItems.length) - 10 * s);
        const cardY = ny - cardH / 2 + 8 * s;

        ctx.fillStyle = focus > 0.35 ? (dark ? 'rgba(30, 41, 59, 0.96)' : '#FFFFFF') : (dark ? 'rgba(21, 31, 50, 0.84)' : '#F8FAFC');
        ctx.strokeStyle = focus > 0.35 ? accent : (dark ? 'rgba(148, 163, 184, 0.24)' : 'rgba(15, 23, 42, 0.12)');
        ctx.lineWidth = (1.4 + focus) * s;
        ctx.beginPath(); ctx.roundRect(cardX, cardY, cardW, cardH, 12 * s); ctx.fill(); ctx.stroke();

        ctx.fillStyle = accent;
        ctx.font = `700 ${Math.round(13 * s)}px "IBM Plex Mono", monospace`;
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(cm.sha || `#c0${idx}`, cardX + 14 * s, cardY + cardH * 0.34);

        ctx.fillStyle = dark ? '#F8FAFC' : '#0F172A';
        ctx.font = `700 ${Math.round(16 * s)}px "Noto Sans SC", sans-serif`;
        ctx.fillText(cm.title || '', cardX + 94 * s, cardY + cardH * 0.34, cardW - 180 * s);

        if (cm.diff) {
          ctx.fillStyle = '#22C55E';
          ctx.font = `700 ${Math.round(13 * s)}px "IBM Plex Mono", monospace`;
          ctx.textAlign = 'right';
          ctx.fillText(cm.diff, cardX + cardW - 14 * s, cardY + cardH * 0.34);
        }

        ctx.fillStyle = dark ? '#94A3B8' : '#64748B';
        ctx.font = `500 ${Math.round(13 * s)}px "Noto Sans SC", sans-serif`;
        ctx.textAlign = 'left';
        ctx.fillText(cm.meta || '', cardX + 14 * s, cardY + cardH * 0.72, cardW - 28 * s);
        ctx.restore();
      });

      return { focusAnchor: { cx: 0.56, cy: 0.45 } };
    },
    destroy() {},
  };
}
