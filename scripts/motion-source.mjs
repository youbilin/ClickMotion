import { pathToFileURL } from 'node:url';
import { CvcapWriter, FRAME_DELTA_TILES, FRAME_KEYFRAME } from '../packages/cvcap/index.js';
import { launchFrameBrowser } from '../apps/motion-engine/src/render/frame-driver.mjs';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';

// A deterministic screen workload for the renderer. Keep the pointer separate
// so that even skipped CVF entries can yield different composited frames.
export async function writeMotionSource(cvcapDir, { width, height, fps, shotMs }) {
  const encoding = 'cvf-tile-lz4';
  const writer = new CvcapWriter(cvcapDir, { width, height, encoding, nominalFps: fps,
    id: 'motion-source', createdAt: 1, tileSize: 128 });
  const stats = { width, height, fps, encoding, keyframes: 0, deltas: 0, skips: 0, bytes: 0 };
  const count = Math.ceil(shotMs * fps / 1000);
  const pixels = new Uint32Array(width * height);
  const rgba = new Uint8Array(pixels.buffer);
  const line = Math.max(8, Math.floor(height / 22));
  const left = Math.floor(width * 0.24);
  const right = Math.floor(width * 0.72);
  const rect = (x, y, w, h, color) => {
    for (let row = Math.max(0, y); row < Math.min(y + h, height); row++) {
      pixels.fill(color, row * width + x, row * width + Math.min(width, x + w));
    }
  };
  const click = Math.round(shotMs * 0.28);
  const cursor = (t) => ({ t, nx: 0.22 + 0.52 * t / shotMs, ny: 0.43 + 0.12 * Math.sin(t / shotMs * 6),
    visible: true, down: t >= click && t < click + 70 });
  for (let i = 0; i <= Math.ceil(shotMs * 0.12); i++) writer.pushCursor(cursor(Math.min(shotMs, Math.round(i * 1000 / 120))));
  const { nx, ny } = cursor(click);
  writer.pushEvent({ t: click, kind: 'click', nx, ny, target: { bbox: { x: nx - 0.06, y: ny - 0.03, w: 0.12, h: 0.06 } } });
  writer.pushEvent({ t: Math.round(shotMs / 2), kind: 'wheel', nx, ny, deltaY: 120 });

  for (let i = 0; i < count; i++) {
    const phase = i / count;
    // Static desktop, local activity, scrolling center pane, then full motion.
    const offset = Math.floor(Math.max(0, phase - 0.45) * height);
    const tint = phase < 0.8 ? 0 : (i * 3) % 52;
    pixels.fill(0xff241714 + tint);
    rect(left, 0, right - left, height, 0xff362620 + tint);
    for (let y = -(offset % line); y < height; y += line) {
      const row = (y + offset) / line;
      const indent = left + Math.floor(width * (0.035 + (row % 4) * 0.022));
      const len = Math.floor(width * (0.09 + (row * 17 % 23) * 0.01));
      rect(indent, y, len, Math.floor(line / 3), row % 4 ? 0xffb8a898 : 0xff94dfed);
    }
    const active = phase < 0.2 ? 0 : i;
    rect(Math.floor(width * 0.04), line * 3, Math.floor(width * 0.13), line, 0xff635439);
    rect(Math.floor(width * 0.05), line * 3 + 2, Math.floor(width * 0.01) + 1, line - 4, 0xff95cc88 + active % 100);
    // Exercise partial tiles on the bottom and right edges.
    rect(width - 12, height - 8, 12, 8, 0xffdd9944 + active % 100);
    const frame = await writer.writeFrame(i * 1000 / fps, rgba);
    stats[frame.kind === FRAME_KEYFRAME ? 'keyframes' : frame.kind === FRAME_DELTA_TILES ? 'deltas' : 'skips']++;
    stats.bytes += frame.bytesWritten;
  }
  await writer.finish({ durationMs: shotMs, autoZoom: false });
  return { cvcapDir, stats };
}

// Run separately from the export benchmark. Compare both upload paths against
// the same generated constant-rate CVF without timing any screenshot or encode.
export async function profileMotionSource(cvcapDir) {
  if (!cvcapDir) throw new Error('Pass the screen-0.cvcap directory from a dynamic benchmark.');
  const host = await startStageHost({ cvcapMounts: { demo: cvcapDir } });
  let browser;
  try {
    browser = await launchFrameBrowser('cdp');
    const page = await browser.newPage();
    await page.goto(host.stageUrl);
    return await page.evaluate(async () => {
      const { openCvcapFromBaseUrl } = await import('/packages/cvcap/browser.js');
      const { createSourceSurface } = await import('/apps/motion-engine/src/primitives/cvcap-cinema-stage.js');
      async function measure(partial) {
        const reader = await openCvcapFromBaseUrl('/cvcap/demo', { cacheFrames: partial ? 4 : undefined });
        const { width, height, frameCount, nominalFps } = reader.manifest.video;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        let bytes = 0;
        let reads = 0;
        let draws = 0;
        let regions = 0;
        let skips = 0;
        let ready;
        const upload = createSourceSurface({ manifest: reader.manifest, async getFrameUpdateAt(time, base) {
          const update = await reader.getFrameUpdateAt(time, base);
          ready = performance.now();
          bytes += update.data.byteLength;
          regions += update.regions.length;
          if (!update.regions.length) skips++;
          return update;
        } }, canvas);
        try {
          for (let i = 0; i < frameCount; i++) {
            const time = Math.round(i * 1000 / nominalFps);
            const start = performance.now();
            if (partial) await upload(time);
            else {
              const frame = await reader.getFrameAt(time);
              ready = performance.now();
              bytes += frame.data.byteLength;
              regions++;
              const image = ctx.createImageData(width, height);
              image.data.set(frame.data);
              ctx.putImageData(image, 0, 0);
            }
            reads += ready - start;
            draws += performance.now() - ready;
          }
          return { width, height, frameCount, nominalFps, bytes, regions, skips,
            readMs: Math.round(reads), uploadMs: Math.round(draws) };
        } finally {
          await reader.close();
        }
      }
      return { full: await measure(false), partial: await measure(true) };
    });
  } finally {
    await browser?.close();
    await host.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await profileMotionSource(process.argv[2]), null, 2));
}
