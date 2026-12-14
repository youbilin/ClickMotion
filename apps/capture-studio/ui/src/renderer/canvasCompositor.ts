import type { CursorSample, CvcapReaderHandle, EditRecipe } from '../types';

export interface CompositeFrameState {
  timeMs: number;
  width: number;
  height: number;
  activeZoomId: string | null;
}

const offscreenCache = new WeakMap<CvcapReaderHandle, HTMLCanvasElement>();

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export function getAspectDimensions(aspect: EditRecipe['aspectRatio']): { w: number; h: number } {
  if (aspect === '9:16') return { w: 720, h: 1280 };
  if (aspect === '1:1') return { w: 960, h: 960 };
  return { w: 1280, h: 720 };
}

export function sampleCameraZoom(recipe: EditRecipe, timeMs: number): { fx: number; fy: number; scale: number; activeId: string | null } {
  for (const z of recipe.zooms) {
    if (timeMs >= z.startMs && timeMs <= z.endMs) {
      const ramp = 260;
      const inW = smoothstep((timeMs - z.startMs) / ramp);
      const outW = smoothstep((z.endMs - timeMs) / ramp);
      const w = Math.min(inW, outW);
      return {
        fx: z.fx,
        fy: z.fy,
        scale: 1 + (z.scale - 1) * w,
        activeId: z.id,
      };
    }
  }
  return { fx: 0.5, fy: 0.5, scale: 1, activeId: null };
}

function isTimeCut(recipe: EditRecipe, timeMs: number): boolean {
  return recipe.cuts.some((c) => timeMs >= c.startMs && timeMs < c.endMs);
}

export function nextOutputStepMs(recipe: EditRecipe, currentMs: number, deltaWallMs: number): number {
  let next = currentMs;
  const speed = recipe.speedRamps.find((sr) => next >= sr.startMs && next < sr.endMs);
  const rate = speed ? speed.rate : 1;
  next += deltaWallMs * rate;
  for (const cut of recipe.cuts) {
    if (next >= cut.startMs && next < cut.endMs) {
      next = cut.endMs;
    }
  }
  return next;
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
    const rx = Math.round(red.x * w);
    const ry = Math.round(red.y * h);
    const rw = Math.max(4, Math.round(red.w * w));
    const rh = Math.max(4, Math.round(red.h * h));

    if (red.mode === 'solid') {
      ctx.fillStyle = '#0f1116';
      ctx.fillRect(rx, ry, rw, rh);
    } else {
      const block = red.mode === 'mosaic' ? 14 : 10;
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

function drawCaptionOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, recipe: EditRecipe, timeMs: number) {
  const cues = recipe.captions?.cues || [];
  if (!cues.length) return;
  const active = cues.filter((c) => timeMs >= c.startMs - 1200 && timeMs <= c.endMs + 1200);
  if (!active.length) return;
  const lineText = active.map((c) => c.word).join(' ');
  const style = recipe.captions?.style || 'cinema-subtitle';

  ctx.save();
  ctx.font = `600 ${Math.round(h * 0.042)}px "Segoe UI Variable", "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const y = h * 0.89;

  if (style === 'apple-glass') {
    const metrics = ctx.measureText(lineText);
    const boxW = Math.min(w * 0.88, metrics.width + 36);
    const boxH = h * 0.075;
    drawRoundedRectPath(ctx, (w - boxW) / 2, y - boxH / 2, boxW, boxH, 12);
    ctx.fillStyle = 'rgba(19, 21, 26, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(lineText, w / 2, y);
  } else if (style === 'minimal-outline') {
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.strokeText(lineText, w / 2, y);
    ctx.fillStyle = '#fde047';
    ctx.fillText(lineText, w / 2, y);
  } else {
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(8, 12, 20, 0.9)';
    ctx.strokeText(lineText, w / 2, y);
    ctx.fillStyle = '#faf7f0';
    ctx.fillText(lineText, w / 2, y);
  }
  ctx.restore();
}

export async function renderCvcapFrameToCanvas(
  canvas: HTMLCanvasElement,
  reader: CvcapReaderHandle,
  recipe: EditRecipe,
  timeMs: number,
  options: { selectedRedactionId?: string | null; drawFrameRectOut?: { x: number; y: number; w: number; h: number } } = {},
): Promise<CompositeFrameState> {
  const { w, h } = getAspectDimensions(recipe.aspectRatio);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return { timeMs, width: w, height: h, activeZoomId: null };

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

  // 2. Decode lossless frame from .cvcap into reusable offscreen surface
  const frame = await reader.getFrameAt(timeMs);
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

  // 3. Layout screen inside background with padding, shadow & rounded corners
  const pad = recipe.frame.padding * (w / 1280);
  const availW = Math.max(64, w - pad * 2);
  const availH = Math.max(64, h - pad * 2);
  const fit = Math.min(availW / frame.width, availH / frame.height);
  const drawW = frame.width * fit;
  const drawH = frame.height * fit;
  const ox = (w - drawW) / 2;
  const oy = (h - drawH) / 2;
  if (options.drawFrameRectOut) {
    options.drawFrameRectOut.x = ox;
    options.drawFrameRectOut.y = oy;
    options.drawFrameRectOut.w = drawW;
    options.drawFrameRectOut.h = drawH;
  }

  const zoom = sampleCameraZoom(recipe, timeMs);
  const viewW = frame.width / zoom.scale;
  const viewH = frame.height / zoom.scale;
  const vx0 = Math.max(0, Math.min(frame.width - viewW, zoom.fx * frame.width - viewW * 0.5));
  const vy0 = Math.max(0, Math.min(frame.height - viewH, zoom.fy * frame.height - viewH * 0.5));

  ctx.save();
  if (recipe.frame.shadow > 0) {
    ctx.shadowColor = `rgba(0, 0, 0, ${(recipe.frame.shadow * 0.7).toFixed(2)})`;
    ctx.shadowBlur = 36 * recipe.frame.shadow;
    ctx.shadowOffsetY = 14 * recipe.frame.shadow;
  }
  drawRoundedRectPath(ctx, ox, oy, drawW, drawH, recipe.frame.radius * (w / 1280));
  ctx.fillStyle = '#000000';
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundedRectPath(ctx, ox, oy, drawW, drawH, recipe.frame.radius * (w / 1280));
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(off, vx0, vy0, viewW, viewH, ox, oy, drawW, drawH);

  // 4. Independent vector cursor with spring smoothing lookahead + idle auto-hide
  const cursor = reader.getCursorAt(timeMs);
  const prevCursor = reader.getCursorAt(Math.max(0, timeMs - Math.round(recipe.cursor.hideWhenIdleMs || 2200)));
  const movedRecently =
    Math.hypot(cursor.nx - prevCursor.nx, cursor.ny - prevCursor.ny) > 0.004 || cursor.down;
  const shouldShowCursor =
    cursor.visible && (recipe.cursor.hideWhenIdleMs <= 0 || timeMs < 800 || movedRecently);

  if (shouldShowCursor) {
    const smoothLag = Math.round(recipe.cursor.smoothing * 48);
    const lagged = smoothLag > 0 ? reader.getCursorAt(Math.max(0, timeMs - smoothLag)) : cursor;
    const sx = (cursor.nx * 0.65 + lagged.nx * 0.35) * frame.width;
    const sy = (cursor.ny * 0.65 + lagged.ny * 0.35) * frame.height;
    const cx = ox + ((sx - vx0) / viewW) * drawW;
    const cy = oy + ((sy - vy0) / viewH) * drawH;

    let recentClickAgeMs: number | null = null;
    if (recipe.cursor.clickRipple) {
      const evs = await reader.getEvents({ startMs: Math.max(0, timeMs - 360), endMs: timeMs });
      const lastClick = [...evs].reverse().find((e) => e.kind === 'click' || e.kind === 'dblclick');
      if (lastClick) recentClickAgeMs = timeMs - lastClick.t;
    }

    drawVectorCursor(ctx, cx, cy, cursor, recipe.cursor.scale * (w / 1280), recipe.cursor.clickRipple, recentClickAgeMs);
  }
  ctx.restore();

  // 5. Captions overlay
  drawCaptionOverlay(ctx, w, h, recipe, timeMs);

  return { timeMs, width: w, height: h, activeZoomId: zoom.activeId };
}
