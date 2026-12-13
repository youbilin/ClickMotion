import { clamp, clamp01, drawSurfacePanel, easeInOutCubic } from 'cv/kit';
import { createCanvasStage, drawHeaderBar, drawStudioBackdrop, hexRgba, resolveGroundPalette, shiftHex } from '../../web-preset-shared.js';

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
      const pal = resolveGroundPalette(contextRef);
      const dark = pal.dark;
      const accent = props.accent || pal.accent;
      const okCol = dark ? '#4ADE80' : '#15803D';
      const dangerCol = pal.danger || '#C53A2B';
      const p = clamp01(timeMs / dur);

      drawStudioBackdrop(ctx, W, H, s, { dark, accent, palette: pal });
      drawHeaderBar(ctx, W, H, s, {
        badge: props.badge || '代码变更逐行解析',
        rightText: props.fileName || 'src/workflow/merge-guard.ts',
        accent,
        dark,
        progress: p,
        schematic: props.schematic === true,
        palette: pal,
      });

      const lines = Array.isArray(props.lines) && props.lines.length ? props.lines.slice(0, 14) : [
        { num: 12, kind: 'ctx', code: 'export async function validatePullRequest(pr) {' },
        { num: 13, kind: 'del', code: '  return pr.approvals > 0;' },
        { num: 14, kind: 'add', code: '  const checksOk = await runAutomatedChecks(pr.headSha);' },
        { num: 15, kind: 'add', code: '  if (!checksOk) return { merged: false, reason: "checks" };' },
        { num: 16, kind: 'ctx', code: '  return { merged: pr.approvals >= 1 && !pr.conflicts };' },
        { num: 17, kind: 'ctx', code: '}' },
      ];

      const highlights = Array.isArray(props.highlights) && props.highlights.length ? props.highlights : [
        { lineIndex: 1, title: '旧规则隐患', desc: '仅靠人工点赞就放行，未运行自动检查', atMs: 0 },
        { lineIndex: 2, title: '新增自动防线', desc: '合并前自动运行全部构建与单元测试', atMs: dur * 0.34 },
        { lineIndex: 3, title: '失败阻断护栏', desc: '校验未通过时自动拦截合并并给出原因', atMs: dur * 0.68 },
      ];

      const resolved = highlights.map((h, idx) => ({
        ...h,
        tAt: Number.isFinite(Number(h.atMs))
          ? Number(h.atMs)
          : (h.cue && Number.isFinite(Number(cues?.[h.cue])) ? Number(cues[h.cue]) : (idx / Math.max(1, highlights.length)) * dur * 0.72),
      })).sort((a, b) => a.tAt - b.tAt);

      let curIdx = 0;
      for (let i = 0; i < resolved.length; i += 1) {
        if (timeMs >= resolved[i].tAt) curIdx = i;
      }
      const prevIdx = Math.max(0, curIdx - 1);
      const transP = easeInOutCubic(clamp01((timeMs - resolved[curIdx].tAt) / 650));
      const focusLineFloat = (resolved[prevIdx]?.lineIndex ?? 0) + ((resolved[curIdx]?.lineIndex ?? 0) - (resolved[prevIdx]?.lineIndex ?? 0)) * transP;
      const activeHl = resolved[curIdx] || resolved[0];

      const winX = W * 0.055;
      const winY = H * 0.105;
      const winW = props.variant === 'annotated-code' ? W * 0.60 : W * 0.89;
      const winH = H * 0.685;

      drawSurfacePanel(ctx, winX, winY, winW, winH, 18 * s, {
        dark,
        fillTop: pal.surface,
        fillBottom: pal.bg,
        borderColor: pal.line,
        accentRim: accent,
        shadow: true,
      });

      // Animated ambient focal glow drifting smoothly across the code window purely from p
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(winX + 2, winY + 2, winW - 4, winH - 4, 16 * s);
      ctx.clip();
      const glowX = winX + winW * (0.18 + 0.64 * p);
      const glowY = winY + winH * (0.38 + 0.24 * Math.sin(p * Math.PI * 1.5));
      const glowR = winW * 0.42;
      const glow = ctx.createRadialGradient(glowX, glowY, 0, glowX, glowY, glowR);
      glow.addColorStop(0, hexRgba(accent, dark ? 0.18 : 0.12));
      glow.addColorStop(0.55, hexRgba(accent, dark ? 0.06 : 0.04));
      glow.addColorStop(1, hexRgba(accent, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(winX, winY, winW, winH);
      ctx.restore();

      const chromeH = Math.round(44 * s);
      ctx.fillStyle = shiftHex(pal.bg, dark ? 10 : -8);
      ctx.beginPath(); ctx.roundRect(winX + 1, winY + 1, winW - 2, chromeH, [16 * s, 16 * s, 0, 0]); ctx.fill();
      for (const [idx, c] of ['#FF5F56', '#FFBD2E', '#27C93F'].entries()) {
        ctx.fillStyle = c;
        ctx.beginPath(); ctx.arc(winX + 24 * s + idx * 20 * s, winY + chromeH / 2, 6 * s, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = pal.muted;
      ctx.font = `600 ${Math.round(13 * s)}px "IBM Plex Mono", monospace`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(props.fileName || 'merge-guard.ts', winX + winW / 2, winY + chromeH / 2 + 1);

      const codeTop = winY + chromeH + 20 * s;
      const rowH = Math.min(Math.round(54 * s), Math.floor((winH - chromeH - 44 * s) / lines.length));
      const padL = winX + 24 * s;
      const gutterW = 54 * s;

      // Smoothly gliding spotlight highlight row + bold sweep bar with glowing leading head
      const lineDrift = 0.06 * Math.sin(p * Math.PI * 2);
      const spotY = codeTop + clamp(focusLineFloat + lineDrift, 0, Math.max(0, lines.length - 1)) * rowH;
      const trackL = winX + 12 * s;
      const trackW = winW - 24 * s;
      const sweepSpan = trackW * clamp01(0.06 + 0.94 * p);
      ctx.save();
      ctx.fillStyle = hexRgba(accent, dark ? 0.16 : 0.11);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.8 * s;
      ctx.beginPath(); ctx.roundRect(trackL, spotY, trackW, rowH - 4 * s, 8 * s); ctx.fill(); ctx.stroke();
      ctx.fillStyle = accent;
      ctx.beginPath(); ctx.roundRect(trackL, spotY + rowH - 8 * s, Math.max(16 * s, sweepSpan), 6 * s, 3 * s); ctx.fill();
      ctx.fillStyle = pal.ink;
      ctx.beginPath(); ctx.arc(trackL + Math.max(16 * s, sweepSpan), spotY + rowH - 5 * s, 6 * s, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.2 * s;
      ctx.stroke();
      ctx.restore();

      const addLineIndices = lines.reduce((arr, ln, i) => {
        if ((ln.kind || 'ctx') === 'add') arr.push(i);
        return arr;
      }, []);
      const delCount = lines.filter((ln) => ln.kind === 'del').length;

      lines.forEach((ln, idx) => {
        const y = codeTop + idx * rowH;
        const k = ln.kind || 'ctx';
        if (k === 'add' || k === 'del') {
          ctx.fillStyle = k === 'add' ? hexRgba(okCol, 0.12) : hexRgba(dangerCol, 0.12);
          ctx.fillRect(winX + 14 * s, y, winW - 28 * s, rowH - 4 * s);
        }
        ctx.fillStyle = pal.muted;
        ctx.font = `600 ${Math.round(14 * s)}px "IBM Plex Mono", monospace`;
        ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillText(String(ln.num ?? idx + 1), padL + 26 * s, y + (rowH - 4 * s) / 2);

        const mark = k === 'add' ? '+' : k === 'del' ? '-' : ' ';
        ctx.fillStyle = k === 'add' ? okCol : k === 'del' ? dangerCol : pal.muted;
        ctx.textAlign = 'center';
        ctx.fillText(mark, padL + 42 * s, y + (rowH - 4 * s) / 2);

        const fullCode = String(ln.code || '');
        let shownCode = fullCode;
        let showCaret = false;
        if (k === 'add' && addLineIndices.length) {
          const addRank = addLineIndices.indexOf(idx);
          const sliceSpan = (0.92 - 0.08) / addLineIndices.length;
          const startP = 0.08 + addRank * sliceSpan;
          const localP = clamp01((p - startP) / Math.max(0.08, sliceSpan));
          const visibleChars = p >= startP + sliceSpan ? fullCode.length : Math.floor(fullCode.length * localP);
          shownCode = fullCode.slice(0, visibleChars);
          showCaret = p >= startP && p <= startP + sliceSpan && p < 0.96;
        }

        ctx.fillStyle = k === 'del' ? dangerCol : (k === 'add' ? okCol : pal.ink);
        ctx.font = `500 ${Math.round(17 * s)}px "IBM Plex Mono", "JetBrains Mono", "Noto Sans SC", monospace`;
        ctx.textAlign = 'left';
        const codeX = padL + gutterW + 10 * s;
        const codeMidY = y + (rowH - 4 * s) / 2;
        const maxCodeW = winW - gutterW - 60 * s;
        ctx.fillText(shownCode, codeX, codeMidY, maxCodeW);

        if (showCaret) {
          const caretW = Math.min(maxCodeW, ctx.measureText(shownCode).width);
          ctx.fillStyle = accent;
          ctx.fillRect(codeX + caretW + 2 * s, codeMidY - 10 * s, 2.8 * s, 20 * s);
        }
      });

      // Explanatory card with live diff telemetry & progress bar (bounded within window safe band)
      const noteX = props.variant === 'annotated-code' ? winX + winW + 24 * s : winX + winW - Math.min(440 * s, winW * 0.44);
      const noteW = props.variant === 'annotated-code' ? W * 0.275 : Math.min(410 * s, winW * 0.42);
      const noteH = Math.round(142 * s);
      const noteY = props.variant === 'annotated-code' ? winY + Math.round(80 * s) + (spotY - codeTop) * 0.45 : winY + winH - noteH - 22 * s;
      drawSurfacePanel(ctx, noteX, noteY, noteW, noteH, 14 * s, {
        dark,
        fillTop: pal.surface,
        fillBottom: pal.bg,
        borderColor: pal.line,
        accentRim: accent,
        shadow: true,
      });

      ctx.fillStyle = accent;
      ctx.font = `700 ${Math.round(14 * s)}px "IBM Plex Mono", "Noto Sans SC", monospace`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(activeHl?.title || '关键改动', noteX + 18 * s, noteY + 16 * s, noteW - 110 * s);

      ctx.textAlign = 'right';
      ctx.fillStyle = okCol;
      ctx.fillText(`+${addLineIndices.length} / -${delCount}`, noteX + noteW - 18 * s, noteY + 16 * s, 84 * s);

      ctx.textAlign = 'left';
      ctx.fillStyle = pal.ink;
      ctx.font = `500 ${Math.round(15 * s)}px "Noto Sans SC", sans-serif`;
      ctx.fillText(activeHl?.desc || '', noteX + 18 * s, noteY + 46 * s, noteW - 36 * s);

      // Live review progress bar & moving pulse dot inside note card
      const meterX = noteX + 18 * s;
      const meterY = noteY + noteH - 36 * s;
      const meterW = noteW - 36 * s;
      ctx.fillStyle = hexRgba(pal.line, 0.65);
      ctx.beginPath(); ctx.roundRect(meterX, meterY + 14 * s, meterW, 7 * s, 3.5 * s); ctx.fill();
      ctx.fillStyle = accent;
      const fillW = Math.max(8 * s, meterW * p);
      ctx.beginPath(); ctx.roundRect(meterX, meterY + 14 * s, fillW, 7 * s, 3.5 * s); ctx.fill();
      const pulseR = (4.5 + 1.5 * Math.sin(p * Math.PI * 6)) * s;
      ctx.beginPath(); ctx.arc(meterX + fillW, meterY + 17.5 * s, pulseR, 0, Math.PI * 2); ctx.fill();

      ctx.font = `600 ${Math.round(11 * s)}px "IBM Plex Mono", sans-serif`;
      ctx.fillStyle = pal.muted;
      ctx.fillText(props.meterLabel || 'DIFF REVIEW', meterX, meterY - 2 * s);
      ctx.textAlign = 'right';
      ctx.fillText(`${Math.round(p * 100)}%`, meterX + meterW, meterY - 2 * s);
      ctx.textAlign = 'left';

      return { focusAnchor: { cx: (winX + winW * 0.5) / W, cy: (spotY + rowH / 2) / H } };
    },
    destroy() {},
  };
}
