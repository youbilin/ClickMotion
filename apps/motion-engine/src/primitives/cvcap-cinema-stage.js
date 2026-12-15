import { openCvcapFromBaseUrl } from '../../../../packages/cvcap/browser.js';
import { easeInOutCubic, lerp, resolvePalette } from './palette.js';

// The source surface contains only captured pixels. Cursor, ripple and zoom
// are recomposited even when the CVF stream has no new tiles for this time.
export function createSourceSurface(reader, canvas) {
  const { width, height } = reader.manifest.video;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  let presented = null;
  let lastTime = null;
  return async (time) => {
    if (lastTime === time) return;
    const update = await reader.getFrameUpdateAt(time, presented);
    try {
      // If a write fails, the next seek must reconstruct the complete surface.
      presented = lastTime = null;
      const { data, regions } = update;
      for (const { x, y, w, h, offset } of regions) {
        const length = w * h * 4;
        // ImageData accepts transferable ArrayBuffers. Copy only the requested
        // region for isolated hosts that lend a SharedArrayBuffer instead.
        const rgba = data.buffer instanceof ArrayBuffer
          ? new Uint8ClampedArray(data.buffer, data.byteOffset + offset, length)
          : new Uint8ClampedArray(data.subarray(offset, offset + length));
        context.putImageData(new ImageData(rgba, w, h), x, y);
      }
      presented = update.frameIndex;
      lastTime = time;
    } finally {
      update.release();
    }
  };
}

/**
 * Primitive 1: CVCap Cinema Stage
 * - Mounts lossless `.cvcap` packages via `@clickvideo/cvcap/browser` (or static hi-res image)
 * - Renders cursor-free UI pixels crisp at 2.2x+ macro zoom (RGB 4:4:4)
 * - Uses UIA `bbox` from `events.jsonl` for button spotlight dimming
 * - Supports 2.5D depth tilt-back with live SVG vector architecture lines growing from the clicked button
 */
export async function mount(container, spec, ctx = {}) {
  const palette = resolvePalette(spec.palette || ctx.palette);
  const props = spec.props || {};
  const width = ctx.width || 1920;
  const height = ctx.height || 1080;

  const root = document.createElement('div');
  root.className = 'cm-primitive cm-cvcap-stage';
  root.style.cssText = `
    position: relative; width: 100%; height: 100%; overflow: hidden;
    background: ${palette.bg}; perspective: 1600px;
    padding-bottom: 18%;
  `;

  const stageWrap = document.createElement('div');
  stageWrap.style.cssText = `
    position: absolute; inset: 4% 5% 18% 5%;
    display: flex; align-items: center; justify-content: center;
    transform-style: preserve-3d;
  `;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.round(height * 0.82);
  canvas.style.cssText = `
    width: 100%; height: 100%; object-fit: contain;
    border-radius: 12px; box-shadow: 0 28px 80px rgba(0, 0, 0, 0.6);
  `;

  const bridgeSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  bridgeSvg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  bridgeSvg.style.cssText = `
    position: absolute; inset: 0; width: 100%; height: 100%;
    pointer-events: none; z-index: 4;
  `;

  stageWrap.appendChild(canvas);
  root.appendChild(stageWrap);
  root.appendChild(bridgeSvg);
  container.appendChild(root);

  let reader = null;
  let staticImg = null;
  let events = [];

  if (props.cvcapUrl) {
    reader = await openCvcapFromBaseUrl(props.cvcapUrl, {
      cacheFrames: 4,
      async readNativeFrame(ms) {
        const response = await fetch(`${props.cvcapUrl}/frame.rgba?ms=${ms}`);
        if (!response.ok) throw new Error(`Failed to read FFV1 frame at ${ms} ms`);
        return response.arrayBuffer();
      },
    });
    events = await reader.getEvents();
  } else if (props.imageUrl) {
    staticImg = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error(`Failed to load web capture image: ${props.imageUrl}`));
      im.src = props.imageUrl;
    });
  }

  const offscreen = document.createElement('canvas');
  const updateSource = reader && createSourceSurface(reader, offscreen);
  if (staticImg) {
    offscreen.width = staticImg.naturalWidth || staticImg.width;
    offscreen.height = staticImg.naturalHeight || staticImg.height;
    offscreen.getContext('2d').drawImage(staticImg, 0, 0);
  }
  const ctx2d = canvas.getContext('2d');

  // Determine focus bbox from events.jsonl UIA bbox or explicit props.focusBbox
  const defaultFocusEvent = events.find((e) => e.target?.bbox) || null;
  const focusBbox = props.focusBbox || defaultFocusEvent?.target?.bbox || { x: 0.42, y: 0.42, w: 0.16, h: 0.08 };
  const zoomScaleTarget = Math.max(1, Number(props.zoomScale) || 2.2);
  const zoomWindow = props.zoomWindow || { startMs: 600, endMs: Math.max(2200, (spec.durationMs || 5000) * 0.65) };
  const tiltWindow = props.tiltBridge || null;

  return {
    async render(localTimeMs) {
      const srcW = reader || staticImg ? offscreen.width : 1920;
      const srcH = reader || staticImg ? offscreen.height : 1080;
      const srcTime = reader && Math.min(Math.max(0, Math.round(localTimeMs * (props.playbackRate || 1))), reader.durationMs);
      if (reader) await updateSource(srcTime);

      // Compute macro zoom progress
      let zoomW = 0;
      if (localTimeMs >= zoomWindow.startMs && localTimeMs <= zoomWindow.endMs) {
        const ramp = 480;
        const inW = easeInOutCubic((localTimeMs - zoomWindow.startMs) / ramp);
        const outW = easeInOutCubic((zoomWindow.endMs - localTimeMs) / ramp);
        zoomW = Math.min(inW, outW);
      }
      const zoom = lerp(1, zoomScaleTarget, zoomW);
      const fx = focusBbox.x + focusBbox.w * 0.5;
      const fy = focusBbox.y + focusBbox.h * 0.5;
      const viewW = srcW / zoom;
      const viewH = srcH / zoom;
      const vx0 = Math.max(0, Math.min(srcW - viewW, fx * srcW - viewW * 0.5));
      const vy0 = Math.max(0, Math.min(srcH - viewH, fy * srcH - viewH * 0.5));

      ctx2d.clearRect(0, 0, canvas.width, canvas.height);
      // Keep UI text razor-sharp (nearest-neighbor crisp edges when zooming past 1.6x)
      ctx2d.imageSmoothingEnabled = zoom < 1.5;
      ctx2d.imageSmoothingQuality = 'high';
      ctx2d.drawImage(offscreen, vx0, vy0, viewW, viewH, 0, 0, canvas.width, canvas.height);

      // Button-level UIA spotlight dimming when zooming in
      if (zoomW > 0.05) {
        const bx = ((focusBbox.x * srcW - vx0) / viewW) * canvas.width;
        const by = ((focusBbox.y * srcH - vy0) / viewH) * canvas.height;
        const bw = ((focusBbox.w * srcW) / viewW) * canvas.width;
        const bh = ((focusBbox.h * srcH) / viewH) * canvas.height;

        ctx2d.save();
        ctx2d.fillStyle = `rgba(5, 7, 11, ${(0.56 * zoomW).toFixed(3)})`;
        ctx2d.beginPath();
        ctx2d.rect(0, 0, canvas.width, canvas.height);
        ctx2d.rect(bx - 6, by - 6, bw + 12, bh + 12);
        ctx2d.fill('evenodd');

        ctx2d.strokeStyle = palette.accent;
        ctx2d.lineWidth = 2.5;
        ctx2d.strokeRect(bx - 6, by - 6, bw + 12, bh + 12);
        ctx2d.restore();
      }

      // Draw spring-damped vector cursor from cursor.jsonl
      if (reader) {
        const cur = reader.getCursorAt(srcTime);
        const lagged = reader.getCursorAt(Math.max(0, srcTime - 36));
        if (cur.visible) {
          const sx = (cur.nx * 0.65 + lagged.nx * 0.35) * srcW;
          const sy = (cur.ny * 0.65 + lagged.ny * 0.35) * srcH;
          const cx = ((sx - vx0) / viewW) * canvas.width;
          const cy = ((sy - vy0) / viewH) * canvas.height;

          ctx2d.save();
          // Click ripple
          for (const ev of events) {
            if ((ev.kind === 'click' || ev.kind === 'dblclick') && srcTime >= ev.t && srcTime <= ev.t + 420) {
              const p = (srcTime - ev.t) / 420;
              const rx = ((ev.nx * srcW - vx0) / viewW) * canvas.width;
              const ry = ((ev.ny * srcH - vy0) / viewH) * canvas.height;
              ctx2d.beginPath();
              ctx2d.arc(rx, ry, 10 + p * 34, 0, Math.PI * 2);
              ctx2d.strokeStyle = palette.accent;
              ctx2d.globalAlpha = 1 - p;
              ctx2d.lineWidth = 2.5;
              ctx2d.stroke();
              ctx2d.globalAlpha = 1;
            }
          }

          ctx2d.translate(cx, cy);
          ctx2d.fillStyle = cur.down ? palette.accent : '#ffffff';
          ctx2d.strokeStyle = '#0b0d12';
          ctx2d.lineWidth = 2;
          ctx2d.beginPath();
          ctx2d.moveTo(0, 0);
          ctx2d.lineTo(0, 22);
          ctx2d.lineTo(5.5, 16.5);
          ctx2d.lineTo(10, 25);
          ctx2d.lineTo(13, 23.5);
          ctx2d.lineTo(8.5, 15);
          ctx2d.lineTo(16, 15);
          ctx2d.closePath();
          ctx2d.fill();
          ctx2d.stroke();
          ctx2d.restore();
        }
      }

      // Optional 2.5D depth tilt-back cross-media bridge: architecture vectors sprout from the UIA button
      bridgeSvg.innerHTML = '';
      if (tiltWindow && localTimeMs >= tiltWindow.startMs) {
        const p = easeInOutCubic((localTimeMs - tiltWindow.startMs) / 700);
        const rx = lerp(0, 18, p);
        const ry = lerp(0, -14, p);
        const sc = lerp(1, 0.78, p);
        const tx = lerp(0, -width * 0.11, p);
        stageWrap.style.transform = `translate3d(${tx}px, 0, 0) scale(${sc}) rotateX(${rx}deg) rotateY(${ry}deg)`;

        if (p > 0.2 && Array.isArray(tiltWindow.nodes)) {
          const originX = width * 0.44;
          const originY = height * 0.44;
          const growP = easeInOutCubic((p - 0.2) / 0.8);
          tiltWindow.nodes.forEach((node, idx) => {
            const nx = width * (0.68 + (idx % 2) * 0.14);
            const ny = height * (0.22 + idx * 0.16);
            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            const mx = lerp(originX, nx, 0.5);
            path.setAttribute('d', `M ${originX} ${originY} C ${mx} ${originY}, ${mx} ${ny}, ${nx} ${ny}`);
            path.setAttribute('fill', 'none');
            path.setAttribute('stroke', palette.accent);
            path.setAttribute('stroke-width', '2.5');
            path.setAttribute('stroke-dasharray', '800');
            path.setAttribute('stroke-dashoffset', String(Math.round(800 * (1 - growP))));
            bridgeSvg.appendChild(path);

            if (growP > 0.45) {
              const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
              g.setAttribute('opacity', String(Math.min(1, (growP - 0.45) / 0.55)));
              const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
              circle.setAttribute('cx', String(nx));
              circle.setAttribute('cy', String(ny));
              circle.setAttribute('r', '7');
              circle.setAttribute('fill', palette.accent);
              const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
              label.setAttribute('x', String(nx + 16));
              label.setAttribute('y', String(ny + 5));
              label.setAttribute('fill', palette.ink);
              label.setAttribute('font-size', '22');
              label.setAttribute('font-weight', '600');
              label.textContent = String(node.label || node);
              g.append(circle, label);
              bridgeSvg.appendChild(g);
            }
          });
        }
      } else {
        stageWrap.style.transform = 'none';
      }
    },
    destroy() {
      reader?.close?.();
      root.remove();
    },
  };
}
