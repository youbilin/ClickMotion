import { clamp01 } from 'cv/kit';
import { loadCaptureAssets, computeWebCamera, computeWebInteraction, drawWebStage } from 'cv/web-stage';
import { createCanvasStage, createPlaceholderWebImage, drawHeaderBar, drawStudioBackdrop, resolveGroundPalette } from '../../web-preset-shared.js';

export function createScene() {
  let canvas, ctx, W, H, s, assets = null, fallbackImg = null, props = {}, contextRef = {}, cues = {}, dur = 7000;
  return {
    async init(input = {}, context = {}) {
      props = input || {};
      contextRef = context || {};
      dur = Math.max(1500, Number(context.durationMs) || 7000);
      cues = context.narration?.cuesById || props.cues || {};
      ({ canvas, ctx, W, H, s } = createCanvasStage(document.getElementById('root'), context));

      const caps = context.captures || {};
      const cap = (props.captureId && caps[props.captureId]) || Object.values(caps)[0] || null;
      if (cap) {
        assets = await loadCaptureAssets(cap);
      } else {
        const pal = resolveGroundPalette(context);
        fallbackImg = createPlaceholderWebImage(props.title || 'Live Product Walkthrough', pal.accent, pal.dark);
      }
      await document.fonts.ready;
    },
    seek(timeMs) {
      const pal = resolveGroundPalette(contextRef);
      const dark = pal.dark;
      const accent = props.accent || pal.accent;
      const p = clamp01(timeMs / dur);
      drawStudioBackdrop(ctx, W, H, s, { dark, accent, palette: pal });

      const regions = assets?.capture?.regions || {
        hero: { x: 0.20, y: 0.05, w: 0.48, h: 0.14, label: props.title || '核心入口' },
        main: { x: 0.21, y: 0.22, w: 0.56, h: 0.36, label: '工作视图' },
      };
      const defaultStops = Object.keys(regions).slice(0, 3).map((key, idx, arr) => ({
        atMs: Math.round((idx / Math.max(1, arr.length)) * dur * 0.78),
        region: key,
        scale: 1.42 + idx * 0.08,
        holdDrift: 0.025,
        label: regions[key].label || key,
      }));
      const stops = Array.isArray(props.stops) && props.stops.length ? props.stops : defaultStops;

      const cam = computeWebCamera(regions, stops, timeMs, cues);
      const interSource = assets || { regions, interactions: [{ id: 'demo_click', kind: 'click', region: Object.keys(regions)[0] }] };
      const interSteps = Array.isArray(props.interactions) && props.interactions.length ? props.interactions : null;
      const interaction = computeWebInteraction(interSource, interSteps, timeMs, cues);

      const beats = Array.isArray(props.beats) && props.beats.length ? props.beats : stops.map((st) => st.label || st.region).slice(0, 4);
      const activeBeat = Math.min(Math.max(0, beats.length - 1), Math.floor(p * Math.max(1, beats.length)));

      drawHeaderBar(ctx, W, H, s, {
        badge: props.badge || props.title || assets?.capture?.label || '实景网页交互导览',
        rightText: assets?.capture?.pageUrl || '',
        accent,
        dark,
        progress: p,
        beats,
        activeBeat,
        schematic: props.schematic === true,
        palette: pal,
      });

      const out = drawWebStage(ctx, assets?.image || fallbackImg, {
        x: W * 0.044,
        y: H * 0.082,
        w: W * 0.912,
        h: H * 0.718,
      }, cam, {
        url: assets?.capture?.pageUrl || '',
        title: assets?.capture?.title || props.title || '',
        dark,
        accent,
        palette: pal,
        spotlightOpacity: props.variant === 'clean-tour' ? 0.16 : 0.44,
        highlightStyle: props.variant === 'clean-tour' ? 'outline' : 'brackets',
        safeBottomY: H * 0.798,
        afterImg: assets?.afterImage || null,
        interaction,
        showCursor: props.showCursor !== false,
      });

      return { focusAnchor: out?.focusAnchor || { cx: 0.5, cy: 0.45 } };
    },
    destroy() {
      assets?.destroy();
    },
  };
}
