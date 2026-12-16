import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { checkMountPrivacy } from './mount-privacy.mjs';
import { startStageHost } from './stage-host.mjs';
import { launchBrowser } from './browser.mjs';
import { transitionDuration } from './carry-over.js';

// Runs in Chromium. Group nested SVG labels with their owning node.
async function measureScene(atMs) {
  await window.__CLICKMOTION_STAGE__.seek(atMs);
  await document.fonts.ready;
  const result = [];
  const selector = '[data-layout-id],.cm-node,svg text,.caption-cue,.cm-code-magic-move span,.cm-terminal-trace span';
  for (const el of document.querySelectorAll(selector)) {
    if (el.parentElement?.closest('[data-layout-id],.cm-node') || !el.textContent.trim()) continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height || getComputedStyle(el).visibility === 'hidden') continue;
    const viewport = el.closest('.cm-code-magic-move') && el.parentElement.parentElement.getBoundingClientRect();
    if (viewport && (rect.top < viewport.top || rect.bottom > viewport.bottom)) continue;
    let visible = true;
    for (let parent = el; parent; parent = parent.parentElement) {
      if (+getComputedStyle(parent).opacity < 0.05) visible = false;
    }
    if (!visible) continue;
    const text = [...el.querySelectorAll('text')];
    const size = Math.min(...(text.length ? text : [el]).map((item) =>
      parseFloat(getComputedStyle(item).fontSize) * (item.getScreenCTM?.()?.a || 1)));
    result.push({
      id: el.dataset.layoutId || el.textContent.slice(0, 48),
      owner: el.closest('[data-segment-id]')?.dataset.segmentId,
      nodeLabel: el.matches('.cm-node') ? el.dataset.sharedId?.trim() : undefined,
      bridge: el.closest('.cm-shared-overlay') ? el.dataset.sharedId : undefined,
      caption: el.matches('.caption-cue'), code: !!el.closest('.cm-code-magic-move'),
      size, x: rect.left, y: rect.top, w: rect.width, h: rect.height,
    });
  }
  return result;
}

function intersects(a, b) {
  return Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 4 &&
    Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 4;
}

export function inspectBoxes(boxes, { width, height }, segmentId, atMs) {
  const errors = [];
  const warnings = [];
  const safeBottomLimitPx = height * 0.82;
  const caption = boxes.find((b) => b.caption);
  for (const [i, box] of boxes.entries()) {
    const { x, y, w, h } = box;
    const issue = (rule, suggestedFix) => ({
      segmentId: box.owner || segmentId, atMs, rule, elementId: box.id, rect: { x, y, w, h }, suggestedFix,
    });
    if (x < -0.5 || y < -0.5 || x + w > width + 0.5 || y + h > height + 0.5) {
      errors.push(issue('OUT_OF_BOUNDS', 'Reduce camera zoom or increase fitAll padding.'));
    }
    if (box.caption) continue;
    if (caption && y + h > safeBottomLimitPx && intersects(box, caption)) {
      errors.push({ ...issue('CAPTION_SAFE_ZONE_OVERLAP', 'Move this element above the caption area.'), safeBottomLimitPx });
    }
    if (box.size < 14 * Math.min(height, width) / 1080) {
      warnings.push(issue('SMALL_TEXT', 'Increase the font size or focus the camera on this group.'));
    }
    for (const other of boxes.slice(i + 1)) {
      // Cross-fades between shots and moving code tokens intentionally overlap.
      if (other.caption || box.owner !== other.owner || (box.code && other.code)) continue;
      // The incoming ring is allowed to contain its own moving label.
      if ((box.bridge && box.bridge === other.nodeLabel) || (other.bridge && other.bridge === box.nodeLabel)) continue;
      if (intersects(box, other)) {
        errors.push({ ...issue('OVERLAP', 'Increase nodeSpacing or separate the elements.'), otherId: other.id });
      }
    }
  }
  return { errors, warnings };
}

async function contactSheet(page, timeline, dir) {
  const cols = Math.min(3, timeline.segments.length);
  const w = 384;
  const h = Math.round(w * timeline.height / timeline.width);
  const canvas = createCanvas(cols * w, Math.ceil(timeline.segments.length / cols) * (h + 32));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#101317';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = '15px monospace';
  ctx.fillStyle = '#ffce88';
  for (const [i, seg] of timeline.segments.entries()) {
    const time = Math.round(seg.startMs + seg.durationMs / 2);
    await page.evaluate(async (ms) => {
      await window.__CLICKMOTION_STAGE__.seek(ms);
      await document.fonts.ready;
    }, time);
    const image = await loadImage(await page.screenshot({ type: 'jpeg', quality: 85, animations: 'disabled' }));
    const x = (i % cols) * w;
    const y = Math.floor(i / cols) * (h + 32);
    ctx.drawImage(image, x, y, w, h);
    ctx.fillText(`${new Date(time).toISOString().slice(11, 23)}   ${seg.id}`, x + 10, y + h + 21, w - 20);
  }
  const file = path.join(dir, 'contact-sheet.png');
  fs.writeFileSync(file, canvas.toBuffer('image/png'));
  return file;
}

export async function auditGeometry(timeline, dir, { skipGeometryAudit, generateContactSheet } = {}) {
  const blocked = checkMountPrivacy(timeline);
  if (blocked) return { geometryAudit: null, contactSheetPath: null, privacyBlock: blocked };
  if (skipGeometryAudit && !generateContactSheet) return { geometryAudit: null, contactSheetPath: null };
  const host = await startStageHost(timeline);
  let browser;
  const errors = [];
  const warnings = [];
  try {
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: timeline.width, height: timeline.height } });
    await page.goto(host.stageUrl, { waitUntil: 'load' });
    await page.evaluate((tl) => window.__CLICKMOTION_STAGE__.init(tl), timeline);
    if (!skipGeometryAudit) {
      for (const seg of timeline.segments) {
        const times = new Set([150, Math.round(seg.durationMs / 2), seg.durationMs - 150]);
        const transitionMs = transitionDuration(seg);
        if (transitionMs) times.add(Math.round(transitionMs / 2));
        for (const k of seg.props.cameraKeyframes || []) times.add(k.atMs);
        const snapshots = new Set();
        for (const localMs of [...times].sort((a, b) => a - b)) {
          if (localMs < 0 || localMs >= seg.durationMs) continue;
          const atMs = seg.startMs + localMs;
          const boxes = await page.evaluate(measureScene, atMs);
          const issues = inspectBoxes(boxes, timeline, seg.id, atMs);
          errors.push(...issues.errors);
          warnings.push(...issues.warnings);
          if (localMs >= transitionMs) snapshots.add(JSON.stringify(boxes));
        }
        if (seg.durationMs > 6000 && snapshots.size === 1 && seg.primitive !== 'cvcap-stage' &&
            !seg.narration && !seg.props.edges?.some((e) => e.pulse) &&
            !timeline.voiceovers.some((vo) => vo.segmentId === seg.id)) {
          warnings.push({ rule: 'STATIC_FRAME', segmentId: seg.id, atMs: seg.startMs, suggestedFix: 'Add a reveal or shorten the shot.' });
        }
      }
    }
    const geometryAudit = skipGeometryAudit ? null : { ok: !errors.length, errors, warnings };
    const contactSheetPath = (generateContactSheet ?? !errors.length) ? await contactSheet(page, timeline, dir) : null;
    return { geometryAudit, contactSheetPath };
  } finally {
    await browser?.close().catch(() => {});
    await host.close();
  }
}
