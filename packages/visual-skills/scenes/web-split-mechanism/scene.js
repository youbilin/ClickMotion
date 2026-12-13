import { clamp01, easeInOutCubic, easeOutCubic } from 'cv/kit';
import { loadCaptureAssets, computeWebCamera, computeWebInteraction, drawSplitExplain } from 'cv/web-stage';
import { createCanvasStage, createPlaceholderWebImage, drawHeaderBar, drawStudioBackdrop, isLightTheme, resolveThemeAccent } from '../../web-preset-shared.js';

export function createScene() {
  let ctx, W, H, s, assets = null, fallbackImg = null, props = {}, contextRef = {}, cues = {}, dur = 9000;

  function cueAt(cueName, fracFallback) {
    return cueName && Number.isFinite(Number(cues?.[cueName])) ? Number(cues[cueName]) : dur * fracFallback;
  }

  function drawBranchMerge(mCtx, box, t, p, accent, dark) {
    const md = props.mechanismData || {};
    const forkP = easeOutCubic(clamp01((t - cueAt(md.forkCue || 'fork', 0.0)) / 1400));
    const prP = easeOutCubic(clamp01((t - cueAt(md.prCue || 'pr', 0.28)) / 900));
    const diffP = easeOutCubic(clamp01((t - cueAt(md.diffCue || 'diff', 0.50)) / 900));
    const reviewP = easeInOutCubic(clamp01((t - cueAt(md.reviewCue || 'review', 0.72)) / 1100));

    const x0 = box.x + Math.round(28 * s);
    const x1 = box.x + box.w - Math.round(28 * s);
    const span = x1 - x0;
    const yMain = box.y + box.h * 0.28;
    const yFeat = box.y + box.h * 0.56;

    mCtx.fillStyle = dark ? '#7DD3FC' : '#0284C7';
    mCtx.font = `700 ${Math.round(14 * s)}px "IBM Plex Mono", "Noto Sans SC", monospace`;
    mCtx.textAlign = 'left'; mCtx.textBaseline = 'middle';
    mCtx.fillText(md.mainLabel || 'main 主干分支（始终保持稳定）', x0, yMain - Math.round(46 * s));

    mCtx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.30)' : 'rgba(15, 23, 42, 0.16)';
    mCtx.lineWidth = Math.round(7 * s);
    mCtx.lineCap = 'round';
    mCtx.beginPath(); mCtx.moveTo(x0, yMain); mCtx.lineTo(x1, yMain); mCtx.stroke();

    mCtx.strokeStyle = '#38BDF8';
    mCtx.beginPath(); mCtx.moveTo(x0, yMain); mCtx.lineTo(x0 + span * Math.max(0.28, p), yMain); mCtx.stroke();

    const xf0 = x0 + span * 0.16;
    const xf1 = x0 + span * 0.32;
    const xf2 = x0 + span * 0.68;
    const xf3 = x0 + span * 0.86;

    mCtx.strokeStyle = dark ? 'rgba(167, 139, 250, 0.35)' : 'rgba(124, 58, 237, 0.22)';
    mCtx.lineWidth = Math.round(6 * s);
    mCtx.beginPath();
    mCtx.moveTo(xf0, yMain);
    mCtx.bezierCurveTo(xf0 + 36 * s, yFeat, xf1 - 30 * s, yFeat, xf1, yFeat);
    mCtx.lineTo(xf2, yFeat);
    mCtx.bezierCurveTo(xf2 + 30 * s, yFeat, xf3 - 36 * s, yMain, xf3, yMain);
    mCtx.stroke();

    mCtx.strokeStyle = reviewP > 0.65 ? '#22C55E' : accent;
    mCtx.beginPath();
    mCtx.moveTo(xf0, yMain);
    const fDraw = clamp01(0.18 + forkP * 0.35 + prP * 0.25 + reviewP * 0.22);
    if (fDraw <= 0.25) {
      const fp = fDraw / 0.25;
      mCtx.lineTo(xf0 + (xf1 - xf0) * fp, yMain + (yFeat - yMain) * fp);
    } else if (fDraw <= 0.78) {
      mCtx.bezierCurveTo(xf0 + 36 * s, yFeat, xf1 - 30 * s, yFeat, xf1, yFeat);
      mCtx.lineTo(xf1 + (xf2 - xf1) * ((fDraw - 0.25) / 0.53), yFeat);
    } else {
      mCtx.bezierCurveTo(xf0 + 36 * s, yFeat, xf1 - 30 * s, yFeat, xf1, yFeat);
      mCtx.lineTo(xf2, yFeat);
      const ep = (fDraw - 0.78) / 0.22;
      mCtx.lineTo(xf2 + (xf3 - xf2) * ep, yFeat + (yMain - yFeat) * ep);
    }
    mCtx.stroke();

    mCtx.fillStyle = dark ? '#C4B5FD' : '#6D28D9';
    mCtx.font = `700 ${Math.round(14 * s)}px "IBM Plex Mono", "Noto Sans SC", monospace`;
    mCtx.fillText(md.featureLabel || 'feature 平行分支（独立修改与验证）', xf1, yFeat + Math.round(30 * s));

    const nodes = [
      { x: x0 + span * 0.06, y: yMain, col: '#38BDF8', lbl: md.nodes?.[0] || 'V1', on: 1 },
      { x: xf0, y: yMain, col: '#38BDF8', lbl: md.nodes?.[1] || '分叉', on: 1 },
      { x: xf1 + (xf2 - xf1) * 0.16, y: yFeat, col: accent, lbl: md.nodes?.[2] || '改动1', on: forkP },
      { x: xf1 + (xf2 - xf1) * 0.56, y: yFeat, col: accent, lbl: md.nodes?.[3] || '改动2', on: prP },
      { x: xf2, y: yFeat, col: diffP > 0.2 ? '#F59E0B' : '#64748B', lbl: md.nodes?.[4] || '审阅', on: Math.max(0.45, prP) },
      { x: xf3, y: yMain, col: reviewP > 0.65 ? '#22C55E' : '#64748B', lbl: md.nodes?.[5] || '合入 ✓', on: 1 },
    ];
    for (const nd of nodes) {
      mCtx.save();
      mCtx.globalAlpha = nd.on ?? 1;
      mCtx.fillStyle = nd.col;
      mCtx.beginPath(); mCtx.arc(nd.x, nd.y, Math.round(13 * s), 0, Math.PI * 2); mCtx.fill();
      mCtx.strokeStyle = dark ? '#0F172A' : '#FFFFFF'; mCtx.lineWidth = Math.round(3 * s); mCtx.stroke();
      mCtx.fillStyle = dark ? '#E2E8F0' : '#1E293B';
      mCtx.font = `600 ${Math.round(13 * s)}px "Noto Sans SC", sans-serif`;
      mCtx.textAlign = 'center';
      mCtx.fillText(nd.lbl, nd.x, nd.y + (nd.y === yMain ? Math.round(24 * s) : Math.round(-22 * s)));
      mCtx.restore();
    }

    const tp = (p * 1.4) % 1;
    let tx, ty;
    if (tp < 0.22) {
      const u = tp / 0.22;
      tx = xf0 + (xf1 - xf0) * u;
      ty = yMain + (yFeat - yMain) * easeOutCubic(u);
    } else if (tp < 0.78) {
      tx = xf1 + (xf2 - xf1) * ((tp - 0.22) / 0.56);
      ty = yFeat;
    } else {
      const u = (tp - 0.78) / 0.22;
      tx = xf2 + (xf3 - xf2) * u;
      ty = yFeat + (yMain - yFeat) * easeInOutCubic(u);
    }
    mCtx.save();
    mCtx.fillStyle = '#F8FAFC';
    mCtx.shadowColor = reviewP > 0.5 ? '#22C55E' : accent;
    mCtx.shadowBlur = Math.round(16 * s);
    mCtx.beginPath(); mCtx.arc(tx, ty, Math.round(8 * s), 0, Math.PI * 2); mCtx.fill();
    mCtx.restore();

    const cardTop = box.y + box.h * 0.72;
    const cardH = Math.max(82 * s, box.y + box.h - cardTop - Math.round(8 * s));
    const halfW = (span - Math.round(18 * s)) / 2;

    mCtx.save();
    mCtx.fillStyle = dark ? 'rgba(24, 35, 56, 0.94)' : 'rgba(255, 255, 255, 0.96)';
    mCtx.strokeStyle = diffP > 0.25 ? '#F59E0B' : (dark ? 'rgba(148,163,184,0.26)' : 'rgba(15,23,42,0.14)');
    mCtx.lineWidth = 1.6 * s;
    mCtx.beginPath(); mCtx.roundRect(x0, cardTop, halfW, cardH, 12 * s); mCtx.fill(); mCtx.stroke();
    mCtx.fillStyle = dark ? '#FDE68A' : '#B45309';
    mCtx.font = `700 ${Math.round(15 * s)}px "Noto Sans SC", sans-serif`;
    mCtx.textAlign = 'left'; mCtx.textBaseline = 'top';
    mCtx.fillText(md.diffTitle || '逐行差异对比', x0 + 16 * s, cardTop + 14 * s);
    const barW = (halfW - 32 * s) * clamp01(0.3 + diffP * 0.7);
    mCtx.fillStyle = '#22C55E';
    mCtx.fillRect(x0 + 16 * s, cardTop + 46 * s, barW * 0.85, Math.round(10 * s));
    mCtx.fillStyle = '#F43F5E';
    mCtx.fillRect(x0 + 16 * s, cardTop + 62 * s, barW * 0.28, Math.round(10 * s));
    mCtx.fillStyle = dark ? '#CBD5E1' : '#334155';
    mCtx.font = `600 ${Math.round(13 * s)}px "IBM Plex Mono", monospace`;
    mCtx.fillText(md.diffStat || '+126 新增   -3 删除', x0 + 16 * s, cardTop + cardH - 26 * s);
    mCtx.restore();

    const rx0 = x0 + halfW + Math.round(18 * s);
    mCtx.save();
    mCtx.fillStyle = reviewP > 0.5 ? (dark ? 'rgba(20, 48, 38, 0.94)' : 'rgba(220, 252, 231, 0.95)') : (dark ? 'rgba(24, 35, 56, 0.94)' : '#FFFFFF');
    mCtx.strokeStyle = reviewP > 0.5 ? '#22C55E' : (dark ? 'rgba(148,163,184,0.26)' : 'rgba(15,23,42,0.14)');
    mCtx.lineWidth = 1.8 * s;
    mCtx.beginPath(); mCtx.roundRect(rx0, cardTop, halfW, cardH, 12 * s); mCtx.fill(); mCtx.stroke();
    mCtx.fillStyle = reviewP > 0.5 ? '#22C55E' : (dark ? '#CBD5E1' : '#334155');
    mCtx.font = `700 ${Math.round(15 * s)}px "Noto Sans SC", sans-serif`;
    mCtx.textAlign = 'left'; mCtx.textBaseline = 'top';
    mCtx.fillText(reviewP > 0.5 ? (md.reviewDoneTitle || '✓ 同伴审阅已批准') : (md.reviewWaitTitle || '等待同伴审阅确认'), rx0 + 16 * s, cardTop + 14 * s);
    mCtx.fillStyle = dark ? '#E2E8F0' : '#475569';
    mCtx.font = `500 ${Math.round(14 * s)}px "Noto Sans SC", sans-serif`;
    mCtx.fillText(md.reviewDetail || '确认无冲突后安全合入', rx0 + 16 * s, cardTop + 46 * s, halfW - 32 * s);
    mCtx.fillStyle = reviewP > 0.5 ? '#22C55E' : '#94A3B8';
    mCtx.font = `700 ${Math.round(12 * s)}px "IBM Plex Mono", monospace`;
    mCtx.fillText(reviewP > 0.5 ? 'MERGED TO MAIN' : 'IN REVIEW', rx0 + 16 * s, cardTop + cardH - 26 * s);
    mCtx.restore();

    return { anchor: { x: x0 + 18 * s, y: yFeat } };
  }

  function drawPipeline(mCtx, box, t, p, accent, dark) {
    const md = props.mechanismData || {};
    const stages = Array.isArray(md.stages) && md.stages.length ? md.stages.slice(0, 4) : [
      { num: '01', title: '触发拉取新代码', sub: '提交事件唤醒流水线', color: '#38BDF8' },
      { num: '02', title: '自动测试与扫描', sub: '并发执行回归测试与安全检查', color: '#A78BFA' },
      { num: '03', title: '结果亮绿灯放行', sub: '回写检查标记并解锁合并', color: '#22C55E' },
    ];
    const x0 = box.x + Math.round(22 * s);
    const cw = box.w - Math.round(44 * s);
    const railX = x0 + Math.round(24 * s);
    const topStart = box.y + Math.round(14 * s);
    const banH = Math.round(52 * s);
    const availH = box.h - Math.round(92 * s);
    const gapY = Math.round(16 * s);
    const slotH = Math.min(Math.round(128 * s), Math.floor((availH - gapY * (stages.length - 1)) / stages.length));

    const yA = topStart + slotH / 2;
    const yB = topStart + (slotH + gapY) * (stages.length - 1) + slotH / 2;
    mCtx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.26)' : 'rgba(15, 23, 42, 0.16)';
    mCtx.lineWidth = Math.round(4 * s);
    mCtx.beginPath(); mCtx.moveTo(railX, yA); mCtx.lineTo(railX, yB); mCtx.stroke();

    const pulseY = yA + ((p * 1.6) % 1) * Math.max(1, yB - yA);
    mCtx.save();
    mCtx.fillStyle = accent;
    mCtx.shadowColor = accent;
    mCtx.shadowBlur = Math.round(14 * s);
    mCtx.beginPath(); mCtx.arc(railX, pulseY, Math.round(6 * s), 0, Math.PI * 2); mCtx.fill();
    mCtx.restore();

    const guardP = easeOutCubic(clamp01((p - 0.72) / 0.24));
    stages.forEach((st, idx) => {
      const startFrac = (idx / stages.length) * 0.68;
      const prog = easeOutCubic(clamp01((p - startFrac) / 0.28));
      const active = prog > 0.12;
      const done = prog >= 0.88;
      const cy = topStart + idx * (slotH + gapY);
      const col = st.color || accent;

      mCtx.save();
      mCtx.fillStyle = active ? (dark ? 'rgba(24, 35, 56, 0.96)' : '#FFFFFF') : (dark ? 'rgba(18, 27, 45, 0.78)' : '#F8FAFC');
      mCtx.strokeStyle = done ? '#22C55E' : (active ? col : (dark ? 'rgba(148,163,184,0.22)' : 'rgba(15,23,42,0.14)'));
      mCtx.lineWidth = (active ? 2 : 1.4) * s;
      mCtx.beginPath(); mCtx.roundRect(railX + 24 * s, cy, cw - 24 * s, slotH - 6 * s, 14 * s); mCtx.fill(); mCtx.stroke();

      mCtx.fillStyle = done ? '#22C55E' : (active ? col : '#475569');
      mCtx.beginPath(); mCtx.arc(railX, cy + (slotH - 6 * s) / 2, 12 * s, 0, Math.PI * 2); mCtx.fill();
      mCtx.strokeStyle = dark ? '#0F172A' : '#FFFFFF'; mCtx.lineWidth = 3 * s; mCtx.stroke();

      const tx = railX + 42 * s;
      const tw = cw - 66 * s;
      mCtx.fillStyle = dark ? '#F8FAFC' : '#0F172A';
      mCtx.font = `700 ${Math.round(17 * s)}px "Noto Sans SC", sans-serif`;
      mCtx.textAlign = 'left'; mCtx.textBaseline = 'top';
      mCtx.fillText(`${st.num || `0${idx + 1}`}  ${st.title}`, tx, cy + 14 * s, tw - 84 * s);

      mCtx.fillStyle = done ? '#22C55E' : '#94A3B8';
      mCtx.font = `700 ${Math.round(13 * s)}px "IBM Plex Mono", sans-serif`;
      mCtx.textAlign = 'right';
      mCtx.fillText(done ? 'PASS ✓' : active ? `${Math.round(prog * 100)}%` : 'WAIT', railX + cw - 14 * s, cy + 16 * s);

      mCtx.fillStyle = dark ? '#94A3B8' : '#475569';
      mCtx.font = `500 ${Math.round(13 * s)}px "Noto Sans SC", sans-serif`;
      mCtx.textAlign = 'left';
      mCtx.fillText(st.sub || '', tx, cy + 44 * s, tw);

      const barY = cy + slotH - 28 * s;
      mCtx.fillStyle = dark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.08)';
      mCtx.beginPath(); mCtx.roundRect(tx, barY, tw, 9 * s, 4.5 * s); mCtx.fill();
      mCtx.fillStyle = done ? '#22C55E' : col;
      mCtx.beginPath(); mCtx.roundRect(tx, barY, tw * clamp01(0.08 + prog * 0.92), 9 * s, 4.5 * s); mCtx.fill();
      mCtx.restore();
    });

    const banY = box.y + box.h - banH - 8 * s;
    const ready = guardP > 0.35;
    mCtx.save();
    mCtx.fillStyle = ready ? (dark ? 'rgba(20, 62, 46, 0.95)' : 'rgba(220, 252, 231, 0.96)') : (dark ? 'rgba(24, 35, 56, 0.9)' : '#F8FAFC');
    mCtx.strokeStyle = ready ? '#22C55E' : (dark ? 'rgba(148,163,184,0.30)' : 'rgba(15,23,42,0.14)');
    mCtx.lineWidth = 2 * s;
    mCtx.beginPath(); mCtx.roundRect(x0, banY, cw, banH, 14 * s); mCtx.fill(); mCtx.stroke();
    mCtx.fillStyle = ready ? (dark ? '#86EFAC' : '#15803D') : (dark ? '#CBD5E1' : '#334155');
    mCtx.font = `700 ${Math.round(16 * s)}px "Noto Sans SC", sans-serif`;
    mCtx.textAlign = 'center'; mCtx.textBaseline = 'middle';
    mCtx.fillText(ready ? (md.readyText || '✓ 检查全部亮绿灯：准许合入与发布') : (md.waitText || '正在按序检查：异常立即拦截'), x0 + cw / 2, banY + banH / 2);
    mCtx.restore();

    return { anchor: { x: x0 + cw * 0.15, y: topStart + slotH } };
  }

  function drawNodeFlowOrStack(mCtx, box, t, p, accent, dark, isStack) {
    const md = props.mechanismData || {};
    const items = Array.isArray(md.layers || md.nodes) ? (md.layers || md.nodes).slice(0, 4) : (isStack
      ? ['表现交互层 · UI', '状态与路由 · State', '业务接口层 · Service', '数据与持久化 · Storage']
      : ['浏览器发起交互', '网关鉴权校验', '引擎并行处理', '返回新界面状态']);
    const x0 = box.x + Math.round(28 * s);
    const w = box.w - Math.round(56 * s);
    const topY = box.y + Math.round(24 * s);
    const slotH = Math.round(86 * s);
    const gap = Math.round(20 * s);
    const sweep = p * (items.length - 1);

    items.forEach((txt, idx) => {
      const y = topY + idx * (slotH + gap);
      const focus = clamp01(1 - Math.abs(idx - sweep) * 0.85);
      mCtx.save();
      mCtx.fillStyle = focus > 0.35 ? (dark ? 'rgba(30, 41, 59, 0.96)' : '#FFFFFF') : (dark ? 'rgba(20, 30, 48, 0.82)' : '#F8FAFC');
      mCtx.strokeStyle = focus > 0.35 ? accent : (dark ? 'rgba(148,163,184,0.24)' : 'rgba(15,23,42,0.14)');
      mCtx.lineWidth = (1.5 + 1.2 * focus) * s;
      mCtx.beginPath(); mCtx.roundRect(x0, y, w, slotH, 14 * s); mCtx.fill(); mCtx.stroke();
      mCtx.fillStyle = dark ? '#F8FAFC' : '#0F172A';
      mCtx.font = `700 ${Math.round(18 * s)}px "Noto Sans SC", sans-serif`;
      mCtx.textAlign = 'left'; mCtx.textBaseline = 'middle';
      mCtx.fillText(String(txt), x0 + 24 * s, y + slotH / 2, w - 48 * s);
      mCtx.restore();
    });
    const packetY = topY + slotH / 2 + ((p * 1.5) % 1) * ((items.length - 1) * (slotH + gap));
    mCtx.save();
    mCtx.fillStyle = accent;
    mCtx.shadowColor = accent;
    mCtx.shadowBlur = 14 * s;
    mCtx.beginPath(); mCtx.arc(x0 + w - 26 * s, packetY, 7 * s, 0, Math.PI * 2); mCtx.fill();
    mCtx.restore();
    return { anchor: { x: x0 + 24 * s, y: topY + slotH } };
  }

  return {
    async init(input = {}, context = {}) {
      props = input || {};
      contextRef = context || {};
      dur = Math.max(1500, Number(context.durationMs) || 9000);
      cues = context.narration?.cuesById || props.cues || {};
      ({ ctx, W, H, s } = createCanvasStage(document.getElementById('root'), context));

      const caps = context.captures || {};
      const cap = (props.captureId && caps[props.captureId]) || Object.values(caps)[0] || null;
      if (cap) assets = await loadCaptureAssets(cap);
      else fallbackImg = createPlaceholderWebImage(props.badge || 'Split Explain', resolveThemeAccent(context, '#A78BFA'), !isLightTheme(context));
      await document.fonts.ready;
    },
    seek(timeMs) {
      const dark = !isLightTheme(contextRef);
      const accent = props.accent || resolveThemeAccent(contextRef, '#A78BFA');
      const p = clamp01(timeMs / dur);
      drawStudioBackdrop(ctx, W, H, s, { dark, accent });
      drawHeaderBar(ctx, W, H, s, {
        badge: props.badge || '实景与内部机制联动',
        rightText: props.rightText || 'REAL UI  +  CAUSAL MECHANISM',
        accent,
        dark,
        progress: p,
        schematic: props.schematic === true,
      });

      const regions = assets?.capture?.regions || { main: { x: 0.2, y: 0.2, w: 0.6, h: 0.45, label: '核心界面' } };
      const stops = Array.isArray(props.stops) && props.stops.length
        ? props.stops
        : Object.keys(regions).slice(0, 3).map((k, idx, arr) => ({
            atMs: Math.round((idx / Math.max(1, arr.length)) * dur * 0.72),
            region: k,
            scale: 1.4,
            label: regions[k].label || k,
          }));
      const cam = computeWebCamera(regions, stops, timeMs, cues);
      const interSteps = Array.isArray(props.interactions) && props.interactions.length ? props.interactions : null;
      const interaction = computeWebInteraction(assets || { regions, interactions: [{ id: 'act', kind: 'click', region: Object.keys(regions)[0] }] }, interSteps, timeMs, cues);

      const mech = props.mechanism || 'branch-merge';
      const out = drawSplitExplain(ctx, W, H, {
        side: props.variant === 'web-right' ? 'right' : 'left',
        splitRatio: props.splitRatio ?? 0.50,
        captureImg: assets?.image || fallbackImg,
        afterImg: assets?.afterImage || null,
        interaction,
        showCursor: props.showCursor !== false,
        camera: cam,
        dark,
        accent,
        browserOpts: {
          url: assets?.capture?.pageUrl || '',
          accent,
          spotlightOpacity: 0.44,
        },
        panelTitle: props.panelTitle || '内部运作原理拆解',
        panelSubtitle: props.panelSubtitle || '界面操作触发内部状态流转',
        beamProgress: clamp01((p - 0.12) / 0.28),
        safeBottomFraction: 0.205,
        renderMechanism(mCtx, box) {
          if (mech === 'pipeline') return drawPipeline(mCtx, box, timeMs, p, accent, dark);
          if (mech === 'request-flow' || mech === 'layered-stack') return drawNodeFlowOrStack(mCtx, box, timeMs, p, accent, dark, mech === 'layered-stack');
          return drawBranchMerge(mCtx, box, timeMs, p, accent, dark);
        },
      });

      return { focusAnchor: out?.focusAnchor || { cx: 0.5, cy: 0.45 } };
    },
    destroy() {
      assets?.destroy();
    },
  };
}
