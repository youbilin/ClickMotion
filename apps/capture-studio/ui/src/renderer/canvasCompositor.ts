import { blurRegion } from './blur.js';
import { createMotionSampler } from './motion.js';
import type { WebGpuPreview } from './webGpuPreview';
import type { CameraPreview } from './cameraPreview';
import type { CvcapEvent, CursorSample, CvcapReaderHandle, EditRecipe } from '../types';

export interface CompositeFrameState {
  timeMs: number;
  width: number;
  height: number;
  activeZoomId: string | null;
}

const offscreenCache = new WeakMap<CvcapReaderHandle, HTMLCanvasElement>();

const motionCache = new WeakMap<CvcapReaderHandle, { recipe: EditRecipe; sample: ReturnType<typeof createMotionSampler> }>();
const softwarePreview = new WeakSet<CvcapReaderHandle>();

export function getAspectDimensions(aspect: EditRecipe['aspectRatio']): { w: number; h: number } {
  if (aspect === '9:16') return { w: 720, h: 1280 };
  if (aspect === '1:1') return { w: 960, h: 960 };
  return { w: 1280, h: 720 };
}

function isTimeCut(recipe: EditRecipe, timeMs: number): boolean {
  return recipe.cuts.some((c) => timeMs >= c.startMs && timeMs < c.endMs);
}

function drawRoundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function applyRedactionsToCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  recipe: EditRecipe,
  timeMs: number,
  selectedRedactionId: string | null,
) {
  for (const red of recipe.redactions) {
    if (timeMs < red.startMs || timeMs > red.endMs) continue;
    const rx = Math.max(0, Math.floor(red.x * w));
    const ry = Math.max(0, Math.floor(red.y * h));
    const rw = Math.min(w, Math.ceil((red.x + red.w) * w)) - rx;
    const rh = Math.min(h, Math.ceil((red.y + red.h) * h)) - ry;
    if (rw <= 0 || rh <= 0) continue;
    if (red.mode === 'solid') {
      ctx.fillStyle = '#0f1116';
      ctx.fillRect(rx, ry, rw, rh);
    } else if (red.mode !== 'mosaic') {
      const img = ctx.getImageData(rx, ry, rw, rh);
      blurRegion(img.data, rw, rh);
      ctx.putImageData(img, rx, ry);
    } else {
      const block = 14;
      const img = ctx.getImageData(rx, ry, rw, rh);
      const d = img.data;
      for (let by = 0; by < rh; by += block) {
        const bh = Math.min(block, rh - by);
        for (let bx = 0; bx < rw; bx += block) {
          const bw = Math.min(block, rw - bx);
          let sr = 0;
          let sg = 0;
          let sb = 0;
          let count = 0;
          for (let y = 0; y < bh; y += 1) {
            for (let x = 0; x < bw; x += 1) {
              const i = ((by + y) * rw + (bx + x)) * 4;
              sr += d[i];
              sg += d[i + 1];
              sb += d[i + 2];
              count += 1;
            }
          }
          const ar = Math.round(sr / count);
          const ag = Math.round(sg / count);
          const ab = Math.round(sb / count);
          for (let y = 0; y < bh; y += 1) {
            for (let x = 0; x < bw; x += 1) {
              const i = ((by + y) * rw + (bx + x)) * 4;
              d[i] = ar;
              d[i + 1] = ag;
              d[i + 2] = ab;
            }
          }
        }
      }
      ctx.putImageData(img, rx, ry);
    }

    if (selectedRedactionId === red.id) {
      ctx.save();
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 3;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }
  }
}

function drawVectorCursor(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  cursor: CursorSample,
  scale: number,
  tilt: number,
  clickRipple: boolean,
  recentClickAgeMs: number | null,
) {
  ctx.save();
  if (clickRipple && recentClickAgeMs !== null && recentClickAgeMs >= 0 && recentClickAgeMs < 360) {
    const p = recentClickAgeMs / 360;
    ctx.beginPath();
    ctx.arc(cx, cy, (10 + p * 26) * scale, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(59, 130, 246, ${(1 - p) * 0.8})`;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  ctx.translate(cx, cy);
  ctx.rotate(tilt);
  ctx.scale(scale, scale);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;

  if (cursor.shape === 'ibeam') {
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(-4, -9);
    ctx.lineTo(4, -9);
    ctx.moveTo(0, -9);
    ctx.lineTo(0, 9);
    ctx.moveTo(-4, 9);
    ctx.lineTo(4, 9);
    ctx.stroke();
  } else if (cursor.shape === 'hand') {
    ctx.fillStyle = cursor.down ? '#93c5fd' : '#ffffff';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillStyle = cursor.down ? '#93c5fd' : '#ffffff';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 19);
    ctx.lineTo(4.6, 14.8);
    ctx.lineTo(8.5, 22);
    ctx.lineTo(11.4, 20.6);
    ctx.lineTo(7.4, 13.4);
    ctx.lineTo(13.6, 13.4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawOverlays(ctx: CanvasRenderingContext2D, w: number, h: number, recipe: EditRecipe, timeMs: number, events: CvcapEvent[]) {
  const active = recipe.captions.cues.filter((c) => c.word.trim() && timeMs >= c.startMs - 1200 && timeMs <= c.endMs + 1200
    && !recipe.cuts.some((cut) => cut.startMs <= c.startMs && c.endMs <= cut.endMs));
  const line = (words: Array<{ text: string; color: string }>, y: number, size: number, glass: boolean, align = 0, serif = false) => {
    ctx.save();
    const font = (px: number) => `600 ${px}px ${serif ? 'Georgia, serif' : '"Segoe UI Variable", sans-serif'}`;
    ctx.font = font(size);
    const measure = () => words.reduce((total, word) => total + ctx.measureText(word.text).width, 0);
    size *= Math.min(1, w * 0.86 / Math.max(1, measure()));
    ctx.font = font(size);
    const width = measure();
    let x = align === 0 ? (w - width) / 2 : align < 0 ? 0.06 * w : 0.94 * w - width;
    const half = size * (glass ? 0.89 : 0.73);
    const padding = size * (glass ? 0.5 : 0.25);
    drawRoundedRectPath(ctx, x - padding, y - half, width + padding * 2, half * 2, half * 0.45);
    ctx.fillStyle = glass ? 'rgba(14,18,25,0.78)' : 'rgba(14,18,25,0.6)';
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const word of words) {
      ctx.fillStyle = word.color;
      ctx.fillText(word.text, x, y);
      x += ctx.measureText(word.text).width;
    }
    ctx.restore();
  };
  if (active.length) {
    line(active.map((c, i) => ({
      text: (i ? ' ' : '') + c.word.trim(),
      color: timeMs >= c.startMs && timeMs < c.endMs ? '#fde047' : c.emphasis ? '#7dd3fc' : '#faf8f5',
    })), h * 0.89, h * 0.042, recipe.captions.style === 'apple-glass', 0, recipe.captions.style === 'editorial-serif');
  }
  const hud = recipe.keystrokeHud;
  if (hud?.enabled) {
    const hold = Math.max(100, Math.min(10000, hud.durationMs ?? 1400));
    const key = [...events].reverse().find((e) => e.kind === 'key' && timeMs - e.t < hold);
    if (key?.keys?.length && key.target?.isPassword === false && !key.target.is_password) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, (hold - (timeMs - key.t)) / 200);
      const align = hud.position === 'bottom-left' ? -1 : hud.position === 'bottom-right' ? 1 : 0;
      line([{ text: key.keys.join(' + '), color: '#fff' }], h * (active.length ? 0.775 : 0.89), h * 0.032, true, align);
      ctx.restore();
    }
  }
}

function drawCamera(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, pip: NonNullable<EditRecipe['cameraPip']>, w: number, h: number) {
  // Mirrors gpu/pip.rs. The overlay stays pinned to the output during zooms.
  const side = Math.min(w * Math.max(0.06, Math.min(0.45, pip.sizeRatio ?? 0.18)), h * 0.55);
  const margin = Math.min(w, h) * 0.04;
  const corner = pip.corner ?? 'bottom-right';
  const x = corner.endsWith('left') ? margin : w - margin - side;
  const y = corner.startsWith('top') ? margin : h - margin - side;
  const radius = pip.radius == null ? side / 2 : pip.radius * w / 1280;
  const crop = Math.min(video.videoWidth, video.videoHeight);
  ctx.save();
  drawRoundedRectPath(ctx, x, y, side, side, radius);
  ctx.strokeStyle = 'rgba(255,255,255,0.72)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.clip();
  ctx.drawImage(video, (video.videoWidth - crop) / 2, (video.videoHeight - crop) / 2, crop, crop, x, y, side, side);
  ctx.restore();
}

export async function renderCvcapFrameToCanvas(
  canvas: HTMLCanvasElement,
  reader: CvcapReaderHandle,
  recipe: EditRecipe,
  timeMs: number,
  options: {
    webGpu?: WebGpuPreview | null;
    camera?: CameraPreview | null;
    packageDir?: string;
    selectedRedactionId?: string | null;
    drawFrameRectOut?: { x: number; y: number; w: number; h: number; fx: number; fy: number; scale: number };
  } = {},
): Promise<CompositeFrameState> {
  const { w, h } = getAspectDimensions(recipe.aspectRatio);
  timeMs = Math.max(0, Math.round(timeMs));
  let motion = motionCache.get(reader);
  if (motion?.recipe !== recipe) {
    motion = { recipe, sample: createMotionSampler(recipe, (t: number) => reader.getCursorAt(t)) };
    motionCache.set(reader, motion);
  }
  const priorMs = Math.max(0, timeMs - 17);
  const useNative = Boolean(options.packageDir && window.__TAURI__?.core && !softwarePreview.has(reader));
  const prior = useNative && !recipe.cuts.some((c) => c.startMs <= timeMs && c.endMs > priorMs)
    ? motion.sample(priorMs) : null;
  const zoom = motion.sample(timeMs);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return { timeMs, width: w, height: h, activeZoomId: null };

  // Layout screen inside background with padding, shadow & rounded corners
  const pad = recipe.frame.padding * (w / 1280);
  const availW = Math.max(64, w - pad * 2);
  const availH = Math.max(64, h - pad * 2);
  const fit = Math.min(availW / reader.manifest.video.width, availH / reader.manifest.video.height);
  const drawW = reader.manifest.video.width * fit;
  const drawH = reader.manifest.video.height * fit;
  const ox = (w - drawW) / 2;
  const oy = (h - drawH) / 2;
  if (options.drawFrameRectOut) {
    options.drawFrameRectOut.fx = zoom.fx;
    options.drawFrameRectOut.fy = zoom.fy;
    options.drawFrameRectOut.scale = zoom.scale;
    options.drawFrameRectOut.x = ox;
    options.drawFrameRectOut.y = oy;
    options.drawFrameRectOut.w = drawW;
    options.drawFrameRectOut.h = drawH;
  }

  if (useNative) {
    try {
      const bytes = await window.__TAURI__!.core.invoke('capture_preview_frame', {
        packageDir: options.packageDir, edit: recipe, ms: timeMs, pose: zoom, previous: prior || zoom,
      });
      if (options.webGpu?.closed) return { timeMs, width: w, height: h, activeZoomId: null };
      if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== w * h * 4) throw new Error('Invalid preview dimensions');
      ctx.putImageData(new ImageData(new Uint8ClampedArray(bytes), w, h), 0, 0);
      const selected = recipe.redactions.find((r) => r.id === options.selectedRedactionId && timeMs >= r.startMs && timeMs <= r.endMs);
      if (selected) {
        ctx.save();
        drawRoundedRectPath(ctx, ox, oy, drawW, drawH, recipe.frame.radius * (w / 1280));
        ctx.clip();
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = 2;
        ctx.strokeRect(ox + ((selected.x - zoom.fx) * zoom.scale + 0.5) * drawW,
          oy + ((selected.y - zoom.fy) * zoom.scale + 0.5) * drawH,
          selected.w * drawW * zoom.scale, selected.h * drawH * zoom.scale);
        ctx.restore();
      }
      return { timeMs, width: w, height: h, activeZoomId: zoom.activeId };
    } catch (e) {
      softwarePreview.add(reader);
      console.warn('Using browser preview', e);
    }
  }
  const camera = options.camera?.at(recipe.cameraPip, timeMs);
  const lookback = Math.max(recipe.cursor.clickRipple ? 360 : 0,
    recipe.keystrokeHud?.enabled ? Math.min(10000, recipe.keystrokeHud.durationMs ?? 1400) : 0);
  const events = lookback ? await reader.getEvents({ startMs: Math.max(0, timeMs - lookback), endMs: timeMs }) : [];
  const { width, height } = reader.manifest.video;
  const viewW = width / zoom.scale;
  const viewH = height / zoom.scale;
  const vx0 = Math.max(0, Math.min(width - viewW, zoom.fx * width - viewW * 0.5));
  const vy0 = Math.max(0, Math.min(height - viewH, zoom.fy * height - viewH * 0.5));
  const { cursor } = zoom;
  const cx = ox + ((cursor.nx * width - vx0) / viewW) * drawW;
  const cy = oy + ((cursor.ny * height - vy0) / viewH) * drawH;
  const click = [...events].reverse().find((e) => e.kind === 'click' || e.kind === 'dblclick');
  const clickAge = click ? timeMs - click.t : null;
  const cursorScale = recipe.cursor.scale * zoom.press * (w / 1280);
  const radius = recipe.frame.radius * (w / 1280);
  // Active redactions must be applied to the full-resolution source before sampling.
  const redacted = recipe.redactions.some((r) => timeMs >= r.startMs && timeMs <= r.endMs);
  // A WebGPU canvas must be consumed before yielding to another media task.
  const face = await camera;
  const surface = !redacted && await options.webGpu?.render(timeMs, {
    width: w, height: h, rect: [ox, oy, drawW, drawH],
    crop: [vx0 / width, vy0 / height, viewW / width, viewH / height],
    radius, shadow: recipe.frame.shadow,
    ripple: [cx, cy, cursorScale, cursor.visible && recipe.cursor.clickRipple && clickAge !== null ? clickAge / 360 : -1],
  });
  const frame = surface || options.webGpu?.closed ? null : await reader.getFrameAt(timeMs);
  if (options.webGpu?.closed) return { timeMs, width: w, height: h, activeZoomId: null };
  // 1. Background fill
  if (recipe.frame.background.type === 'solid') {
    ctx.fillStyle = recipe.frame.background.color || '#13151a';
  } else {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, recipe.frame.background.from || '#161b26');
    grad.addColorStop(1, recipe.frame.background.to || '#0b0d12');
    ctx.fillStyle = grad;
  }
  ctx.fillRect(0, 0, w, h);

  if (isTimeCut(recipe, timeMs)) {
    ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
    ctx.fillRect(0, 0, w, h);
  }

  if (surface) {
    ctx.drawImage(surface, 0, 0);
  } else if (frame) {
    // 2. Decode lossless frame from .cvcap into reusable offscreen surface
    let off = offscreenCache.get(reader);
    if (!off || off.width !== frame.width || off.height !== frame.height) {
      off = document.createElement('canvas');
      off.width = frame.width;
      off.height = frame.height;
      offscreenCache.set(reader, off);
    }
    const offCtx = off.getContext('2d')!;
    const imgData = offCtx.createImageData(frame.width, frame.height);
    imgData.data.set(frame.data);
    offCtx.putImageData(imgData, 0, 0);

    applyRedactionsToCanvas(offCtx, frame.width, frame.height, recipe, timeMs, options.selectedRedactionId || null);

    ctx.save();
    if (recipe.frame.shadow > 0) {
      ctx.shadowColor = `rgba(0, 0, 0, ${(recipe.frame.shadow * 0.7).toFixed(2)})`;
      ctx.shadowBlur = 36 * recipe.frame.shadow;
      ctx.shadowOffsetY = 14 * recipe.frame.shadow;
    }
    drawRoundedRectPath(ctx, ox, oy, drawW, drawH, radius);
    ctx.fillStyle = '#000000';
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRectPath(ctx, ox, oy, drawW, drawH, radius);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(off, vx0, vy0, viewW, viewH, ox, oy, drawW, drawH);
    ctx.restore();
  }

  ctx.save();
  drawRoundedRectPath(ctx, ox, oy, drawW, drawH, radius);
  ctx.clip();
  if (cursor.visible) {
    drawVectorCursor(ctx, cx, cy, cursor, cursorScale, zoom.tilt, !surface && recipe.cursor.clickRipple, clickAge);
  }
  ctx.restore();

  if (face && recipe.cameraPip) drawCamera(ctx, face, recipe.cameraPip, w, h);
  // 5. Captions overlay
  drawOverlays(ctx, w, h, recipe, timeMs, events);

  return { timeMs, width: w, height: h, activeZoomId: zoom.activeId };
}
