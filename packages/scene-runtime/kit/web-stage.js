/**
 * ClickVideo Web-Stage Kit (`cv/web-stage`).
 *
 * Bridges real captured browser evidence (16:9 screenshots, normalized DOM target
 * regions, redacted element crops, and smooth scroll clips) with deterministic
 * Canvas2D choreography, spotlight framing, split-screen mechanism animations,
 * and 2.5D card stacks.
 */

import { clamp, clamp01, easeInOutCubic, easeOutCubic } from './choreo.js';
import { drawBevelStroke, drawContactShadow, drawGlowBeam, drawSurfacePanel, drawTechnicalCallout } from './surface.js';

function loadHtmlImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (w > 0 && h > 0 && typeof document !== 'undefined') {
        const baked = document.createElement('canvas');
        baked.width = w;
        baked.height = h;
        baked.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(baked);
        return;
      }
      resolve(img);
    };
    img.onerror = () => reject(new Error(`Failed to load capture image: ${src}`));
    img.src = src;
  });
}

function loadHtmlVideo(src) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.onloadeddata = () => resolve(video);
    video.onerror = () => reject(new Error(`Failed to load capture video: ${src}`));
    video.src = src;
    video.load();
  });
}

/**
 * Preloads all visual assets belonging to a `context.captures[id]` entry.
 */
export async function loadCaptureAssets(capture) {
  if (!capture || typeof capture !== 'object') {
    throw new Error('loadCaptureAssets requires a valid capture object from context.captures.');
  }
  const cache = new Map();
  const loadCached = (src) => {
    if (!src) return Promise.resolve(null);
    if (!cache.has(src)) cache.set(src, loadHtmlImage(src));
    return cache.get(src);
  };
  const [image, afterImage] = await Promise.all([
    loadCached(capture.url),
    loadCached(capture.afterUrl),
  ]);
  const crops = {};
  const cropEntries = Object.entries(capture.crops || {});
  if (cropEntries.length) {
    const loadedCrops = await Promise.all(
      cropEntries.map(async ([key, item]) => [key, await loadCached(item?.url)]),
    );
    for (const [key, img] of loadedCrops) {
      if (img) crops[key] = img;
    }
  }
  const interactions = await Promise.all(
    (capture.interactions || []).map(async (item) => {
      const [beforeImage, itemAfterImage] = await Promise.all([
        loadCached(item.beforeUrl || capture.url),
        loadCached(item.afterUrl || capture.afterUrl),
      ]);
      return {
        ...item,
        beforeImage: beforeImage || image,
        afterImage: itemAfterImage || afterImage || beforeImage || image,
      };
    }),
  );
  const video = capture.clipUrl ? await loadHtmlVideo(capture.clipUrl) : null;

  async function seekVideo(timeMs) {
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return null;
    const target = Math.max(0, Math.min(video.duration - 0.001, (Number(timeMs) || 0) / 1000));
    if (Math.abs(video.currentTime - target) > 0.0005) {
      await new Promise((resolve) => {
        const done = () => {
          video.removeEventListener('seeked', done);
          resolve();
        };
        video.addEventListener('seeked', done, { once: true });
        video.currentTime = target;
      });
    }
    return video;
  }

  function destroy() {
    if (video) {
      video.removeAttribute('src');
      video.load();
    }
  }

  return { capture, image, afterImage, crops, interactions, video, seekVideo, destroy };
}

function formatDisplayUrl(rawUrl, fallbackTitle = '') {
  if (!rawUrl) return fallbackTitle || 'browser';
  try {
    const u = new URL(rawUrl);
    const path = u.pathname === '/' ? '' : u.pathname;
    const text = `${u.hostname}${path}`;
    return text.length > 54 ? `${text.slice(0, 51)}...` : text;
  } catch {
    return String(rawUrl).slice(0, 54);
  }
}

function containBox(srcW, srcH, dstW, dstH) {
  const sw = Math.max(1, srcW);
  const sh = Math.max(1, srcH);
  const scale = Math.min(dstW / sw, dstH / sh);
  const w = sw * scale;
  const h = sh * scale;
  return { x: (dstW - w) / 2, y: (dstH - h) / 2, w, h };
}

/**
 * Draws a crafted studio browser window shell and returns the inner content viewport box.
 */
export function drawBrowserFrame(ctx, x, y, w, h, {
  url = '',
  title = '',
  dark = true,
  radius = 16,
  chromeHeight = 40,
  accent = '#38BDF8',
  shadow = true,
  palette = null,
} = {}) {
  const chromeH = Math.max(26, Math.min(Math.round(h * 0.14), chromeHeight));
  const r = Math.max(6, Math.min(radius, w * 0.06, h * 0.06));
  const barBg = palette?.surface || (dark ? '#182338' : '#F1F5F9');
  const bodyBg = palette?.bg || (dark ? '#0F172A' : '#FFFFFF');
  const borderCol = palette?.line || (dark ? 'rgba(148, 163, 184, 0.34)' : 'rgba(15, 23, 42, 0.14)');

  ctx.save();
  if (shadow) {
    drawContactShadow(ctx, x + w / 2, y + h + 8, w * 0.48, Math.max(14, h * 0.055), {
      opacity: dark ? 0.44 : 0.18,
      color: dark ? '2, 6, 23' : '30, 41, 59',
    });
    ctx.save();
    ctx.shadowColor = dark ? 'rgba(2, 6, 23, 0.62)' : 'rgba(15, 23, 42, 0.16)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 14;
    ctx.fillStyle = bodyBg;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    ctx.restore();
  }

  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = bodyBg;
  ctx.fill();
  ctx.save();
  ctx.clip();

  // Chrome top bar
  ctx.fillStyle = barBg;
  ctx.fillRect(x, y, w, chromeH);

  // Window traffic dots
  const dotR = Math.max(3.5, Math.min(6, chromeH * 0.15));
  const dotY = y + chromeH / 2;
  const dotX0 = x + Math.round(chromeH * 0.56);
  const dotGap = Math.round(dotR * 3.1);
  const dotColors = ['#FF5F57', '#FEBC2E', '#28C840'];
  for (let i = 0; i < 3; i += 1) {
    ctx.beginPath();
    ctx.arc(dotX0 + i * dotGap, dotY, dotR, 0, Math.PI * 2);
    ctx.fillStyle = dotColors[i];
    ctx.fill();
  }

  // Domain pill
  const label = formatDisplayUrl(url, title);
  const pillW = Math.min(w * 0.56, Math.max(160, label.length * 8.4 + 34));
  const pillH = Math.round(chromeH * 0.62);
  const pillX = x + (w - pillW) / 2;
  const pillY = y + (chromeH - pillH) / 2;
  ctx.fillStyle = palette?.bg || (dark ? 'rgba(30, 41, 59, 0.88)' : 'rgba(226, 232, 240, 0.8)');
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, pillH / 2);
  ctx.fill();
  ctx.strokeStyle = palette?.line || (dark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.08)');
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = palette?.muted || (dark ? 'rgba(226, 232, 240, 0.84)' : 'rgba(30, 41, 59, 0.84)');
  ctx.font = `600 ${Math.max(11, Math.round(pillH * 0.5))}px "IBM Plex Mono", "Noto Sans SC", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + w / 2, dotY, pillW - 18);

  // Subtle accent indicator dot on far right
  ctx.beginPath();
  ctx.arc(x + w - chromeH * 0.55, dotY, Math.max(2.5, dotR * 0.72), 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();

  // Divider below titlebar
  ctx.fillStyle = borderCol;
  ctx.fillRect(x, y + chromeH - 1, w, 1);

  ctx.restore();

  // Outer specular border & bevel rim
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.stroke();

  drawBevelStroke(ctx, (c) => c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, Math.max(2, r - 0.5)), {
    lightColor: dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.85)',
    darkColor: 'rgba(2, 6, 23, 0.22)',
    width: 1,
    offset: 0.6,
  });
  ctx.restore();

  return {
    x,
    y,
    w,
    h,
    chromeHeight: chromeH,
    radius: r,
    contentX: x,
    contentY: y + chromeH,
    contentW: w,
    contentH: Math.max(2, h - chromeH),
  };
}

function resolveStopRegion(regions, stop) {
  if (!stop || stop.region == null) return null;
  if (typeof stop.region === 'string') return regions?.[stop.region] || null;
  if (typeof stop.region === 'object' && Number.isFinite(stop.region.x)) return stop.region;
  return null;
}

function constrainCam(fx, fy, scale) {
  const s = clamp(scale, 1, 2.8);
  const half = 0.5 / s;
  const cx = s <= 1.001 ? 0.5 : clamp(fx, half, 1 - half);
  const cy = s <= 1.001 ? 0.5 : clamp(fy, half, 1 - half);
  const tx = clamp(0.5 - s * cx, 1 - s, 0);
  const ty = clamp(0.5 - s * cy, 1 - s, 0);
  return { fx: cx, fy: cy, scale: s, tx, ty };
}

/**
 * Evaluates a C1-continuous camera path across named DOM regions synced to cues or timeMs.
 */
export function computeWebCamera(regions = {}, stops = [], timeMs = 0, cuesById = {}) {
  const t = Math.max(0, Number(timeMs) || 0);
  const resolved = (Array.isArray(stops) ? stops : [])
    .map((stop, idx) => {
      const atMs = Number.isFinite(Number(stop.atMs))
        ? Number(stop.atMs)
        : (stop.cue && Number.isFinite(Number(cuesById?.[stop.cue])) ? Number(cuesById[stop.cue]) : idx * 2400);
      const reg = resolveStopRegion(regions, stop);
      const fx = Number.isFinite(Number(stop.fx))
        ? Number(stop.fx)
        : (reg ? reg.x + reg.w / 2 : 0.5);
      const fy = Number.isFinite(Number(stop.fy))
        ? Number(stop.fy)
        : (reg ? reg.y + reg.h / 2 : 0.5);
      const autoScale = reg
        ? clamp(Math.min(0.62 / Math.max(0.12, reg.w), 0.58 / Math.max(0.12, reg.h)), 1.08, 2.25)
        : 1;
      const cam = constrainCam(fx, fy, stop.scale ?? autoScale);
      return {
        ...stop,
        atMs,
        transitionMs: Math.max(120, Number(stop.transitionMs) || 760),
        regionBox: reg,
        cam,
        label: stop.label || reg?.label || '',
        sublabel: stop.sublabel || '',
      };
    })
    .sort((a, b) => a.atMs - b.atMs);

  if (!resolved.length) {
    return { ...constrainCam(0.5, 0.5, 1), activeRegion: null, activeStop: null, highlightAlpha: 0, label: '', sublabel: '' };
  }

  let currentIdx = -1;
  for (let i = 0; i < resolved.length; i += 1) {
    if (t >= resolved[i].atMs) currentIdx = i;
  }
  if (currentIdx < 0) {
    const first = resolved[0];
    const base = first.regionBox ? constrainCam(0.5, 0.5, 1) : first.cam;
    return { ...base, activeRegion: null, activeStop: first, highlightAlpha: 0, label: '', sublabel: '' };
  }

  const cur = resolved[currentIdx];
  const prev = currentIdx > 0 ? resolved[currentIdx - 1] : { cam: constrainCam(0.5, 0.5, 1), regionBox: null };
  const elapsed = t - cur.atMs;
  const moveP = easeInOutCubic(clamp01(elapsed / cur.transitionMs));
  const fx = prev.cam.fx + (cur.cam.fx - prev.cam.fx) * moveP;
  const fy = prev.cam.fy + (cur.cam.fy - prev.cam.fy) * moveP;
  const baseScale = prev.cam.scale * (cur.cam.scale / prev.cam.scale) ** moveP;
  const holdMs = Math.max(0, elapsed - cur.transitionMs);
  const driftRate = Number.isFinite(Number(cur.holdDrift)) ? Number(cur.holdDrift) : 0.018;
  const drift = cur.regionBox ? Math.min(0.12, (holdMs / 1000) * driftRate) : (holdMs / 1000) * (driftRate * 0.6);
  const cam = constrainCam(fx, fy, baseScale + drift);
  const hlAlpha = cur.regionBox ? easeOutCubic(clamp01((elapsed - cur.transitionMs * 0.25) / 360)) : 0;

  return {
    ...cam,
    activeRegion: cur.regionBox,
    activeStop: cur,
    highlightAlpha: hlAlpha,
    label: cur.label,
    sublabel: cur.sublabel,
  };
}

function resolveInteractionForStep(interactions, regions, step, idx) {
  if (step?.interactionId) {
    const found = interactions.find((it) => it.id === step.interactionId);
    if (found) return found;
  }
  if (Number.isInteger(step?.index) && interactions[step.index]) return interactions[step.index];
  if (step?.region) {
    const byRegion = interactions.find((it) => it.region === step.region);
    if (byRegion) return byRegion;
    const reg = regions?.[step.region];
    if (reg) {
      return {
        id: `auto_${idx}`,
        kind: step.kind || 'click',
        region: step.region,
        point: { nx: reg.x + reg.w / 2, ny: reg.y + reg.h / 2 },
        nRect: reg,
      };
    }
  }
  if (interactions[idx]) return interactions[idx];
  return null;
}

/**
 * Evaluates a deterministic ClickDemo-style cursor & before->after interaction choreography
 * from recorded or step-specified webpage interactions.
 */
export function computeWebInteraction(captureOrAssets, steps = null, timeMs = 0, cuesById = {}) {
  const interactions = Array.isArray(captureOrAssets?.interactions)
    ? captureOrAssets.interactions
    : (Array.isArray(captureOrAssets?.capture?.interactions) ? captureOrAssets.capture.interactions : []);
  const regions = captureOrAssets?.capture?.regions || captureOrAssets?.regions || {};
  const t = Math.max(0, Number(timeMs) || 0);

  const rawSteps = Array.isArray(steps) && steps.length
    ? steps
    : interactions.map((it, idx) => ({ interactionId: it.id, atMs: idx * 2400 }));

  if (!rawSteps.length) {
    return {
      cursor: { visible: false, nx: 0.78, ny: 0.76, kind: 'arrow', scale: 1, tiltDeg: 0, hoverGlow: 0, rippleInner: 0, rippleOuter: 0, opacity: 0 },
      activeInteraction: null,
      activeIndex: -1,
      useAfter: false,
      afterMix: 0,
      typedSlice: '',
      activeRegion: null,
    };
  }

  let prevPoint = { nx: 0.78, ny: 0.76 };
  const timeline = rawSteps.map((step, idx) => {
    const atMs = Number.isFinite(Number(step?.atMs))
      ? Number(step.atMs)
      : (step?.cue && Number.isFinite(Number(cuesById?.[step.cue])) ? Number(cuesById[step.cue]) : idx * 2400);
    const inter = resolveInteractionForStep(interactions, regions, step, idx);
    const reg = (inter?.region && regions?.[inter.region]) || inter?.nRect || (step?.region && regions?.[step.region]) || null;
    const pt = step?.point
      ? { nx: clamp01(step.point.nx), ny: clamp01(step.point.ny) }
      : (inter?.point ? { nx: clamp01(inter.point.nx), ny: clamp01(inter.point.ny) } : (reg ? { nx: reg.x + reg.w / 2, ny: reg.y + reg.h / 2 } : { nx: 0.5, ny: 0.5 }));
    const fromPt = step?.startPoint ? { nx: clamp01(step.startPoint.nx), ny: clamp01(step.startPoint.ny) } : prevPoint;
    prevPoint = pt;
    const durationMs = Math.max(600, Number(step?.durationMs) || 1700);
    const clickAtFraction = clamp(step?.clickAtFraction ?? 0.56, 0.25, 0.85);
    return {
      step,
      idx,
      atMs,
      durationMs,
      clickAtMs: atMs + durationMs * clickAtFraction,
      clickAtFraction,
      switchOnClick: step?.switchOnClick !== false,
      transitionMs: Math.max(40, Number(step?.transitionMs) || 220),
      inter,
      reg,
      fromPt,
      toPt: pt,
    };
  }).sort((a, b) => a.atMs - b.atMs);

  let activeIdx = 0;
  for (let i = 0; i < timeline.length; i += 1) {
    if (t >= timeline[i].atMs) activeIdx = i;
  }
  const cur = timeline[activeIdx];
  const localT = t - cur.atMs;
  if (localT < 0) {
    return {
      cursor: { visible: true, nx: cur.fromPt.nx, ny: cur.fromPt.ny, kind: 'arrow', scale: 1, tiltDeg: 0, hoverGlow: 0, rippleInner: 0, rippleOuter: 0, opacity: clamp01(1 - Math.abs(localT) / 900) },
      activeInteraction: cur.inter,
      activeIndex: cur.idx,
      useAfter: false,
      afterMix: 0,
      typedSlice: '',
      activeRegion: cur.reg,
    };
  }

  const u = clamp01(localT / cur.durationMs);
  const glideEnd = Math.min(0.42, cur.clickAtFraction - 0.12);
  const clickFrac = cur.clickAtFraction;
  const moveP = easeInOutCubic(clamp01(u / Math.max(0.12, glideEnd)));

  const dx = cur.toPt.nx - cur.fromPt.nx;
  const dy = cur.toPt.ny - cur.fromPt.ny;
  const dist = Math.hypot(dx, dy);
  const nxNorm = dist > 1e-4 ? -dy / dist : 0;
  const nyNorm = dist > 1e-4 ? dx / dist : 0;
  const bow = Math.sin(moveP * Math.PI) * Math.min(0.048, dist * 0.22);
  const nx = cur.fromPt.nx + dx * moveP + nxNorm * bow;
  const ny = cur.fromPt.ny + dy * moveP + nyNorm * bow;

  const isType = cur.inter?.kind === 'type';
  const isHoverOnly = cur.inter?.kind === 'hover';
  const moving = u < glideEnd;
  const inHover = u >= glideEnd && u < clickFrac;
  const inPress = !isHoverOnly && u >= clickFrac && u < clickFrac + 0.14;

  let kind = 'arrow';
  if (inHover) kind = isType ? 'text' : 'pointer';
  else if (inPress) kind = isType ? 'text' : 'click';
  else if (u >= clickFrac && !isType && !isHoverOnly) kind = 'pointer';
  else if (isType && u >= clickFrac) kind = 'text';

  let scale = 1;
  if (!isHoverOnly && u >= clickFrac && u < clickFrac + 0.18) {
    const cp = (u - clickFrac) / 0.18;
    scale = cp < 0.45 ? 1 - 0.17 * easeOutCubic(cp / 0.45) : 0.83 + 0.17 * easeOutCubic((cp - 0.45) / 0.55);
  }
  const tiltDeg = moving ? clamp(dx * 18, -10, 10) * Math.sin(moveP * Math.PI) : 0;
  const hoverGlow = u >= glideEnd * 0.72 ? easeOutCubic(clamp01((u - glideEnd * 0.72) / 0.24)) * (u > clickFrac + 0.30 ? clamp01(1 - (u - (clickFrac + 0.30)) / 0.25) : 1) : 0;

  let rippleInner = 0;
  let rippleOuter = 0;
  if (!isHoverOnly && t >= cur.clickAtMs) {
    const sinceClick = t - cur.clickAtMs;
    if (sinceClick < 520) rippleInner = easeOutCubic(sinceClick / 520);
    if (sinceClick >= 75 && sinceClick < 740) rippleOuter = easeOutCubic((sinceClick - 75) / 665);
  }

  const idleAfter = Math.max(0, localT - cur.durationMs);
  const opacity = idleAfter > 900 ? clamp(1 - (idleAfter - 900) / 700, 0.35, 1) : 1;

  const clicked = t >= cur.clickAtMs;
  const useAfter = cur.switchOnClick && clicked && !isHoverOnly;
  const afterMix = useAfter ? easeOutCubic(clamp01((t - cur.clickAtMs) / cur.transitionMs)) : 0;

  let typedSlice = '';
  if (isType && cur.inter?.typedText && clicked) {
    const full = cur.inter.typedText;
    const typeElapsed = Math.max(0, t - cur.clickAtMs);
    const stamps = cur.inter.timestamps;
    if (Array.isArray(stamps) && stamps.length) {
      const count = stamps.filter((ts) => ts <= typeElapsed).length;
      typedSlice = [...full].slice(0, count).join('');
    } else {
      const charMs = cur.inter.charDelayMs || 40;
      const chars = Math.min([...full].length, Math.floor(typeElapsed / charMs));
      typedSlice = [...full].slice(0, chars).join('');
    }
  }

  return {
    cursor: { visible: true, nx: clamp01(nx), ny: clamp01(ny), kind, scale, tiltDeg, hoverGlow, rippleInner, rippleOuter, opacity },
    activeInteraction: cur.inter,
    activeIndex: cur.idx,
    useAfter,
    afterMix,
    typedSlice,
    activeRegion: cur.reg,
  };
}

/**
 * Renders vector cursor, hover halo, and concentric click ripples mapped to the exact camera view.
 */
export function drawWebCursor(ctx, stageMetrics, camera, cursorState, { accent = '#38BDF8', dark = true } = {}) {
  if (!cursorState?.visible || !stageMetrics) return;
  const { contentX, contentY, contentW, contentH, fit } = stageMetrics;
  const cam = camera || { fx: 0.5, fy: 0.5, scale: 1, tx: 0, ty: 0 };
  const s = clamp(cam.scale ?? 1, 1, 2.8);
  const tx = Number.isFinite(cam.tx) ? cam.tx : clamp(0.5 - s * (cam.fx ?? 0.5), 1 - s, 0);
  const ty = Number.isFinite(cam.ty) ? cam.ty : clamp(0.5 - s * (cam.fy ?? 0.5), 1 - s, 0);
  const fx = fit ? fit.x + cursorState.nx * fit.w : cursorState.nx * contentW;
  const fy = fit ? fit.y + cursorState.ny * fit.h : cursorState.ny * contentH;
  const px = contentX + tx * contentW + s * fx;
  const py = contentY + ty * contentH + s * fy;

  const uiScale = Math.max(0.85, Math.min(1.6, contentW / 1100));
  const opacity = clamp01(cursorState.opacity ?? 1);
  if (opacity <= 0.02) return;

  ctx.save();
  ctx.globalAlpha *= opacity;

  // Hover glow under pointer tip
  if ((cursorState.hoverGlow || 0) > 0.02) {
    const r = 28 * uiScale;
    const g = ctx.createRadialGradient(px, py, 2, px, py, r);
    g.addColorStop(0, `rgba(56, 189, 248, ${(0.38 * cursorState.hoverGlow).toFixed(3)})`);
    g.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Double concentric expanding click ripples
  for (const [prog, maxR, widthMul] of [
    [cursorState.rippleInner || 0, 34 * uiScale, 1],
    [cursorState.rippleOuter || 0, 56 * uiScale, 0.72],
  ]) {
    if (prog > 0.01 && prog < 0.99) {
      ctx.save();
      ctx.globalAlpha *= (1 - prog) * 0.85;
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(1.5, 2.6 * uiScale * widthMul);
      ctx.beginPath();
      ctx.arc(px, py, 6 * uiScale + maxR * prog, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.translate(px, py);
  ctx.rotate(((cursorState.tiltDeg || 0) * Math.PI) / 180);
  const cScale = (cursorState.scale ?? 1) * uiScale;
  ctx.scale(cScale, cScale);

  ctx.shadowColor = dark ? 'rgba(2, 6, 23, 0.58)' : 'rgba(15, 23, 42, 0.36)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetX = 1.5;
  ctx.shadowOffsetY = 3;

  if (cursorState.kind === 'text') {
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -11); ctx.lineTo(0, 11);
    ctx.moveTo(-4.5, -11); ctx.lineTo(4.5, -11);
    ctx.moveTo(-4.5, 11); ctx.lineTo(4.5, 11);
    ctx.stroke();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();
  } else if (cursorState.kind === 'pointer' || cursorState.kind === 'click') {
    const pressDown = cursorState.kind === 'click' ? 1.5 : 0;
    ctx.beginPath();
    ctx.moveTo(0, pressDown);
    ctx.lineTo(0, 15 + pressDown);
    ctx.lineTo(4.2, 12.2 + pressDown);
    ctx.lineTo(7.4, 19.2 + pressDown);
    ctx.lineTo(10.2, 17.8 + pressDown);
    ctx.lineTo(7.0, 11.0 + pressDown);
    ctx.lineTo(12.2, 10.6 + pressDown);
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Accent dot ring on click tip
    if (cursorState.kind === 'click') {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(0, pressDown, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 19);
    ctx.lineTo(4.8, 14.8);
    ctx.lineTo(8.4, 22.6);
    ctx.lineTo(11.4, 21.1);
    ctx.lineTo(7.8, 13.4);
    ctx.lineTo(14.0, 13.0);
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  ctx.restore();
}

function drawCornerBrackets(ctx, rx, ry, rw, rh, color, alpha, scale = 1) {
  const len = Math.max(10, Math.min(24 * scale, rw * 0.28, rh * 0.28));
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, 2.8 * scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = color;
  ctx.shadowBlur = 14;
  const corners = [
    [[rx, ry + len], [rx, ry], [rx + len, ry]],
    [[rx + rw - len, ry], [rx + rw, ry], [rx + rw, ry + len]],
    [[rx + rw, ry + rh - len], [rx + rw, ry + rh], [rx + rw - len, ry + rh]],
    [[rx + len, ry + rh], [rx, ry + rh], [rx, ry + rh - len]],
  ];
  ctx.beginPath();
  for (const [p0, p1, p2] of corners) {
    ctx.moveTo(p0[0], p0[1]);
    ctx.lineTo(p1[0], p1[1]);
    ctx.lineTo(p2[0], p2[1]);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Renders a real captured webpage inside a studio browser shell with smooth DOM-region
 * camera zoom, spotlight dimming, corner-bracket highlights, and auto-dodging callout pins.
 */
export function drawWebStage(ctx, img, box, camera, {
  url = '',
  title = '',
  dark = true,
  accent = '#38BDF8',
  palette = null,
  spotlightOpacity = 0.44,
  highlightStyle = 'brackets',
  callout = null,
  safeBottomY = null,
  shadow = true,
  chromeHeight = 40,
  afterImg = null,
  interaction = null,
  showCursor = true,
} = {}) {
  const frame = drawBrowserFrame(ctx, box.x, box.y, box.w, box.h, { url, title, dark, accent, shadow, chromeHeight, palette });
  const { contentX, contentY, contentW, contentH } = frame;
  const cam = camera || { fx: 0.5, fy: 0.5, scale: 1, tx: 0, ty: 0, highlightAlpha: 0 };
  const s = clamp(cam.scale ?? 1, 1, 2.8);
  const tx = Number.isFinite(cam.tx) ? cam.tx : clamp(0.5 - s * (cam.fx ?? 0.5), 1 - s, 0);
  const ty = Number.isFinite(cam.ty) ? cam.ty : clamp(0.5 - s * (cam.fy ?? 0.5), 1 - s, 0);

  const beforeImg = interaction?.activeInteraction?.beforeImage || img;
  const resolvedAfterImg = interaction?.activeInteraction?.afterImage || afterImg;
  const srcW = beforeImg?.naturalWidth || beforeImg?.width || resolvedAfterImg?.naturalWidth || contentW;
  const srcH = beforeImg?.naturalHeight || beforeImg?.height || resolvedAfterImg?.naturalHeight || contentH;
  const fit = containBox(srcW, srcH, contentW, contentH);

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.w, box.h, frame.radius);
  ctx.clip();
  ctx.beginPath();
  ctx.rect(contentX, contentY, contentW, contentH);
  ctx.clip();

  if (beforeImg) {
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(contentX + tx * contentW, contentY + ty * contentH);
    ctx.scale(s, s);
    ctx.drawImage(beforeImg, fit.x, fit.y, fit.w, fit.h);
    if (interaction?.useAfter && resolvedAfterImg && (interaction.afterMix ?? 1) > 0.01) {
      ctx.globalAlpha *= clamp01(interaction.afterMix ?? 1);
      ctx.drawImage(resolvedAfterImg, fit.x, fit.y, fit.w, fit.h);
    }
    ctx.restore();
  }

  let focusAnchor = {
    cx: (contentX + contentW * 0.5) / (ctx.canvas?.width || 1920),
    cy: (contentY + contentH * 0.5) / (ctx.canvas?.height || 1080),
    x: contentX / (ctx.canvas?.width || 1920),
    y: contentY / (ctx.canvas?.height || 1080),
    w: contentW / (ctx.canvas?.width || 1920),
    h: contentH / (ctx.canvas?.height || 1080),
  };

  const reg = cam.activeRegion;
  const hlAlpha = clamp01(cam.highlightAlpha ?? 0);
  if (reg && hlAlpha > 0.02) {
    const pad = 8;
    const rx = contentX + tx * contentW + s * (fit.x + reg.x * fit.w) - pad;
    const ry = contentY + ty * contentH + s * (fit.y + reg.y * fit.h) - pad;
    const rw = s * (reg.w * fit.w) + pad * 2;
    const rh = s * (reg.h * fit.h) + pad * 2;
    const clampedRx = Math.max(contentX + 4, rx);
    const clampedRy = Math.max(contentY + 4, ry);
    const clampedRw = Math.max(8, Math.min(contentX + contentW - clampedRx - 4, rw));
    const clampedRh = Math.max(8, Math.min(contentY + contentH - clampedRy - 4, rh));

    if (spotlightOpacity > 0.01) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(contentX, contentY, contentW, contentH);
      ctx.roundRect(clampedRx, clampedRy, clampedRw, clampedRh, 10);
      ctx.fillStyle = `rgba(6, 10, 18, ${(spotlightOpacity * hlAlpha).toFixed(3)})`;
      ctx.fill('evenodd');
      ctx.restore();
    }

    if (highlightStyle === 'outline') {
      ctx.save();
      ctx.globalAlpha *= hlAlpha;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.roundRect(clampedRx, clampedRy, clampedRw, clampedRh, 10);
      ctx.stroke();
      ctx.restore();
    } else {
      drawCornerBrackets(ctx, clampedRx, clampedRy, clampedRw, clampedRh, accent, hlAlpha, Math.max(0.8, contentW / 1200));
    }

    const cw = ctx.canvas?.width || 1920;
    const ch = ctx.canvas?.height || 1080;
    focusAnchor = {
      cx: (clampedRx + clampedRw / 2) / cw,
      cy: (clampedRy + clampedRh / 2) / ch,
      x: clampedRx / cw,
      y: clampedRy / ch,
      w: clampedRw / cw,
      h: clampedRh / ch,
    };

    const calloutTitle = callout?.title ?? cam.label;
    const calloutSub = callout?.sub ?? cam.sublabel;
    if (calloutTitle) {
      const maxLabelY = (safeBottomY ?? (contentY + contentH - 36)) - 28;
      const anchorX = clampedRx + clampedRw / 2;
      const preferBelow = clampedRy + clampedRh + 96 <= maxLabelY;
      const anchorY = preferBelow ? clampedRy + clampedRh : clampedRy;
      const rawLabelY = preferBelow ? clampedRy + clampedRh + 54 : Math.max(contentY + 38, clampedRy - 46);
      const labelY = Math.min(maxLabelY, Math.max(contentY + 34, rawLabelY));
      const toRight = anchorX < contentX + contentW * 0.56;
      const labelX = clamp(toRight ? anchorX + 86 : anchorX - 86, contentX + 120, contentX + contentW - 120);
      const fontPx = Math.max(17, Math.round(contentW * 0.017));
      ctx.save();
      ctx.globalAlpha *= hlAlpha;
      ctx.font = `700 ${fontPx}px "Noto Sans SC", "Inter", sans-serif`;
      const tw = ctx.measureText(calloutTitle).width;
      const subPx = Math.max(13, Math.round(fontPx * 0.72));
      ctx.font = `600 ${subPx}px "IBM Plex Mono", "Noto Sans SC", monospace`;
      const sw = calloutSub ? ctx.measureText(calloutSub).width : 0;
      const boxW = Math.max(tw, sw) + 28;
      const boxH = calloutSub ? fontPx + subPx + 24 : fontPx + 20;
      const bx = toRight ? labelX + 4 : labelX - boxW - 4;
      const by = labelY - (calloutSub ? fontPx + 6 : fontPx * 0.68);
      ctx.fillStyle = palette?.surface || 'rgba(15, 23, 42, 0.90)';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 10);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      drawTechnicalCallout(ctx, { x: anchorX, y: anchorY }, { x: labelX, y: labelY }, {
        title: calloutTitle,
        sub: calloutSub,
        accent,
        dark: palette ? palette.dark : true,
        fontPx,
        alpha: hlAlpha,
      });
    }
  }
  if (interaction?.typedSlice) {
    const tReg = interaction.activeRegion || interaction.activeInteraction?.nRect;
    if (tReg) {
      const rx = contentX + tx * contentW + s * (fit.x + tReg.x * fit.w);
      const ry = contentY + ty * contentH + s * (fit.y + tReg.y * fit.h);
      const rw = Math.max(120, s * (tReg.w * fit.w));
      const rh = Math.max(30, s * (tReg.h * fit.h));
      ctx.save();
      ctx.fillStyle = palette?.surface || (dark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.96)');
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(rx, ry, rw, rh, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = palette?.ink || (dark ? '#F8FAFC' : '#0F172A');
      const fpx = Math.max(13, Math.min(20, Math.round(rh * 0.48)));
      ctx.font = `600 ${fpx}px "IBM Plex Mono", "Noto Sans SC", monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${interaction.typedSlice}|`, rx + 12, ry + rh / 2 + 1, rw - 24);
      ctx.restore();
    }
  }
  if (showCursor && interaction?.cursor?.visible) {
    drawWebCursor(ctx, { ...frame, fit }, { fx: cam.fx, fy: cam.fy, scale: s, tx, ty }, interaction.cursor, { accent, dark });
  }
  ctx.restore();

  return { frame, focusAnchor };
}

/**
 * Studio split-screen composition pairing real captured UI with a live animated mechanism diagram,
 * connected by a volumetric optical light beam.
 */
export function drawSplitExplain(ctx, W, H, {
  side = 'left',
  splitRatio = 0.52,
  captureImg = null,
  camera = null,
  browserOpts = {},
  dark = true,
  accent = '#38BDF8',
  palette = null,
  panelTitle = '',
  panelSubtitle = '',
  beamProgress = 1,
  safeBottomFraction = 0.18,
  afterImg = null,
  interaction = null,
  showCursor = true,
  renderMechanism = null,
} = {}) {
  const padX = Math.round(W * 0.036);
  const topY = Math.round(H * 0.075);
  const bottomMargin = Math.round(H * Math.max(0.08, safeBottomFraction + 0.025));
  const availH = Math.max(200, H - topY - bottomMargin);
  const gap = Math.round(W * 0.026);
  const innerW = W - padX * 2 - gap;
  const webW = Math.round(innerW * clamp(splitRatio, 0.36, 0.64));
  const panelW = innerW - webW;

  const webOnLeft = side !== 'right';
  const webBox = {
    x: webOnLeft ? padX : padX + panelW + gap,
    y: topY,
    w: webW,
    h: availH,
  };
  const panelBox = {
    x: webOnLeft ? padX + webW + gap : padX,
    y: topY,
    w: panelW,
    h: availH,
  };

  const webOut = drawWebStage(ctx, captureImg, webBox, camera, {
    dark,
    accent,
    palette,
    safeBottomY: topY + availH,
    afterImg,
    interaction,
    showCursor,
    ...browserOpts,
  });

  drawSurfacePanel(ctx, panelBox.x, panelBox.y, panelBox.w, panelBox.h, 18, {
    dark,
    accentRim: accent,
    ...(palette?.surface ? { fillTop: palette.surface, fillBottom: palette.bg, borderColor: palette.line } : {}),
  });
  const headerH = panelTitle ? 66 : 20;
  if (panelTitle) {
    ctx.save();
    ctx.fillStyle = palette?.ink || (dark ? '#F8FAFC' : '#181C20');
    ctx.font = '700 24px "Noto Sans SC", "Inter", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(panelTitle, panelBox.x + 26, panelBox.y + 20, panelBox.w - 52);
    if (panelSubtitle) {
      ctx.fillStyle = palette?.muted || (dark ? '#94A3B8' : '#64748B');
      ctx.font = '600 15px "IBM Plex Mono", "Noto Sans SC", monospace';
      ctx.fillText(panelSubtitle, panelBox.x + 26, panelBox.y + 50, panelBox.w - 52);
    }
    ctx.restore();
  }

  const mechBox = {
    x: panelBox.x + 20,
    y: panelBox.y + headerH + 8,
    w: panelBox.w - 40,
    h: panelBox.h - headerH - 28,
  };
  let mechAnchor = { x: mechBox.x + (webOnLeft ? 16 : mechBox.w - 16), y: mechBox.y + mechBox.h * 0.45 };
  if (typeof renderMechanism === 'function') {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(panelBox.x + 4, panelBox.y + headerH, panelBox.w - 8, panelBox.h - headerH - 8, 12);
    ctx.clip();
    const res = renderMechanism(ctx, mechBox);
    if (res?.anchor && Number.isFinite(res.anchor.x) && Number.isFinite(res.anchor.y)) {
      mechAnchor = res.anchor;
    }
    ctx.restore();
  }

  const bp = clamp01(beamProgress);
  if (bp > 0.04 && webOut.focusAnchor) {
    const startX = webOut.focusAnchor.cx * W;
    const startY = webOut.focusAnchor.cy * H;
    const midX = (startX + mechAnchor.x) * 0.5;
    drawGlowBeam(ctx, (c) => {
      c.moveTo(startX, startY);
      c.bezierCurveTo(midX, startY, midX, mechAnchor.y, startX + (mechAnchor.x - startX) * bp, startY + (mechAnchor.y - startY) * bp);
    }, { color: accent, width: 3.5, alpha: bp * 0.85 });
  }

  return { webBox, panelBox, mechBox, focusAnchor: webOut.focusAnchor };
}

/**
 * 2.5D layered gallery of real webpage screenshots and element crops with grounded contact shadows.
 */
export function drawWebCardStack(ctx, cards = [], W = 1920, H = 1080, progress = 0, {
  dark = true,
  accent = '#38BDF8',
  palette = null,
  activeIndex = null,
  safeBottomFraction = 0.18,
} = {}) {
  const list = Array.isArray(cards) ? cards.filter((c) => c?.image) : [];
  if (!list.length) return;
  const p = clamp01(progress);
  const centerY = H * (1 - safeBottomFraction) * 0.48;
  const cardW = Math.min(W * 0.44, 780);
  const cardH = Math.min(H * 0.54, 480);
  const focusPos = Number.isInteger(activeIndex)
    ? clamp(activeIndex, 0, list.length - 1)
    : (0.88 * easeInOutCubic(p) + 0.12 * p) * Math.max(0, list.length - 1);

  const ordered = list.map((card, idx) => ({ card, idx, dist: Math.abs(idx - focusPos) }))
    .sort((a, b) => b.dist - a.dist);

  for (const { card, idx, dist } of ordered) {
    const rel = idx - focusPos;
    const rawEnter = easeOutCubic(clamp01((p - idx * 0.08) / 0.42));
    const enterP = 0.40 + 0.60 * rawEnter;
    const scale = Math.max(0.72, 1 - dist * 0.11) * (0.90 + 0.10 * enterP);
    const w = cardW * scale;
    const h = cardH * scale;
    const cx = W * 0.5 + rel * (cardW * 0.42);
    const floatY = Math.sin((p + idx * 0.25) * Math.PI) * 10;
    const cy = centerY + dist * 22 + (1 - rawEnter) * 28 - floatY;
    const x = cx - w / 2;
    const y = cy - h / 2;

    ctx.save();
    ctx.globalAlpha = Math.max(0.45, 1 - dist * 0.24) * enterP;
    ctx.translate(cx, cy);
    ctx.rotate(rel * 0.032);
    ctx.translate(-cx, -cy);

    drawSurfacePanel(ctx, x, y, w, h, 18, {
      dark,
      accentRim: dist < 0.35 ? accent : null,
      shadow: true,
      ...(palette?.surface ? { fillTop: palette.surface, fillBottom: palette.bg, borderColor: palette.line } : {}),
    });

    const headerH = 44;
    const imgPad = 14;
    const dstW = w - imgPad * 2;
    const dstH = h - headerH - imgPad * 1.4;
    const fit = containBox(card.image.naturalWidth || card.image.width || dstW, card.image.naturalHeight || card.image.height || dstH, dstW, dstH);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.beginPath();
    ctx.roundRect(x + imgPad, y + headerH, dstW, dstH, 10);
    ctx.clip();
    ctx.fillStyle = palette?.bg || (dark ? '#090D16' : '#F8FAFC');
    ctx.fillRect(x + imgPad, y + headerH, dstW, dstH);
    ctx.drawImage(card.image, x + imgPad + fit.x, y + headerH + fit.y, fit.w, fit.h);
    ctx.restore();

    if (card.title) {
      ctx.fillStyle = palette?.ink || (dark ? '#F8FAFC' : '#181C20');
      ctx.font = '700 18px "Noto Sans SC", "Inter", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(card.title, x + 18, y + headerH / 2 + 2, w - 120);
    }
    if (card.badge) {
      ctx.fillStyle = accent;
      ctx.font = '700 13px "IBM Plex Mono", "Noto Sans SC", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(card.badge, x + w - 18, y + headerH / 2 + 2, 100);
    }
    ctx.restore();
  }
}

/**
 * Draws a deterministically sought real browser video clip inside the studio browser chrome.
 */
export function drawWebClipFrame(ctx, videoEl, box, {
  url = '',
  title = '',
  dark = true,
  accent = '#38BDF8',
  activeRegion = null,
  label = '',
  sublabel = '',
  highlightAlpha = 1,
  spotlightOpacity = 0.36,
  safeBottomY = null,
} = {}) {
  const frame = drawBrowserFrame(ctx, box.x, box.y, box.w, box.h, { url, title, dark, accent });
  const { contentX, contentY, contentW, contentH } = frame;
  const vw = videoEl?.videoWidth || contentW;
  const vh = videoEl?.videoHeight || contentH;
  const fit = containBox(vw, vh, contentW, contentH);

  ctx.save();
  ctx.beginPath();
  ctx.rect(contentX, contentY, contentW, contentH);
  ctx.clip();
  if (videoEl && videoEl.readyState >= 2) {
    ctx.drawImage(videoEl, contentX + fit.x, contentY + fit.y, fit.w, fit.h);
  }
  if (activeRegion && highlightAlpha > 0.02) {
    const rx = contentX + fit.x + activeRegion.x * fit.w - 6;
    const ry = contentY + fit.y + activeRegion.y * fit.h - 6;
    const rw = activeRegion.w * fit.w + 12;
    const rh = activeRegion.h * fit.h + 12;
    if (spotlightOpacity > 0.01) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(contentX, contentY, contentW, contentH);
      ctx.roundRect(rx, ry, rw, rh, 10);
      ctx.fillStyle = `rgba(6, 10, 18, ${(spotlightOpacity * highlightAlpha).toFixed(3)})`;
      ctx.fill('evenodd');
      ctx.restore();
    }
    drawCornerBrackets(ctx, rx, ry, rw, rh, accent, highlightAlpha);
    if (label) {
      const labelY = Math.min((safeBottomY ?? (contentY + contentH - 28)) - 22, ry + rh + 48);
      drawTechnicalCallout(ctx, { x: rx + rw / 2, y: ry + rh }, { x: rx + rw / 2 + 80, y: labelY }, {
        title: label,
        sub: sublabel,
        accent,
        dark: true,
        alpha: highlightAlpha,
      });
    }
  }
  ctx.restore();
  return frame;
}
