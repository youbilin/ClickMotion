import { formatCaptionLines } from '../captions/captions.js';
import { mount as mountCvcapStage } from '../primitives/cvcap-cinema-stage.js';
import { mount as mountContinuousCanvas } from '../primitives/continuous-canvas.js';
import { mount as mountCodeMagicMove } from '../primitives/code-magic-move.js';
import { mount as mountTerminalTrace } from '../primitives/terminal-trace.js';
import { mount as mountEditorialStatement } from '../primitives/editorial-statement.js';
import { mount as mountBenchmark } from '../primitives/benchmark-motion.js';
import { mount as mountSequence } from '../primitives/sequence-lane.js';
import { easeInOutCubic, resolvePalette } from '../primitives/palette.js';

const PRIMITIVE_MOUNTS = {
  'cvcap-stage': mountCvcapStage,
  'continuous-canvas': mountContinuousCanvas,
  'code-magic-move': mountCodeMagicMove,
  'terminal-trace': mountTerminalTrace,
  'editorial-statement': mountEditorialStatement,
  'benchmark-motion': mountBenchmark,
  'sequence-lane': mountSequence,
};

function isLightBg(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 155;
}

function applyCarryOverTransform(el, mechanism, u, isIncoming, width) {
  const ease = easeInOutCubic(u);
  if (!mechanism || mechanism === 'hard-contrast-cut') {
    el.style.opacity = isIncoming ? '1' : '0';
    el.style.transform = 'none';
    return;
  }
  if (mechanism === 'zoom-dive') {
    if (isIncoming) {
      el.style.opacity = ease.toFixed(3);
      el.style.transform = `scale(${(0.92 + 0.08 * ease).toFixed(4)})`;
    } else {
      el.style.opacity = (1 - ease).toFixed(3);
      el.style.transform = `scale(${(1 + 0.14 * ease).toFixed(4)})`;
    }
    return;
  }
  if (mechanism === 'depth-tilt-bridge') {
    if (isIncoming) {
      el.style.opacity = ease.toFixed(3);
      el.style.transform = `translate3d(${((1 - ease) * width * 0.08).toFixed(1)}px, 0, 0)`;
    } else {
      el.style.opacity = (1 - ease).toFixed(3);
      el.style.transform = `translate3d(${(-ease * width * 0.08).toFixed(1)}px, 0, 0)`;
    }
    return;
  }
  // camera-pan, token-morph, trace-continuation
  if (isIncoming) {
    el.style.opacity = ease.toFixed(3);
    el.style.transform = `translate3d(${((1 - ease) * 42).toFixed(1)}px, 0, 0)`;
  } else {
    el.style.opacity = (1 - ease).toFixed(3);
    el.style.transform = `translate3d(${(-ease * 42).toFixed(1)}px, 0, 0)`;
  }
}

class StageController {
  constructor() {
    this.stageEl = document.getElementById('cm-stage');
    this.captionLayer = document.getElementById('cm-caption-layer');
    this.timeline = null;
    this.mounted = new Map();
    this.transitionMs = 360;
  }

  async init(timeline) {
    this.destroy();
    this.timeline = timeline;
    const width = timeline.width || 1920;
    const height = timeline.height || 1080;
    const palette = resolvePalette(timeline.palette);
    document.documentElement.style.setProperty('--cm-accent', palette.accent);

    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    this.stageEl.style.background = palette.bg;
    for (const seg of timeline.segments || []) {
      const mountFn = PRIMITIVE_MOUNTS[seg.primitive];
      if (!mountFn) {
        throw new Error(`Unknown ClickMotion primitive: ${seg.primitive}`);
      }
      const slot = document.createElement('div');
      slot.className = 'cm-segment-slot';
      slot.dataset.segmentId = seg.id;
      slot.style.display = 'none';
      this.stageEl.appendChild(slot);

      const instance = await mountFn(slot, seg, {
        width,
        height,
        palette: seg.palette || timeline.palette,
      });
      this.mounted.set(seg.id, { seg, slot, instance });
    }
    await this.seek(0);
  }

  renderCaptions(tMs, currentSeg) {
    this.captionLayer.innerHTML = '';
    const captions = this.timeline?.captions || [];
    const cue = captions.find((c) => tMs >= c.startMs && tMs <= c.endMs);
    if (!cue) return;

    const palette = resolvePalette(currentSeg?.palette || this.timeline?.palette);
    const styleName = this.timeline?.captionStyle || 'editorial-serif';
    const cueEl = document.createElement('div');
    cueEl.className = `caption-cue caption-${styleName}${isLightBg(palette.bg) ? ' caption-light' : ''}`;

    const lines = formatCaptionLines(cue.words || [], {
      aspectRatio: this.timeline?.aspectRatio || '16:9',
      width: this.timeline?.width || 1920,
      height: this.timeline?.height || 1080,
    });

    for (const lineWords of lines) {
      const lineEl = document.createElement('div');
      lineEl.className = 'caption-line';
      for (const w of lineWords) {
        const span = document.createElement('span');
        const spoken = tMs >= w.startMs;
        const active = tMs >= w.startMs && tMs <= w.endMs;
        span.className = `caption-word${spoken ? ' spoken' : ''}${active ? ' active' : ''}${w.emphasis ? ' emphasis' : ''}`;
        span.textContent = w.renderedText ?? w.displayWord ?? w.word ?? '';
        lineEl.appendChild(span);
      }
      cueEl.appendChild(lineEl);
    }

    if (cue.translation) {
      const trEl = document.createElement('div');
      trEl.className = 'caption-translation';
      trEl.textContent = cue.translation;
      cueEl.appendChild(trEl);
    }

    this.captionLayer.appendChild(cueEl);
  }

  async seek(timeMs) {
    if (!this.timeline) return;
    const tMs = Math.max(0, Math.min(Number(timeMs) || 0, this.timeline.totalDurationMs || 0));
    const segments = this.timeline.segments || [];
    if (!segments.length) return;

    const width = this.timeline.width || 1920;
    const height = this.timeline.height || 1080;

    let activeIdx = segments.findIndex((s) => tMs >= s.startMs && tMs < s.endMs);
    if (activeIdx < 0) activeIdx = segments.length - 1;

    const activeSeg = segments[activeIdx];
    const prevSeg = activeIdx > 0 ? segments[activeIdx - 1] : null;
    const inTransition = Boolean(
      prevSeg
      && activeSeg.carryOver?.mechanism
      && activeSeg.carryOver.mechanism !== 'hard-contrast-cut'
      && tMs - activeSeg.startMs < this.transitionMs
    );

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const entry = this.mounted.get(seg.id);
      if (!entry) continue;

      if (i === activeIdx) {
        entry.slot.style.display = 'block';
        entry.slot.style.zIndex = '2';
        const localMs = Math.max(0, tMs - seg.startMs);
        const progress = Math.max(0, Math.min(1, localMs / Math.max(1, seg.durationMs)));
        await entry.instance.render(localMs, progress, {
          width,
          height,
          resolvedCues: seg.resolvedCues || [],
          globalTimeMs: tMs,
        });
        if (inTransition) {
          const u = (tMs - seg.startMs) / this.transitionMs;
          applyCarryOverTransform(entry.slot, seg.carryOver.mechanism, u, true, width);
        } else {
          entry.slot.style.opacity = '1';
          entry.slot.style.transform = 'none';
        }
      } else if (inTransition && i === activeIdx - 1) {
        entry.slot.style.display = 'block';
        entry.slot.style.zIndex = '1';
        const localMs = Math.max(0, Math.min(seg.durationMs, tMs - seg.startMs));
        await entry.instance.render(localMs, 1, { width, height, resolvedCues: seg.resolvedCues || [], globalTimeMs: tMs });
        const u = (tMs - activeSeg.startMs) / this.transitionMs;
        applyCarryOverTransform(entry.slot, activeSeg.carryOver.mechanism, u, false, width);
      } else {
        entry.slot.style.display = 'none';
      }
    }

    this.renderCaptions(tMs, activeSeg);
  }

  destroy() {
    for (const entry of this.mounted.values()) {
      try {
        entry.instance?.destroy?.();
      } catch {
        // Ignore cleanup errors
      }
    }
    this.mounted.clear();
    this.stageEl.innerHTML = '';
    this.captionLayer.innerHTML = '';
    this.timeline = null;
  }
}

window.__CLICKMOTION_STAGE__ = new StageController();
window.__CLICKMOTION_READY__ = true;
