import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { createProject, createStep, createSession, normalizeCaptureRegionMap, normalizeWebCapture, projectKey, MAX_STEPS } from '../../core/model.js';
import { prepareExportFrames } from '../../core/export-safety.js';
import { dataUrlToBytes } from '../../core/storage.js';
import { redactMetadata, sanitizePublicUrl } from '../../core/privacy-metadata.js';
import { detectPiiMatches } from '../../core/pii-redactor.js';
import { launchBrowser } from '../browser.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { readProject, readProjectFrames, writeProject, writeAsset, resolveProjectAsset } from '../workspace.mjs';
import { defaultFfmpegBinary, probeMedia, runMediaCommand } from '../render/media.mjs';
import { createAuthStore } from './auth-store.mjs';
import { createPixelScanner, safeScreenshot } from './privacy.mjs';

const requireEngine = createRequire(new URL('../package.json', import.meta.url));
const { createCanvas, loadImage } = requireEngine('@napi-rs/canvas');

const DEFAULT_DECLUTTER_SELECTORS = [
  '#onetrust-banner-sdk',
  '.onetrust-pc-dark-filter',
  '[id*="cookie-consent" i]',
  '[id*="cookie-banner" i]',
  '[class*="cookie-banner" i]',
  '[class*="cookie-consent" i]',
  '[aria-label*="cookie" i][role="dialog"]',
  '.js-signup-prompt',
  '.signup-prompt',
];

async function declutterPage(page, { declutter = true, hideSelectors = [] } = {}) {
  const selectors = [...(declutter ? DEFAULT_DECLUTTER_SELECTORS : []), ...(Array.isArray(hideSelectors) ? hideSelectors : []).filter((s) => typeof s === 'string' && s.trim())];
  if (!selectors.length) return;
  const css = selectors.map((sel) => `${sel} { display: none !important; visibility: hidden !important; pointer-events: none !important; }`).join('\n');
  await page.evaluate((styleText) => {
    let el = document.querySelector('style[data-cv-declutter]');
    if (!el) {
      el = document.createElement('style');
      el.setAttribute('data-cv-declutter', '1');
      (document.head || document.documentElement).appendChild(el);
    }
    el.textContent = styleText;
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, css).catch(() => {});
}

async function extractTargets(page, targets = [], viewport) {
  const rawRegions = {};
  const cropSpecs = [];
  const warnings = [];
  const vw = Math.max(1, Number(viewport?.width) || 1440);
  const vh = Math.max(1, Number(viewport?.height) || 810);

  for (const [idx, item] of (Array.isArray(targets) ? targets : []).entries()) {
    const key = projectKey(item?.name || item?.id) || `target_${idx}`;
    const selector = typeof item?.selector === 'string' ? item.selector.trim() : '';
    if (!selector) { warnings.push(`Target "${key}" missing selector.`); continue; }
    try {
      const loc = page.locator(selector).first();
      if ((await loc.count()) === 0) { warnings.push(`Target "${key}" (${selector}) not found.`); continue; }
      const visible = await loc.isVisible().catch(() => false);
      if (!visible) { warnings.push(`Target "${key}" (${selector}) is not visible.`); continue; }
      const box = await loc.boundingBox();
      if (!box || box.width < 2 || box.height < 2) { warnings.push(`Target "${key}" has empty bounding box.`); continue; }
      const x1 = Math.max(0, Math.min(vw, box.x));
      const y1 = Math.max(0, Math.min(vh, box.y));
      const x2 = Math.max(x1 + 1, Math.min(vw, box.x + box.width));
      const y2 = Math.max(y1 + 1, Math.min(vh, box.y + box.height));
      if (x2 <= 0 || y2 <= 0 || x1 >= vw || y1 >= vh) { warnings.push(`Target "${key}" is outside current viewport.`); continue; }
      const rawText = (await loc.innerText().catch(() => '')) || '';
      const cleanText = redactMetadata(rawText.replace(/\s+/g, ' ').trim().slice(0, 200));
      const label = typeof item?.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 120) : key;
      const norm = {
        x: Math.round((x1 / vw) * 100000) / 100000,
        y: Math.round((y1 / vh) * 100000) / 100000,
        w: Math.round(((x2 - x1) / vw) * 100000) / 100000,
        h: Math.round(((y2 - y1) / vh) * 100000) / 100000,
        label,
        selector,
        ...(cleanText ? { text: cleanText } : {}),
      };
      rawRegions[key] = norm;
      if (item?.crop) {
        cropSpecs.push({
          key,
          label,
          norm,
          padding: Math.max(0, Math.min(64, Number(item.padding ?? 12))),
        });
      }
    } catch (err) {
      warnings.push(`Target "${key}" extraction error: ${String(err?.message || err).slice(0, 120)}`);
    }
  }
  return { regions: normalizeCaptureRegionMap(rawRegions), cropSpecs, warnings };
}

async function cropRedactedTargets(redactedBytes, viewport, cropSpecs) {
  if (!cropSpecs.length) return [];
  const img = await loadImage(redactedBytes);
  const scaleX = img.width / Math.max(1, viewport.width);
  const scaleY = img.height / Math.max(1, viewport.height);
  const out = [];
  for (const spec of cropSpecs) {
    const padX = spec.padding * scaleX;
    const padY = spec.padding * scaleY;
    const sx = Math.max(0, Math.floor(spec.norm.x * img.width - padX));
    const sy = Math.max(0, Math.floor(spec.norm.y * img.height - padY));
    const ex = Math.min(img.width, Math.ceil((spec.norm.x + spec.norm.w) * img.width + padX));
    const ey = Math.min(img.height, Math.ceil((spec.norm.y + spec.norm.h) * img.height + padY));
    const cw = Math.max(2, ex - sx);
    const ch = Math.max(2, ey - sy);
    const canvas = createCanvas(cw, ch);
    canvas.getContext('2d').drawImage(img, sx, sy, cw, ch, 0, 0, cw, ch);
    out.push({
      key: spec.key,
      label: spec.label,
      bytes: await canvas.encode('png'),
      width: cw,
      height: ch,
      x: spec.norm.x,
      y: spec.norm.y,
      w: spec.norm.w,
      h: spec.norm.h,
    });
  }
  return out;
}

async function downscalePreview(pngBytes, maxW = 960) {
  const img = await loadImage(pngBytes);
  const scale = Math.min(1, maxW / Math.max(1, img.width));
  const w = Math.max(2, Math.round(img.width * scale));
  const h = Math.max(2, Math.round(img.height * scale));
  const canvas = createCanvas(w, h);
  canvas.getContext('2d').drawImage(img, 0, 0, w, h);
  return await canvas.encode('png');
}

async function toPngBytes(dataUrl) {
  const raw = dataUrlToBytes(dataUrl);
  if (/^data:image\/png;base64,/i.test(dataUrl)) {
    const img = await loadImage(raw);
    return { bytes: raw, width: img.width, height: img.height };
  }
  const img = await loadImage(raw);
  const canvas = createCanvas(img.width, img.height);
  canvas.getContext('2d').drawImage(img, 0, 0);
  return { bytes: await canvas.encode('png'), width: img.width, height: img.height };
}

async function inspectTypeTarget(locator, text, charDelayMs, viewport, rect) {
  if (text.length > 2000) throw new Error('Auto-recorded input is limited to 2000 characters per step.');
  const props = await locator.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      initialText: 'value' in el ? el.value : el.textContent,
      sensitive: el.type === 'password' || /password|secret|token|api.?key|ssn|otp/i.test([el.id, el.name, el.autocomplete, el.getAttribute('aria-label')].join(' ')),
      multiline: el.tagName === 'TEXTAREA' || el.isContentEditable,
      computedStyle: {
        fontFamily: s.fontFamily, fontSizePx: parseFloat(s.fontSize), fontWeight: parseInt(s.fontWeight),
        color: s.color, backgroundColor: s.backgroundColor,
        paddingPx: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(parseFloat),
        textAlign: s.textAlign, lineHeightPx: parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.4,
      },
    };
  });
  const masked = props.sensitive || detectPiiMatches(text).length > 0 || detectPiiMatches(props.initialText).length > 0;
  const input = {
    ...props,
    masked,
    typedText: masked ? '•'.repeat(Math.min(16, [...text].length)) : text,
    initialText: masked ? '' : props.initialText,
    charCount: [...text].length,
    charDelayMs: Math.max(12, Math.min(200, Number(charDelayMs) || 30)),
    timestamps: [],
  };
  delete input.sensitive;
  const protectedRegion = masked && rect
    ? { x: rect.x / viewport.width, y: rect.y / viewport.height, w: rect.width / viewport.width, h: rect.height / viewport.height, mode: 'solid', piiTypes: ['sensitive_input'] }
    : null;
  return { input, protectedRegion };
}

async function performTypeAction(locator, text, input) {
  await locator.fill('', { timeout: 10000 });
  await locator.evaluate((el) => {
    const start = performance.now(), times = [];
    const listener = (event) => { if (!event.isComposing) times.push(performance.now() - start); };
    el.addEventListener('input', listener);
    el.__cvInputClock = { times, listener };
  });
  await locator.pressSequentially(text, { delay: input.charDelayMs, timeout: Math.min(120000, 15000 + input.charCount * input.charDelayMs) });
  return await locator.evaluate((el) => {
    const state = el.__cvInputClock;
    el.removeEventListener('input', state.listener);
    delete el.__cvInputClock;
    return state.times.map(Math.round);
  });
}

async function recordSmoothClip(browser, projectDir, capId, pageSpec, { storageState, viewport, colorScheme, signal }) {
  const clipSpec = typeof pageSpec.clip === 'object' ? pageSpec.clip : {};
  const durationMs = Math.max(1500, Math.min(15000, Number(clipSpec.durationMs) || 4000));
  const scrollY = Number.isFinite(Number(clipSpec.scrollY)) ? Number(clipSpec.scrollY) : 640;
  const actions = Array.isArray(clipSpec.actions) ? clipSpec.actions.slice(0, 12) : null;
  const tmpDir = mkdtempSync(join(tmpdir(), 'cv-webclip-'));
  let context = null;
  try {
    context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      ...(colorScheme && colorScheme !== 'no-preference' ? { colorScheme } : {}),
      storageState,
      acceptDownloads: false,
      recordVideo: { dir: tmpDir, size: viewport },
    });
    const page = await context.newPage();
    await page.goto(webUrl(pageSpec.url), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.evaluate(() => document.fonts.ready).catch(() => {});
    await declutterPage(page, { declutter: pageSpec.declutter !== false, hideSelectors: pageSpec.hideSelectors });
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('input[type="password"]')) el.style.visibility = 'hidden';
    }).catch(() => {});
    const video = page.video();
    await page.waitForTimeout(350);
    const startScroll = Number(pageSpec.scrollY) || 0;
    if (startScroll) await page.evaluate((y) => window.scrollTo(0, y), startScroll);

    if (actions?.length) {
      for (const act of actions) {
        signal?.throwIfAborted?.();
        const type = act?.type || 'hover';
        if ((type === 'hover' || type === 'click') && typeof act.selector === 'string' && act.selector.trim()) {
          const loc = page.locator(act.selector.trim()).first();
          if (await loc.count()) {
            await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
            const box = await loc.boundingBox().catch(() => null);
            if (box && box.width > 1 && box.height > 1) {
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
              await page.waitForTimeout(160);
              if (type === 'click') await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            }
          }
        } else if (type === 'scroll') {
          await page.evaluate((y) => window.scrollBy(0, y), Number(act.scrollY) || 320);
        }
        await page.waitForTimeout(Math.max(120, Math.min(4000, Number(act.waitMs) || 450)));
      }
    } else {
      const steps = Math.max(12, Math.min(90, Math.round(durationMs / 45)));
      const moveMs = Math.max(600, durationMs - 800);
      for (let i = 1; i <= steps; i += 1) {
        signal?.throwIfAborted?.();
        const t = i / steps;
        const eased = t * t * (3 - 2 * t);
        await page.evaluate((y) => window.scrollTo(0, y), Math.round(startScroll + scrollY * eased));
        await page.waitForTimeout(Math.max(16, Math.round(moveMs / steps)));
      }
    }
    await page.waitForTimeout(450);
    const webmPath = await video.path();
    await context.close();
    context = null;

    const relPath = `clips/${capId}.mp4`;
    const outPath = resolveProjectAsset(projectDir, relPath);
    mkdirSync(resolveProjectAsset(projectDir, 'clips'), { recursive: true });
    await runMediaCommand(defaultFfmpegBinary(), [
      '-v', 'error', '-y', '-i', webmPath,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', '-an', '-movflags', '+faststart', outPath,
    ], { signal, timeoutMs: 120000 });
    const probed = await probeMedia(outPath, { signal });
    return { clipSrc: relPath, clipDurationMs: probed.durationMs };
  } finally {
    if (context) await context.close().catch(() => {});
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function webUrl(value) { const url = new URL(value); if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP(S) product URL without credentials.'); return url.href; }
function cdpEndpoint(value) { const url = new URL(value); if (!['http:', 'ws:', 'wss:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) throw new Error('CDP must use a local loopback endpoint.'); return url.href; }
const id = () => `browser_${randomUUID().replaceAll('-', '')}`;
export class AutoRecorder {
  constructor(options = {}) { this.options = options; this.sessions = new Map(); this.auth = options.authStore || createAuthStore(options); }
  async open(options = {}) {
    const browser = options.cdpUrl ? await chromium.connectOverCDP(cdpEndpoint(options.cdpUrl), { timeout: 10000 }) : await launchBrowser({ ...options, headless: options.headless !== false });
    try {
      const viewport = options.viewport || { width: 1440, height: 810 };
      const storageState = options.authProfile ? await this.auth.load(options.authProfile) : undefined;
      const context = options.cdpUrl ? browser.contexts()[0] : await browser.newContext({
        viewport,
        deviceScaleFactor: 2,
        ...(options.colorScheme && options.colorScheme !== 'no-preference' ? { colorScheme: options.colorScheme } : {}),
        storageState,
        acceptDownloads: false,
      });
      const page = options.cdpUrl ? context.pages().find((page) => !options.url || page.url() === options.url) : await context.newPage();
      if (!page) throw new Error('No matching CDP tab. Provide its exact URL or open a tab first.');
      if (options.url && !options.cdpUrl) await page.goto(webUrl(options.url), { waitUntil: 'domcontentloaded', timeout: 30000 });
      const sessionId = id(), session = { browser, context, page, owned: !options.cdpUrl, profile: options.authProfile, busy: false, scanner: null };
      this.sessions.set(sessionId, session); return { sessionId, status: 'ready', pageUrl: sanitizePublicUrl(page.url()), authProfile: options.authProfile || null, deviceScaleFactor: options.cdpUrl ? 'existing-browser' : 2, viewport };
    } catch (error) { await browser.close(); throw error; }
  }
  get(sessionId) { const session = this.sessions.get(sessionId); if (!session) throw new Error('Browser session not found. Open a new session.'); return session; }
  async openAuthBrowser(options = {}) {
    if (options.action === 'save') { const session = this.get(options.sessionId), profile = options.authProfile || session.profile || 'default'; await this.auth.save(profile, await session.context.storageState({ indexedDB: true })); if (options.close !== false) await this.close(options.sessionId); return { profile, encrypted: true, status: 'saved' }; }
    if (options.action === 'close') { await this.close(options.sessionId); return { status: 'closed' }; }
    const result = await this.open({ ...options, headless: false }); return { ...result, status: 'awaiting-login', nextStep: { tool: 'open_auth_browser', args: { action: 'save', sessionId: result.sessionId, authProfile: options.authProfile || 'default' } } };
  }
  async close(sessionId) { const session = this.get(sessionId); if (session.busy) throw new Error('Wait for the active browser step before closing.'); this.sessions.delete(sessionId); await session.scanner?.close(); await session.browser.close(); }
  async closeAll() { for (const sessionId of [...this.sessions.keys()]) await this.close(sessionId); }
  async summary(session) {
    const elements = await session.page.locator('button,a,input,textarea,select,[role="button"],[contenteditable]').evaluateAll((elements) => elements.slice(0, 80).map((el) => ({
      tag: el.tagName.toLowerCase(), id: el.id, role: el.getAttribute('role'), label: el.getAttribute('aria-label') || (el.matches('input,textarea') ? el.getAttribute('placeholder') : el.textContent?.trim().slice(0, 100)),
      sensitive: el.type === 'password' || /password|secret|token|key|otp/i.test([el.id, el.name, el.autocomplete].join(' ')),
    })));
    return redactMetadata({ pageUrl: session.page.url(), title: await session.page.title(), elements });
  }
  async recordStep(projectPath, options = {}) {
    const session = this.get(options.sessionId); if (session.busy) throw new Error('This browser is processing another step.'); session.busy = true;
    try {
      const action = options.action || {}, type = action.type || action.action || 'capture_result';
      if (!['navigate', 'click', 'type', 'wait', 'scroll', 'capture_result'].includes(type)) throw new Error('Unsupported browser action.');
      let info = readProject(projectPath); if (options.expectedRevision !== undefined && info.project.revision !== options.expectedRevision) throw new Error('The project changed. Reload before recording.');
      if (info.project.steps.length >= MAX_STEPS) throw new Error('Project step limit reached.');
      const privacyMode = options.privacyMode === 'public-site' ? 'public-site' : 'authenticated';
      if (privacyMode !== 'public-site' && !session.scanner) session.scanner = this.options.scannerFactory ? await this.options.scannerFactory() : await createPixelScanner(this.options);
      const page = session.page, locator = action.selector ? page.locator(action.selector) : null;
      if (['click', 'type'].includes(type) && !locator) throw new Error('Click/type actions require a selector.');
      if (locator && await locator.count() !== 1) throw new Error('The selector must match exactly one element.');
      if (locator && ['click', 'type'].includes(type)) await locator.scrollIntoViewIfNeeded({ timeout: 10000 });
      const viewport = page.viewportSize() || await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      let rect = locator ? await locator.boundingBox() : null, input = null, protectedRegion;
      if (type === 'type') {
        const inspected = await inspectTypeTarget(locator, String(action.text ?? ''), action.charDelayMs, viewport, rect);
        input = inspected.input;
        protectedRegion = inspected.protectedRegion;
      }
      if (action.declutter) await declutterPage(page, { declutter: true, hideSelectors: action.hideSelectors });
      const semantic = Array.isArray(action.targets) && action.targets.length ? await extractTargets(page, action.targets, viewport) : null;
      const before = ['click', 'type'].includes(type) ? await safeScreenshot(page, session.scanner, protectedRegion ? [protectedRegion] : [], { privacyMode, redactionMode: options.redactionMode }) : null;
      const start = performance.now();
      if (type === 'navigate') await page.goto(webUrl(action.url), { waitUntil: 'domcontentloaded', timeout: 30000 });
      else if (type === 'click') await locator.click({ timeout: 10000 });
      else if (type === 'type') {
        const times = await performTypeAction(locator, String(action.text ?? ''), input);
        input.capturedDurationMs = Math.round(performance.now() - start);
        input.timestamps = times;
      } else if (type === 'scroll') await page.evaluate(({ x, y }) => scrollBy(x, y), { x: Number(action.x) || 0, y: Number(action.y) || 500 });
      else if (type === 'wait' && action.selector) await locator.waitFor({ state: action.state || 'visible', timeout: Math.min(30000, action.timeoutMs || 10000) });
      if (action.waitMs) await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(10000, action.waitMs))));
      await page.evaluate(() => document.fonts.ready);
      const after = await safeScreenshot(page, session.scanner, protectedRegion ? [protectedRegion] : [], { privacyMode, redactionMode: options.redactionMode }), stepId = `step_${randomUUID().replaceAll('-', '')}`;
      const frame = writeAsset(info.projectDir, 'frames', (before || after).bytes, 'png', 'capture');
      const afterFrame = before ? writeAsset(info.projectDir, 'frames', after.bytes, 'png', 'capture') : null;
      const region = rect ? { x: rect.x / viewport.width, y: rect.y / viewport.height, w: rect.width / viewport.width, h: rect.height / viewport.height } : null;
      const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
      const step = createStep({ id: stepId, source: 'browser', kind: type === 'type' ? 'input' : type === 'click' ? 'click' : type === 'scroll' ? 'scroll' : 'result',
        label: String(action.label || (type === 'type' ? 'Enter text' : type === 'click' ? 'Click' : 'Result overview')), viewport, devicePixelRatio: after.width / viewport.width,
        selector: action.selector || '', pageUrl: sanitizePublicUrl(page.url()), nx: region ? region.x + region.w / 2 : .5, ny: region ? region.y + region.h / 2 : .5, rect, nRect: region,
        input, frameId: stepId, afterFrameId: afterFrame ? `${stepId}_after` : null, frame: { before: frame, after: afterFrame }, captureStatus: 'ready',
        ...(semantic?.regions && Object.keys(semantic.regions).length ? { semanticRegions: semantic.regions } : {}),
        regions: [...(before?.regions || []), ...after.regions], scroll, zoomEnabled: ['click', 'type'].includes(type), timestamp: Date.now() });
      info.project.steps.push(step); info.project = createSession(info.project);
      const saved = writeProject(info.projectDir, createProject(info.project), { expectedRevision: info.project.revision, updatedBy: 'auto-recorder' });
      const summary = await this.summary(session);
      return { sessionId: options.sessionId, sceneId: stepId, revision: saved.revision, stepCount: saved.steps.length, privacy: after.privacy, ...summary, image: { bytes: after.bytes, mimeType: 'image/png' } };
    } catch (error) {
      // Browser errors may include DOM values, URLs and the requested input.
      const requested = options.action?.text;
      const message = requested ? error.message.replaceAll(String(requested), '[protected]') : error.message;
      throw new Error(redactMetadata(message.split('\n')[0]).slice(0, 800));
    } finally { session.busy = false; }
  }
  async autoRecordWebFlow(projectPath, options = {}) {
    if (!Array.isArray(options.actions) || !options.actions.length || options.actions.length > 300) throw new Error('Provide 1 to 300 browser actions.');
    const opened = options.sessionId ? { sessionId: options.sessionId } : await this.open(options), results = [];
    try { for (const action of options.actions) { options.signal?.throwIfAborted(); const result = await this.recordStep(projectPath, { sessionId: opened.sessionId, action }); results.push({ sceneId: result.sceneId, revision: result.revision, privacy: result.privacy }); options.onProgress?.({ done: results.length, total: options.actions.length }); } return { sessionId: opened.sessionId, projectPath, steps: results, revision: results.at(-1).revision }; }
    finally { if (!options.sessionId && options.keepOpen !== true) await this.close(opened.sessionId); }
  }
  async captureWebPack(projectPath, options = {}) {
    const pages = Array.isArray(options.pages) && options.pages.length
      ? options.pages
      : (options.url ? [{ id: options.id, url: options.url, label: options.label, targets: options.targets, interactions: options.interactions, clip: options.clip, waitMs: options.waitMs, scrollY: options.scrollY, scrollToSelector: options.scrollToSelector, hideSelectors: options.hideSelectors, declutter: options.declutter }] : []);
    if (!pages.length || pages.length > 24) throw new Error('Provide 1 to 24 pages (or url) for captureWebPack.');
    const info = readProject(projectPath);
    if (options.expectedRevision !== undefined && info.project.revision !== options.expectedRevision) throw new Error('The project changed. Reload before capturing.');
    const privacyMode = options.privacyMode || ((options.authProfile || options.cdpUrl) ? 'authenticated' : 'public-site');
    const redactionMode = options.redactionMode || 'blur';
    const viewport = options.viewport || { width: 1440, height: 810 };
    const colorScheme = ['dark', 'light', 'no-preference'].includes(options.colorScheme) ? options.colorScheme : 'no-preference';
    const opened = options.sessionId ? { sessionId: options.sessionId } : await this.open({ ...options, viewport, colorScheme, url: undefined });
    const session = this.get(opened.sessionId);
    if (session.busy) throw new Error('This browser is processing another step.');
    session.busy = true;
    const warnings = [], captured = [], images = [];
    try {
      if (privacyMode !== 'public-site' && !session.scanner) {
        session.scanner = this.options.scannerFactory ? await this.options.scannerFactory() : await createPixelScanner(this.options);
      }
      const storageState = options.authProfile ? await this.auth.load(options.authProfile) : undefined;
      for (const [idx, pageSpec] of pages.entries()) {
        options.signal?.throwIfAborted?.();
        const page = session.page;
        if (pageSpec.url) {
          await page.goto(webUrl(pageSpec.url), { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForLoadState('networkidle', { timeout: 3500 }).catch(() => {});
        }
        await page.evaluate(() => document.fonts.ready).catch(() => {});
        await declutterPage(page, {
          declutter: pageSpec.declutter !== undefined ? pageSpec.declutter : options.declutter !== false,
          hideSelectors: [...(options.hideSelectors || []), ...(pageSpec.hideSelectors || [])],
        });
        if (pageSpec.scrollToSelector) {
          await page.locator(pageSpec.scrollToSelector).first().scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => warnings.push(`Page ${idx}: scrollToSelector not found.`));
        } else if (Number.isFinite(Number(pageSpec.scrollY)) && Number(pageSpec.scrollY) !== 0) {
          await page.evaluate((y) => window.scrollTo(0, y), Number(pageSpec.scrollY));
        }
        if (pageSpec.waitMs) await page.waitForTimeout(Math.max(0, Math.min(10000, Number(pageSpec.waitMs))));
        const currentVp = page.viewportSize() || viewport;
        const targetData = await extractTargets(page, pageSpec.targets || [], currentVp);
        warnings.push(...targetData.warnings);
        const shot = await safeScreenshot(page, session.scanner, [], { privacyMode, redactionMode });
        const src = writeAsset(info.projectDir, 'assets/captures', shot.bytes, 'png', 'web');
        const sha256 = 'sha256:' + createHash('sha256').update(shot.bytes).digest('hex');
        const cropEntries = await cropRedactedTargets(shot.bytes, currentVp, targetData.cropSpecs);
        const crops = {};
        for (const crop of cropEntries) {
          const cropSrc = writeAsset(info.projectDir, 'assets/captures', crop.bytes, 'png', `crop_${crop.key}`);
          crops[crop.key] = { src: cropSrc, width: crop.width, height: crop.height, x: crop.x, y: crop.y, w: crop.w, h: crop.h, label: crop.label };
        }

        const capId = projectKey(pageSpec.id) || `cap_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
        let currentBeforeSrc = src;
        let finalAfterSrc = null;
        const recordedInteractions = [];
        const regionsMap = { ...targetData.regions };

        if (Array.isArray(pageSpec.interactions) && pageSpec.interactions.length) {
          const protectedRegions = [];
          for (const [actIdx, item] of pageSpec.interactions.slice(0, 12).entries()) {
            const actKind = ['click', 'hover', 'type', 'scroll'].includes(item?.kind) ? item.kind : 'click';
            const sel = typeof item?.selector === 'string' ? item.selector.trim() : '';
            if (!sel && actKind !== 'scroll') { warnings.push(`Interaction ${actIdx} missing selector.`); continue; }
            try {
              let box = null;
              let loc = null;
              if (sel) {
                loc = page.locator(sel).first();
                if ((await loc.count()) === 0) { warnings.push(`Interaction ${actIdx} (${sel}) not found.`); continue; }
                await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
                box = await loc.boundingBox();
              }
              const vw = Math.max(1, currentVp.width);
              const vh = Math.max(1, currentVp.height);
              const nRect = box && box.width >= 2 && box.height >= 2 ? {
                x: Math.max(0, Math.min(1, box.x / vw)),
                y: Math.max(0, Math.min(1, box.y / vh)),
                w: Math.max(0.002, Math.min(1 - Math.max(0, box.x / vw), box.width / vw)),
                h: Math.max(0.002, Math.min(1 - Math.max(0, box.y / vh), box.height / vh)),
              } : null;
              const point = nRect
                ? { nx: nRect.x + nRect.w / 2, ny: nRect.y + nRect.h / 2 }
                : { nx: 0.5, ny: 0.5 };
              const regionKey = projectKey(item?.region || item?.id) || `inter_${actIdx}`;
              if (nRect && !regionsMap[regionKey]) {
                regionsMap[regionKey] = {
                  ...nRect,
                  label: typeof item?.label === 'string' && item.label.trim() ? item.label.trim() : regionKey,
                  selector: sel,
                };
              }

              let typedMeta = null;
              if (actKind === 'type' && loc) {
                const rawText = String(item?.text ?? '');
                const inspected = await inspectTypeTarget(loc, rawText, item?.charDelayMs, currentVp, box);
                if (inspected.protectedRegion) protectedRegions.push(inspected.protectedRegion);
                const times = await performTypeAction(loc, rawText, inspected.input);
                typedMeta = {
                  typedText: inspected.input.typedText,
                  charDelayMs: inspected.input.charDelayMs,
                  timestamps: times,
                };
              } else if (actKind === 'hover' && loc) {
                await loc.hover({ timeout: 10000 });
              } else if (actKind === 'click' && loc) {
                await loc.click({ timeout: 10000 });
              } else if (actKind === 'scroll') {
                await page.evaluate(({ x, y }) => window.scrollBy(x, y), { x: Number(item?.x) || 0, y: Number(item?.y) || 480 });
              }
              await page.waitForTimeout(Math.max(80, Math.min(5000, Number(item?.waitMs ?? 350))));
              await page.evaluate(() => document.fonts.ready).catch(() => {});
              const afterShot = await safeScreenshot(page, session.scanner, protectedRegions, { privacyMode, redactionMode });
              const afterSrc = writeAsset(info.projectDir, 'assets/captures', afterShot.bytes, 'png', 'inter_after');
              finalAfterSrc = afterSrc;
              recordedInteractions.push({
                id: projectKey(item?.id) || `act_${actIdx}`,
                kind: actKind,
                region: regionKey,
                selector: sel,
                ...(typeof item?.label === 'string' && item.label.trim() ? { label: item.label.trim() } : {}),
                point,
                ...(nRect ? { nRect } : {}),
                beforeSrc: currentBeforeSrc,
                afterSrc,
                ...(typedMeta || {}),
              });
              currentBeforeSrc = afterSrc;
            } catch (err) {
              warnings.push(`Interaction ${actIdx} failed: ${String(err?.message || err).slice(0, 120)}`);
            }
          }
        }

        let clipMeta = null;
        if (pageSpec.clip && pageSpec.url && !options.cdpUrl) {
          try {
            clipMeta = await recordSmoothClip(session.browser, info.projectDir, capId, { ...pageSpec, declutter: pageSpec.declutter ?? options.declutter, hideSelectors: [...(options.hideSelectors || []), ...(pageSpec.hideSelectors || [])] }, {
              storageState, viewport: currentVp, colorScheme, signal: options.signal,
            });
          } catch (err) {
            warnings.push(`Clip recording skipped for "${capId}": ${String(err?.message || err).slice(0, 160)}`);
          }
        }
        const record = normalizeWebCapture({
          id: capId,
          kind: clipMeta ? 'web-clip' : 'web-page',
          pageUrl: sanitizePublicUrl(page.url()),
          title: redactMetadata(await page.title().catch(() => '')),
          label: typeof pageSpec.label === 'string' && pageSpec.label.trim() ? pageSpec.label.trim() : redactMetadata(await page.title().catch(() => '')) || `Web page ${idx + 1}`,
          src,
          ...(finalAfterSrc ? { afterSrc: finalAfterSrc } : {}),
          width: shot.width,
          height: shot.height,
          viewport: currentVp,
          devicePixelRatio: shot.width / Math.max(1, currentVp.width),
          colorScheme,
          privacyMode,
          regions: normalizeCaptureRegionMap(regionsMap),
          crops,
          ...(recordedInteractions.length ? { interactions: recordedInteractions } : {}),
          ...(clipMeta || {}),
          sha256,
          capturedAt: Date.now(),
        });
        const existing = Array.isArray(info.project.captures) ? info.project.captures.filter((c) => c.id !== record.id) : [];
        info.project.captures = [...existing, record];
        captured.push({ ...record, privacy: shot.privacy });
        images.push({ id: record.id, label: record.label, mimeType: 'image/png', bytes: await downscalePreview(shot.bytes) });
      }
      const saved = writeProject(info.projectDir, createProject(info.project), { expectedRevision: info.project.revision, updatedBy: 'auto-recorder' });
      return { projectPath: info.projectDir, revision: saved.revision, captures: captured, warnings, images };
    } catch (error) {
      throw new Error(redactMetadata(String(error?.message || error).split('\n')[0]).slice(0, 800));
    } finally {
      session.busy = false;
      if (!options.sessionId && options.keepOpen !== true) await this.close(opened.sessionId).catch(() => {});
    }
  }
  async promoteStepsToCaptures(projectPath, options = {}) {
    const info = readProject(projectPath);
    if (options.expectedRevision !== undefined && info.project.revision !== options.expectedRevision) {
      throw new Error('The project changed. Reload before promoting steps.');
    }
    const safe = await prepareExportFrames(info.project, readProjectFrames(info), {
      renderFrame: renderRedactedFrame,
      transformAll: true,
    });
    const wantedIds = Array.isArray(options.stepIds) && options.stepIds.length ? new Set(options.stepIds) : null;
    const prefix = projectKey(options.prefix || 'step');
    const existing = new Map((info.project.captures || []).map((c) => [c.id, c]));
    const promoted = [];

    for (const [idx, step] of safe.session.steps.entries()) {
      if (wantedIds && !wantedIds.has(step.id)) continue;
      const beforeUrl = safe.frames[step.id];
      if (!beforeUrl) continue;
      const beforeImg = await toPngBytes(beforeUrl);
      const beforeSrc = writeAsset(info.projectDir, 'assets/captures', beforeImg.bytes, 'png', 'prom_before');
      const afterUrl = safe.frames[`${step.id}:after`];
      let afterSrc = null;
      if (afterUrl) {
        const afterImg = await toPngBytes(afterUrl);
        afterSrc = writeAsset(info.projectDir, 'assets/captures', afterImg.bytes, 'png', 'prom_after');
      }
      const capId = projectKey(options.prefix ? `${prefix}_${step.id}` : `cap_${step.id}`) || `cap_step_${idx}`;
      const vp = step.viewport || { width: 1440, height: 810 };
      const regions = { ...(step.semanticRegions || {}) };
      if (step.nRect && !regions.target) {
        regions.target = { ...step.nRect, label: step.label || 'Target', ...(step.selector ? { selector: step.selector } : {}) };
      }
      const record = normalizeWebCapture({
        id: capId,
        kind: 'web-page',
        pageUrl: step.pageUrl || '',
        title: step.label || `Step ${idx + 1}`,
        label: step.label || `Step ${idx + 1}`,
        src: beforeSrc,
        ...(afterSrc ? { afterSrc } : {}),
        width: beforeImg.width,
        height: beforeImg.height,
        viewport: vp,
        devicePixelRatio: beforeImg.width / Math.max(1, vp.width),
        privacyMode: 'authenticated',
        regions: normalizeCaptureRegionMap(regions),
        interactions: [{
          id: 'act_0',
          kind: step.kind === 'input' ? 'type' : 'click',
          region: regions.target ? 'target' : Object.keys(regions)[0],
          selector: step.selector || '',
          label: step.label || '',
          point: { nx: step.nx ?? 0.5, ny: step.ny ?? 0.5 },
          ...(step.nRect ? { nRect: step.nRect } : {}),
          beforeSrc,
          ...(afterSrc ? { afterSrc } : {}),
          ...(step.input?.typedText ? { typedText: step.input.typedText } : {}),
          ...(step.input?.charDelayMs ? { charDelayMs: step.input.charDelayMs } : {}),
          ...(Array.isArray(step.input?.timestamps) ? { timestamps: step.input.timestamps } : {}),
        }],
        sha256: 'sha256:' + createHash('sha256').update(beforeImg.bytes).digest('hex'),
        capturedAt: Date.now(),
      });
      if (record) {
        existing.set(record.id, record);
        promoted.push(record);
      }
    }
    info.project.captures = [...existing.values()];
    const saved = writeProject(info.projectDir, createProject(info.project), {
      expectedRevision: info.project.revision,
      updatedBy: 'auto-recorder',
    });
    return { projectPath: info.projectDir, revision: saved.revision, promotedCount: promoted.length, captures: promoted };
  }
}
export async function promoteStepsToCaptures(projectPath, options = {}) {
  return autoRecorder.promoteStepsToCaptures(projectPath, options);
}
export const autoRecorder = new AutoRecorder();
