import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { CvcapWriter } from '../../../../packages/cvcap/index.js';
import { launchBrowser } from '../render/browser.mjs';

const DECLUTTER_CSS = `
  ::-webkit-scrollbar { display: none !important; }
  html, body { scrollbar-width: none !important; }
  [id*="cookie" i], [class*="cookie" i],
  [id*="consent" i], [class*="consent" i],
  [aria-label*="cookie" i], [aria-label*="consent" i],
  [class*="newsletter" i], [id*="intercom" i],
  .drift-frame-controller, #hubspot-messages-iframe-container {
    display: none !important;
    visibility: hidden !important;
    opacity: 0 !important;
  }
`;

export async function declutterPage(page) {
  await page.addStyleTag({ content: DECLUTTER_CSS });
  await page.evaluate(() => {
    const fixedEls = Array.from(document.querySelectorAll('div, section, aside, footer, header'));
    for (const el of fixedEls) {
      const st = getComputedStyle(el);
      if (st.position !== 'fixed' && st.position !== 'sticky') continue;
      const text = (el.innerText || '').toLowerCase();
      if (/(accept all|cookie|subscribe|newsletter|sign up to continue|gdpr)/.test(text) && el.offsetHeight < 360) {
        el.style.setProperty('display', 'none', 'important');
      }
    }
  });
}

export async function redactSensitiveDom(page) {
  return page.evaluate(() => {
    let redactedCount = 0;
    const inputs = document.querySelectorAll('input[type="password"], input[autocomplete*="cc-" i], input[name*="secret" i], input[name*="token" i]');
    for (const input of inputs) {
      input.type = 'password';
      input.value = '••••••••••••';
      input.style.setProperty('filter', 'blur(4px)');
      redactedCount += 1;
    }
    const emailRe = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
    const tokenRe = /\b(?:sk-[A-Za-z0-9]{12,}|ghp_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/g;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue) continue;
      if (emailRe.test(node.nodeValue) || tokenRe.test(node.nodeValue)) {
        node.nodeValue = node.nodeValue
          .replace(emailRe, 'demo@example.com')
          .replace(tokenRe, 'sk-••••••••••••');
        redactedCount += 1;
      }
    }
    return { redactedCount };
  });
}

export async function extractTargets(page, selectors = []) {
  return page.evaluate((explicitSelectors) => {
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 810;
    const list = explicitSelectors.length
      ? explicitSelectors.flatMap((sel) => Array.from(document.querySelectorAll(sel)).map((el) => ({ el, selector: sel })))
      : Array.from(document.querySelectorAll('button, [role="button"], a[href], input, pre, code, [data-focus]'))
          .slice(0, 24)
          .map((el) => ({ el, selector: el.tagName.toLowerCase() }));

    const results = [];
    const seen = new Set();
    for (const item of list) {
      if (!item.el || seen.has(item.el)) continue;
      seen.add(item.el);
      const r = item.el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2 || r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
      results.push({
        selector: item.selector,
        tag: item.el.tagName.toLowerCase(),
        role: item.el.getAttribute('role') || item.el.tagName.toLowerCase(),
        label: (item.el.innerText || item.el.getAttribute('aria-label') || '').trim().slice(0, 80),
        bboxPx: {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
        bbox: {
          x: Number((r.left / vw).toFixed(4)),
          y: Number((r.top / vh).toFixed(4)),
          w: Number((r.width / vw).toFixed(4)),
          h: Number((r.height / vh).toFixed(4)),
        },
      });
    }
    return results;
  }, selectors);
}

async function pngBufferToRgba(pngBuffer, width, height) {
  const img = await loadImage(pngBuffer);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  return { data: new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength), width, height };
}

/**
 * ClickMotion Web Capture:
 * - Captures clean hi-res web snapshots & DOM bbox coordinates (1440x810@2x default)
 * - Auto-declutters overlays and redacts sensitive PII/passwords
 * - Optionally exports a `.cvcap` package so live web states can enter `cvcap-cinema-stage`
 */
export async function captureWeb({
  url,
  html,
  outputDir,
  shotId = 'web-shot-1',
  width = 1440,
  height = 810,
  deviceScaleFactor = 2,
  selectors = [],
  steps = [],
  declutter = true,
  redactPii = true,
  emitCvcap = true,
  waitMs = 250,
} = {}) {
  if (!url && !html) {
    throw new Error('capture_web requires either `url` or `html`.');
  }
  const outDir = path.resolve(outputDir || path.join(process.cwd(), '.clickmotion-web-capture'));
  fs.mkdirSync(outDir, { recursive: true });

  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor,
  });
  const page = await context.newPage();

  const capturedFrames = [];
  const events = [];
  let redactionSummary = { redactedCount: 0 };

  try {
    if (url) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    } else {
      await page.setContent(html, { waitUntil: 'domcontentloaded' });
    }
    if (waitMs > 0) await page.waitForTimeout(waitMs);
    if (declutter) await declutterPage(page);
    if (redactPii) redactionSummary = await redactSensitiveDom(page);

    const targets = await extractTargets(page, selectors);
    const beforePath = path.join(outDir, `${shotId}-before.png`);
    const beforeBuf = await page.screenshot({ type: 'png', animations: 'disabled' });
    fs.writeFileSync(beforePath, beforeBuf);
    capturedFrames.push({ tMs: 0, label: 'before', imagePath: beforePath, buffer: beforeBuf, targets });

    let elapsedMs = 1000;
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      if (step.action === 'click' && step.selector) {
        const el = page.locator(step.selector).first();
        const box = await el.boundingBox();
        await el.click({ timeout: 8000 });
        if (box) {
          events.push({
            tMs: elapsedMs,
            type: 'click',
            bbox: [box.x / width, box.y / height, box.width / width, box.height / height],
            label: step.label || step.selector,
          });
        }
      } else if (step.action === 'type' && step.selector) {
        await page.locator(step.selector).first().fill(String(step.text || ''));
      } else if (step.action === 'scroll') {
        await page.mouse.wheel(step.deltaX || 0, step.deltaY || 320);
      } else if (step.action === 'wait') {
        await page.waitForTimeout(Number(step.ms || 300));
      }
      if (step.waitMs !== 0) {
        await page.waitForTimeout(Number(step.waitMs || 220));
      }
      if (redactPii) await redactSensitiveDom(page);

      const stepTargets = await extractTargets(page, selectors);
      const stepPath = path.join(outDir, `${shotId}-step-${i + 1}.png`);
      const stepBuf = await page.screenshot({ type: 'png', animations: 'disabled' });
      fs.writeFileSync(stepPath, stepBuf);
      capturedFrames.push({ tMs: elapsedMs, label: step.label || `step-${i + 1}`, imagePath: stepPath, buffer: stepBuf, targets: stepTargets });
      elapsedMs += Number(step.durationMs || 1200);
    }

    const lastFrame = capturedFrames.at(-1);
    const afterPath = path.join(outDir, `${shotId}.png`);
    fs.writeFileSync(afterPath, lastFrame.buffer);

    let cvcapDir = null;
    if (emitCvcap) {
      cvcapDir = path.join(outDir, `${shotId}.cvcap`);
      const pixelW = width * deviceScaleFactor;
      const pixelH = height * deviceScaleFactor;
      const pageTitle = await page.title();
      const writer = new CvcapWriter(cvcapDir, {
        id: shotId,
        shotId,
        source: {
          mode: 'window',
          appName: 'Browser',
          windowTitle: pageTitle || 'Web Capture',
          os: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux',
        },
        width: pixelW,
        height: pixelH,
        dpiScale: deviceScaleFactor,
        nominalFps: 30,
        encoding: 'cvf-tile-webp',
        tileSize: 256,
        keyframeIntervalMs: 2000,
      });
      for (const frame of capturedFrames) {
        const rgba = await pngBufferToRgba(frame.buffer, pixelW, pixelH);
        await writer.writeFrame(frame.tMs, rgba.data);
      }
      for (const ev of events) {
        const [bx, by, bw, bh] = ev.bbox;
        writer.pushEvent({
          t: ev.tMs,
          kind: 'click',
          nx: bx + bw * 0.5,
          ny: by + bh * 0.5,
          target: {
            role: 'WebElement',
            name: ev.label,
            bbox: { x: bx, y: by, w: bw, h: bh },
          },
        });
      }
      if (!events.length && targets[0]) {
        const t0 = targets[0];
        writer.pushEvent({
          t: 0,
          kind: 'focus',
          nx: t0.bbox.x + t0.bbox.w * 0.5,
          ny: t0.bbox.y + t0.bbox.h * 0.5,
          target: {
            role: t0.role || 'WebElement',
            name: t0.label || t0.selector,
            bbox: t0.bbox,
          },
        });
      }
      await writer.finish({ durationMs: Math.max(2000, capturedFrames.at(-1).tMs + 1000), autoZoom: false });
    }

    return {
      shotId,
      url: url || 'about:blank',
      title: await page.title(),
      viewport: { width, height, deviceScaleFactor },
      imagePath: afterPath,
      beforeImagePath: beforePath,
      frames: capturedFrames.map(({ label, tMs, imagePath, targets: frameTargets }) => ({
        label,
        tMs,
        imagePath,
        targets: frameTargets,
      })),
      targets,
      redactionSummary,
      cvcapDir,
    };
  } finally {
    await context.close();
    await browser.close();
  }
}
