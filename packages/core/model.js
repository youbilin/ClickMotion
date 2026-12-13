/**
 * ClickVideo data model.
 *
 * Pure, dependency-free helpers shared by the MV3 service worker, the injected
 * content recorder, the Studio UI and the Node.js test-suite.
 *
 * Coordinate policy (see ROADMAP §4.2): every click position is stored twice —
 * raw CSS pixels for editing and a normalized 0..1 fraction for rendering.
 * The normalized value is the single source of truth for the exported player so
 * High-DPI screens and window resizes can never shift a hotspot.
 */

import { detectPiiMatches } from './pii-redactor.js';

export const SESSION_SCHEMA_VERSION = 4;
export const VISUAL_SCENE_TYPES = ['capture-step', 'code-scene', 'video-clip'];
export const CAMERA_MODES = ['calm', 'dynamic-pan', 'classic'];
export const SCENE_THEMES = [
  'obsidian-glass',
  'apple-ceramic',
  'editorial-paper',
  'cyber-terminal',
  'blueprint-chalk',
  'kinetic-punch',
  'warm-studio',
  'broadcast-data',
  'painted-ink',
];
export const TRANSITION_TYPES = [
  'cut',
  'crossfade',
  'zoom-push',
  'slide-wipe',
  'glow-dissolve',
  'zoom-through',
  'iris',
  'whip-pan',
  'slats',
  'grid',
  'push',
  'ink-wipe',
  'glitch-cut',
  'shape-morph',
];
export const TRANSITION_DIRECTIONS = ['left', 'right', 'up', 'down'];
export const TRANSITION_SFX = [
  'auto',
  'none',
  'soft-whoosh',
  'subtle-pop',
  'swell',
  'bloom',
  'glide',
  'harp',
  'hatRoll',
  'glitch',
  'impact',
  'softImpact',
];
export const GROUND_VARIANTS = ['auto', 'primary', 'alt', 'contrast', 'accent'];
export const ENERGY_LEVELS = ['intro', 'lead', 'deep-dive', 'climax', 'outro'];
export const AUDIENCE_PROFILES = ['general-public', 'tech-curious', 'engineer'];
export const ART_DIRECTIONS = ['clay-diorama', 'editorial-gouache', 'isometric-studio', 'ink-cutout'];
export const FILM_DIAL_CLOCKS = Object.freeze(['voice', 'music', 'reads']);
export const FILM_DIAL_CONTINUITIES = Object.freeze(['chaptered', 'one-shape', 'journey', 'morph-chain', 'cut-on-beat']);
export const FILM_DIAL_REGISTERS = Object.freeze(['editorial', 'clean', 'handmade', 'kinetic']);
export const FILM_DIAL_TEXT_POLICIES = Object.freeze(['in-world', 'hero', 'none']);
export const SCRIPT_BLOCK_ROLES = Object.freeze([
  'hook', 'pain', 'tour', 'mechanism', 'contrast', 'turn', 'action', 'callback', 'outro', 'bridge',
]);

export function normalizeFilmDials(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clock = FILM_DIAL_CLOCKS.includes(raw.clock) ? raw.clock : 'voice';
  const continuity = FILM_DIAL_CONTINUITIES.includes(raw.continuity) ? raw.continuity : 'chaptered';
  const register = FILM_DIAL_REGISTERS.includes(raw.register) ? raw.register : 'editorial';
  const textPolicy = FILM_DIAL_TEXT_POLICIES.includes(raw.textPolicy) ? raw.textPolicy : 'in-world';
  return { clock, continuity, register, textPolicy };
}

function normalizeStringList(raw, maxItems = 24, maxLen = 120) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().slice(0, maxLen)))].slice(0, maxItems);
}

export function normalizeBrief(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const audience = AUDIENCE_PROFILES.includes(raw.audience) ? raw.audience : 'general-public';
  const defaultMaxChars = audience === 'general-public' ? 12 : audience === 'tech-curious' ? 20 : 35;
  const jargonPolicy = ['analogy-first', 'dual-label', 'direct-technical'].includes(raw.jargonPolicy)
    ? raw.jargonPolicy
    : (audience === 'general-public' ? 'analogy-first' : audience === 'tech-curious' ? 'dual-label' : 'direct-technical');
  const artDirection = ART_DIRECTIONS.includes(raw.artDirection) ? raw.artDirection : undefined;
  const rawAnalogy = Array.isArray(raw.analogyMap)
    ? raw.analogyMap
    : (raw.analogyMap && typeof raw.analogyMap === 'object'
      ? Object.entries(raw.analogyMap).map(([term, analogy]) => ({ term, analogy }))
      : []);
  const analogyMap = rawAnalogy
    .slice(0, 40)
    .filter((item) => item && typeof item.term === 'string' && typeof item.analogy === 'string')
    .map((item) => ({
      term: item.term.trim().slice(0, 80),
      analogy: item.analogy.trim().slice(0, 160),
      showTermOnScreen: Boolean(item.showTermOnScreen),
    }));
  const facts = (Array.isArray(raw.facts) ? raw.facts : [])
    .slice(0, 60)
    .filter((item) => item && typeof item.claim === 'string')
    .map((item) => ({
      claim: item.claim.trim().slice(0, 300),
      source: typeof item.source === 'string' ? item.source.trim().slice(0, 200) : '',
      schematic: Boolean(item.schematic),
    }));
  const thesis = typeof raw.thesis === 'string' && raw.thesis.trim() ? raw.thesis.trim().slice(0, 200) : '';
  const endingTakeaway = typeof raw.endingTakeaway === 'string' && raw.endingTakeaway.trim() ? raw.endingTakeaway.trim().slice(0, 200) : '';
  const coreMetaphor = typeof raw.coreMetaphor === 'string' && raw.coreMetaphor.trim() ? raw.coreMetaphor.trim().slice(0, 100) : '';
  const outOfScope = normalizeStringList(raw.outOfScope, 24, 140);
  const spokenTerms = normalizeStringList(raw.spokenTerms, 24, 80);
  const mustInclude = normalizeStringList(raw.mustInclude, 24, 120);
  const mustAvoid = normalizeStringList(raw.mustAvoid, 24, 120);
  const dials = normalizeFilmDials(raw.dials);
  return {
    topic: typeof raw.topic === 'string' ? raw.topic.trim().slice(0, 200) : '',
    audience,
    tone: typeof raw.tone === 'string' && raw.tone.trim() ? raw.tone.trim().slice(0, 60) : 'warm-storytelling',
    maxOnScreenChars: Math.round(clamp(raw.maxOnScreenChars ?? defaultMaxChars, 6, 80)),
    jargonPolicy,
    ...(artDirection ? { artDirection } : {}),
    ...(thesis ? { thesis } : {}),
    ...(endingTakeaway ? { endingTakeaway } : {}),
    ...(coreMetaphor ? { coreMetaphor } : {}),
    ...(outOfScope.length ? { outOfScope } : {}),
    ...(spokenTerms.length ? { spokenTerms } : {}),
    ...(mustInclude.length ? { mustInclude } : {}),
    ...(mustAvoid.length ? { mustAvoid } : {}),
    ...(raw.strictScriptCoverage === true ? { strictScriptCoverage: true } : {}),
    ...(dials ? { dials } : {}),
    analogyMap,
    facts,
  };
}

export function isValidThemeId(value) {
  if (typeof value !== 'string' || !value) return false;
  if (SCENE_THEMES.includes(value)) return true;
  if (value.startsWith('user:')) return /^[a-zA-Z0-9_-]{1,64}$/.test(value.slice(5));
  return /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

export function normalizeTransition(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = TRANSITION_TYPES.includes(raw.type) ? raw.type : 'cut';
  const sfx = TRANSITION_SFX.includes(raw.sfx) ? raw.sfx : (type === 'cut' ? 'none' : 'auto');
  const direction = TRANSITION_DIRECTIONS.includes(raw.direction) ? raw.direction : undefined;
  if (type === 'cut' && sfx === 'none') return { type: 'cut', durationMs: 0, easing: 'smooth', sfx: 'none' };
  const defaultDuration = type === 'glitch-cut' ? 240
    : type === 'whip-pan' ? 340
    : type === 'zoom-through' || type === 'slats' ? 480
    : type === 'iris' ? 460
    : type === 'grid' ? 500
    : type === 'ink-wipe' || type === 'shape-morph' ? 520
    : type === 'push' ? 420
    : 320;
  return {
    type,
    durationMs: type === 'cut' ? 0 : Math.round(clamp(raw.durationMs ?? defaultDuration, 80, 1500)),
    easing: ['smooth', 'spring', 'linear'].includes(raw.easing) ? raw.easing : 'smooth',
    sfx,
    ...(direction ? { direction } : {}),
  };
}
export const DEFAULT_CAMERA_POLICY = Object.freeze({
  mode: 'calm', safeZoneFraction: 0.70, panMaxDiagonal: 0.35,
  maxConsecutiveZoomSteps: 4, pullOutOnPageChange: true, defaultScale: 1.65,
});

/** Hard cap that keeps exported single-file HTML inside a sane size budget. */
export const MAX_STEPS = 40;
export const WORKFLOW_PRESET_IDS = ['product', 'tutorial', 'article'];

export function projectKey(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
}

/**
 * Small, collision-safe id. Uses crypto.randomUUID when available (browser +
 * Node 19+), otherwise falls back to a time/random mix.
 */
export function createId(prefix = 'id') {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `${prefix}_${cryptoObj.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

export function round(value, digits = 5) {
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

/** Raw CSS pixel point -> normalized 0..1 point. */
export function normalizePoint(x, y, viewport) {
  const width = Math.max(1, Number(viewport?.width) || 1);
  const height = Math.max(1, Number(viewport?.height) || 1);
  return {
    x: round(clamp(Number(x) / width, 0, 1)),
    y: round(clamp(Number(y) / height, 0, 1)),
  };
}

/** Normalized 0..1 point -> raw CSS pixel point for a given viewport. */
export function denormalizePoint(nx, ny, viewport) {
  const width = Math.max(1, Number(viewport?.width) || 1);
  const height = Math.max(1, Number(viewport?.height) || 1);
  return {
    x: round(clamp(Number(nx), 0, 1) * width, 3),
    y: round(clamp(Number(ny), 0, 1) * height, 3),
  };
}

/**
 * A redaction region is stored as normalized fractions of the frame so it keeps
 * matching the screenshot at any render size.
 */
export const REGION_MODES = ['pixelate', 'blur', 'solid'];
export const ANNOTATION_TYPES = ['rect', 'arrow', 'badge', 'highlight', 'text'];
export const CAPTURE_MODES = ['window', 'region', 'display'];
export const OCR_STATUSES = ['pending', 'done', 'failed', 'skipped'];

export function isFrameAwaitingReview(step) {
  return step?.ocrStatus === 'pending' || step?.ocrStatus === 'failed';
}

const SAFE_HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Normalizes a non-destructive canvas annotation (rect, arrow, badge, highlight)
 * into a schema-safe object with normalized 0..1 coordinates.
 */
export function normalizeAnnotation(ann) {
  const type = ANNOTATION_TYPES.includes(ann?.type) ? ann.type : 'rect';
  const color = typeof ann?.color === 'string' && SAFE_HEX_COLOR_RE.test(ann.color.trim())
    ? ann.color.trim().toLowerCase()
    : '#ef4444';
  const base = {
    id: typeof ann?.id === 'string' && ann.id ? ann.id.slice(0, 64) : createId('ann'),
    type,
    color,
    strokeWidth: round(clamp(ann?.strokeWidth ?? 3, 1, 12), 2),
    label: typeof ann?.label === 'string' ? ann.label.slice(0, 120) : '',
  };
  if (type === 'arrow') {
    return {
      ...base,
      x1: round(clamp(ann?.x1 ?? 0.25, 0, 1)),
      y1: round(clamp(ann?.y1 ?? 0.25, 0, 1)),
      x2: round(clamp(ann?.x2 ?? 0.5, 0, 1)),
      y2: round(clamp(ann?.y2 ?? 0.5, 0, 1)),
    };
  }
  if (type === 'badge') {
    return {
      ...base,
      x: round(clamp(ann?.x ?? 0.5, 0, 1)),
      y: round(clamp(ann?.y ?? 0.5, 0, 1)),
      number: Math.round(clamp(ann?.number ?? 1, 1, 99)),
    };
  }
  if (type === 'text') {
    const label = typeof ann?.label === 'string' && ann.label.trim() ? ann.label.trim().slice(0, 120) : 'Note';
    return {
      ...base,
      label,
      x: round(clamp(ann?.x ?? 0.5, 0, 1)),
      y: round(clamp(ann?.y ?? 0.5, 0, 1)),
    };
  }
  const x = clamp(ann?.x ?? 0, 0, 1);
  const y = clamp(ann?.y ?? 0, 0, 1);
  const w = clamp(ann?.w ?? 0.1, 0.002, Math.max(0.002, 1 - x));
  const h = clamp(ann?.h ?? 0.1, 0.002, Math.max(0.002, 1 - y));
  return {
    ...base,
    x: round(x),
    y: round(y),
    w: round(w),
    h: round(h),
  };
}

/** Normalizes Windows/desktop UIA metadata, returning null if empty. */
export function normalizeDesktopMeta(desktop) {
  if (!desktop || typeof desktop !== 'object') return null;
  const appName = typeof desktop.appName === 'string' ? desktop.appName.trim().slice(0, 120) : '';
  const windowTitle = typeof desktop.windowTitle === 'string' ? desktop.windowTitle.trim().slice(0, 240) : '';
  const controlName = typeof desktop.controlName === 'string' ? desktop.controlName.trim().slice(0, 240) : '';
  const controlType = typeof desktop.controlType === 'string' ? desktop.controlType.trim().slice(0, 120) : '';
  const captureMode = CAPTURE_MODES.includes(desktop.captureMode) ? desktop.captureMode : '';
  if (!appName && !windowTitle && !controlName && !controlType && !captureMode) return null;
  return { appName, windowTitle, controlName, controlType, captureMode };
}

/** Normalizes shortcut/keystroke metadata for tutorial keystroke HUD bubbles. */
export function normalizeKeystroke(keystroke) {
  if (!keystroke || typeof keystroke !== 'object') return null;
  const keys = (Array.isArray(keystroke.keys) ? keystroke.keys : [])
    .filter((k) => typeof k === 'string' && k.trim())
    .slice(0, 6)
    .map((k) => k.trim().slice(0, 24));
  const display = typeof keystroke.display === 'string' && keystroke.display.trim()
    ? keystroke.display.trim().slice(0, 64)
    : keys.join(' + ');
  if (!keys.length && !display) return null;
  return { keys, display };
}

export function normalizeRegion(region) {
  const x = clamp(region?.x, 0, 1);
  const y = clamp(region?.y, 0, 1);
  const w = clamp(region?.w, 0.001, Math.max(0.001, 1 - x));
  const h = clamp(region?.h, 0.001, Math.max(0.001, 1 - y));
  const mode = REGION_MODES.includes(region?.mode) ? region.mode : 'pixelate';
  return {
    x: round(x),
    y: round(y),
    w: round(w),
    h: round(h),
    mode,
    source: region?.source === 'manual' ? 'manual' : 'auto',
    baked: Boolean(region?.baked),
    piiTypes: Array.isArray(region?.piiTypes) ? region.piiTypes.slice(0, 8) : [],
    ...(typeof region?.label === 'string' ? { label: region.label.slice(0, 120) } : {}),
  };
}

/** Convert a normalized region to a pixel rect inside a frame of w x h. */
export function regionToRect(region, width, height) {
  const r = normalizeRegion(region);
  const left = Math.floor(r.x * width);
  const top = Math.floor(r.y * height);
  const right = Math.ceil((r.x + r.w) * width);
  const bottom = Math.ceil((r.y + r.h) * height);
  return {
    left: clamp(left, 0, Math.max(0, width - 1)),
    top: clamp(top, 0, Math.max(0, height - 1)),
    width: clamp(right - left, 1, width),
    height: clamp(bottom - top, 1, height),
  };
}

/**
 * Builds a step record from a raw recorder payload.
 */
function normalizeTargetRect(nRect, rawRect, viewport) {
  if (nRect && typeof nRect === 'object' && Number(nRect.w) > 0 && Number(nRect.h) > 0) {
    const x = clamp(nRect.x, 0, 1);
    const y = clamp(nRect.y, 0, 1);
    return {
      x: round(x),
      y: round(y),
      w: round(clamp(nRect.w, 0.002, Math.max(0.002, 1 - x))),
      h: round(clamp(nRect.h, 0.002, Math.max(0.002, 1 - y))),
    };
  }
  if (!rawRect || typeof rawRect !== 'object') return null;
  const vw = Math.max(1, Number(viewport?.width) || 1280);
  const vh = Math.max(1, Number(viewport?.height) || 800);
  const rw = Number(rawRect.width) || 0;
  const rh = Number(rawRect.height) || 0;
  if (rw < 2 || rh < 2) return null;
  const left = clamp(Number(rawRect.left) || 0, 0, vw);
  const top = clamp(Number(rawRect.top) || 0, 0, vh);
  const right = clamp((Number(rawRect.left) || 0) + rw, left, vw);
  const bottom = clamp((Number(rawRect.top) || 0) + rh, top, vh);
  const w = (right - left) / vw;
  const h = (bottom - top) / vh;
  if (w < 0.002 || h < 0.002) return null;
  return { x: round(left / vw), y: round(top / vh), w: round(w), h: round(h) };
}

export function normalizeStepAudio(audio) {
  if (!audio || typeof audio !== 'object') return null;
  if (typeof audio.dataUrl !== 'string' || !audio.dataUrl.startsWith('data:audio/')) return null;
  return {
    dataUrl: audio.dataUrl,
    durationMs: clamp(Math.round(Number(audio.durationMs) || 0), 0, 60000),
    mimeType: typeof audio.mimeType === 'string' && audio.mimeType.trim() ? audio.mimeType.trim().slice(0, 64) : 'audio/webm',
  };
}

function normalizeCaptureRegionEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const x = round(clamp(raw.x, 0, 1));
  const y = round(clamp(raw.y, 0, 1));
  const w = round(clamp(raw.w, 0.002, Math.max(0.002, 1 - x)));
  const h = round(clamp(raw.h, 0.002, Math.max(0.002, 1 - y)));
  return {
    x,
    y,
    w,
    h,
    ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim().slice(0, 120) } : {}),
    ...(typeof raw.selector === 'string' && raw.selector.trim() ? { selector: raw.selector.trim().slice(0, 400) } : {}),
    ...(typeof raw.text === 'string' && raw.text.trim() ? { text: raw.text.trim().slice(0, 240) } : {}),
  };
}

export function normalizeCaptureRegionMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, val] of Object.entries(raw).slice(0, 64)) {
    const k = projectKey(key);
    const entry = normalizeCaptureRegionEntry(val);
    if (k && entry) out[k] = entry;
  }
  return out;
}

export function normalizeCaptureCropMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, val] of Object.entries(raw).slice(0, 32)) {
    const k = projectKey(key);
    const src = safeAssetSource(val?.src);
    if (!k || !src) continue;
    const x = round(clamp(val.x, 0, 1));
    const y = round(clamp(val.y, 0, 1));
    const w = round(clamp(val.w, 0.002, Math.max(0.002, 1 - x)));
    const h = round(clamp(val.h, 0.002, Math.max(0.002, 1 - y)));
    out[k] = {
      src,
      width: Math.max(2, Math.round(Number(val.width) || 2)),
      height: Math.max(2, Math.round(Number(val.height) || 2)),
      x,
      y,
      w,
      h,
      ...(typeof val.label === 'string' && val.label.trim() ? { label: val.label.trim().slice(0, 120) } : {}),
    };
  }
  return out;
}

function normalizeCaptureInteraction(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = ['click', 'hover', 'type', 'scroll'].includes(raw.kind) ? raw.kind : 'click';
  const beforeSrc = safeAssetSource(raw.beforeSrc);
  const afterSrc = safeAssetSource(raw.afterSrc);
  const nx = round(clamp(raw.point?.nx ?? raw.nx ?? (raw.nRect ? raw.nRect.x + raw.nRect.w / 2 : 0.5), 0, 1));
  const ny = round(clamp(raw.point?.ny ?? raw.ny ?? (raw.nRect ? raw.nRect.y + raw.nRect.h / 2 : 0.5), 0, 1));
  let nRect = null;
  if (raw.nRect && typeof raw.nRect === 'object') {
    const rx = round(clamp(raw.nRect.x, 0, 1));
    const ry = round(clamp(raw.nRect.y, 0, 1));
    const rw = round(clamp(raw.nRect.w, 0.002, Math.max(0.002, 1 - rx)));
    const rh = round(clamp(raw.nRect.h, 0.002, Math.max(0.002, 1 - ry)));
    nRect = { x: rx, y: ry, w: rw, h: rh };
  }
  const region = projectKey(raw.region || raw.target);
  const timestamps = Array.isArray(raw.timestamps)
    ? raw.timestamps.slice(0, 2000).map((t) => Math.max(0, Math.round(Number(t) || 0)))
    : null;
  return {
    id: projectKey(raw.id) || `act_${idx}`,
    kind,
    ...(region ? { region } : {}),
    ...(typeof raw.selector === 'string' && raw.selector.trim() ? { selector: raw.selector.trim().slice(0, 400) } : {}),
    ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim().slice(0, 120) } : {}),
    point: { nx, ny },
    ...(nRect ? { nRect } : {}),
    ...(beforeSrc ? { beforeSrc } : {}),
    ...(afterSrc ? { afterSrc } : {}),
    ...(typeof raw.typedText === 'string' && raw.typedText ? { typedText: raw.typedText.slice(0, 2000) } : {}),
    ...(Number.isFinite(Number(raw.charDelayMs)) ? { charDelayMs: Math.round(clamp(raw.charDelayMs, 12, 200)) } : {}),
    ...(timestamps?.length ? { timestamps } : {}),
  };
}

export function normalizeCaptureInteractions(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 16).map((item, idx) => normalizeCaptureInteraction(item, idx)).filter(Boolean);
}

const VALID_SFX_KINDS = new Set(['click', 'typing', 'whoosh', 'soft-whoosh', 'subtle-pop', 'bloom', 'glide', 'harp', 'hatRoll', 'glitch', 'impact', 'softImpact', 'swell']);

export function normalizeSfxTriggers(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 64).map((raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const kind = VALID_SFX_KINDS.has(raw.kind) ? raw.kind : 'click';
    const hasAt = Number.isFinite(Number(raw.atMs));
    const cue = typeof raw.cue === 'string' && raw.cue.trim() ? raw.cue.trim().slice(0, 80) : '';
    if (!hasAt && !cue) return null;
    return {
      kind,
      ...(hasAt ? { atMs: Math.max(0, Math.round(Number(raw.atMs))) } : {}),
      ...(cue ? { cue } : {}),
      ...(Number.isFinite(Number(raw.volume)) ? { volume: round(clamp(raw.volume, 0, 1), 3) } : {}),
    };
  }).filter(Boolean);
}

export function normalizeWebCapture(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const src = safeAssetSource(raw.src);
  const afterSrc = safeAssetSource(raw.afterSrc);
  const clipSrc = safeAssetSource(raw.clipSrc);
  const regions = normalizeCaptureRegionMap(raw.regions);
  const crops = normalizeCaptureCropMap(raw.crops);
  const interactions = normalizeCaptureInteractions(raw.interactions);
  if (!src && !afterSrc && !clipSrc && !Object.keys(crops).length && !interactions.length) return null;
  const id = projectKey(raw.id) || createId('cap');
  const kind = ['web-page', 'web-clip', 'element-crop'].includes(raw.kind)
    ? raw.kind
    : (clipSrc && !src ? 'web-clip' : 'web-page');
  const vw = Math.max(2, Math.round(Number(raw.viewport?.width || raw.width) || 1440));
  const vh = Math.max(2, Math.round(Number(raw.viewport?.height || raw.height) || 810));
  return {
    id,
    kind,
    pageUrl: typeof raw.pageUrl === 'string' ? raw.pageUrl.slice(0, 500) : '',
    title: typeof raw.title === 'string' ? raw.title.slice(0, 240) : '',
    label: typeof raw.label === 'string' ? raw.label.slice(0, 240) : '',
    ...(src ? { src } : {}),
    ...(afterSrc ? { afterSrc } : {}),
    width: Math.max(2, Math.round(Number(raw.width) || vw)),
    height: Math.max(2, Math.round(Number(raw.height) || vh)),
    viewport: { width: vw, height: vh },
    devicePixelRatio: clamp(raw.devicePixelRatio ?? 2, 0.5, 4),
    colorScheme: ['dark', 'light', 'no-preference'].includes(raw.colorScheme) ? raw.colorScheme : 'no-preference',
    privacyMode: raw.privacyMode === 'public-site' ? 'public-site' : 'authenticated',
    regions,
    crops,
    ...(interactions.length ? { interactions } : {}),
    ...(clipSrc ? { clipSrc } : {}),
    ...(Number.isFinite(Number(raw.clipDurationMs)) && Number(raw.clipDurationMs) > 0 ? { clipDurationMs: Math.round(clamp(raw.clipDurationMs, 100, 600000)) } : {}),
    ...(typeof raw.sha256 === 'string' && /^sha256:[a-f0-9]{64}$/i.test(raw.sha256) ? { sha256: raw.sha256.toLowerCase() } : {}),
    capturedAt: timestampMs(raw.capturedAt) || Date.now(),
  };
}

export function createStep(input = {}) {
  const id = input.id || createId('step');
  const viewport = {
    width: Math.max(1, Math.round(Number(input.viewport?.width) || 1280)),
    height: Math.max(1, Math.round(Number(input.viewport?.height) || 800)),
  };
  const point =
    Number.isFinite(input.nx) && Number.isFinite(input.ny)
      ? { x: round(clamp(input.nx, 0, 1)), y: round(clamp(input.ny, 0, 1)) }
      : normalizePoint(input.x ?? viewport.width / 2, input.y ?? viewport.height / 2, viewport);

  const kind = typeof input.kind === 'string' && input.kind ? input.kind.slice(0, 32) : 'click';
  const rect = input.rect && typeof input.rect === 'object' ? normalizeRectInput(input.rect) : null;
  const zoomEnabled = input.zoomEnabled === false || kind === 'result' ? false : true;
  const rawScale = input.scale ?? (zoomEnabled ? 1.55 : 1);
  const typing = normalizeInputPayload(input.input);
  const targetRect = normalizeTargetRect(input.nRect, rect, viewport);
  const regions = Array.isArray(input.regions) ? input.regions.map(normalizeRegion) : [];
  if (typing?.masked && targetRect && !regions.some((region) => region.piiTypes.includes('sensitive_input'))) {
    regions.push(normalizeRegion({ ...targetRect, mode: 'solid', source: 'auto', label: 'Protected input', piiTypes: ['sensitive_input'] }));
  }

  return {
    id,
    originId: projectKey(input.originId) || projectKey(id) || createId('step'),
    source: input.source === 'desktop' || input.source === 'browser' ? input.source
      : input.desktop ? 'desktop' : input.pageUrl ? 'browser' : null,
    kind,
    label: typeof input.label === 'string' ? input.label.slice(0, 240) : '',
    note: typeof input.note === 'string' ? input.note.slice(0, 600) : '',
    calloutTitle: typeof input.calloutTitle === 'string' ? input.calloutTitle.slice(0, 120) : '',
    calloutBody: typeof input.calloutBody === 'string' ? input.calloutBody.slice(0, 360) : '',
    spotlight: input.spotlight !== false,
    highlightEnabled: input.highlightEnabled !== false,
    selector: typeof input.selector === 'string' ? input.selector.slice(0, 400) : '',
    pageUrl: typeof input.pageUrl === 'string' ? input.pageUrl.slice(0, 500) : '',
    nx: point.x,
    ny: point.y,
    x: round(input.x ?? point.x * viewport.width, 2),
    y: round(input.y ?? point.y * viewport.height, 2),
    viewport,
    devicePixelRatio: clamp(input.devicePixelRatio ?? 1, 0.5, 4),
    rect,
    nRect: targetRect,
    scroll: {
      x: Math.max(0, Number(input.scroll?.x) || 0),
      y: Math.max(0, Number(input.scroll?.y) || 0),
    },
    zoomEnabled,
    scale: clamp(rawScale, 1, 2.6),
    timestamp: Number(input.timestamp) || Date.now(),
    durationMs: clamp(input.durationMs ?? 900, 200, 6000),
    holdMs: Number.isFinite(Number(input.holdMs)) && Number(input.holdMs) > 0 ? clamp(input.holdMs, 400, 3600000) : null,
    frameId: input.frameId || null,
    afterFrameId: input.afterFrameId || null,
    captureMutationId: projectKey(input.captureMutationId),
    frame: input.frame && typeof input.frame === 'object' ? {
      before: safeAssetSource(input.frame.before), after: safeAssetSource(input.frame.after),
    } : null,
    input: typing,
    captureStatus: ['ready', 'missing', 'disabled'].includes(input.captureStatus) ? input.captureStatus : (input.frameId ? 'ready' : null),
    captureError: typeof input.captureError === 'string' ? input.captureError.slice(0, 240) : '',
    piiTypes: Array.isArray(input.piiTypes) ? input.piiTypes.slice(0, 8) : [],
    regions,
    desktop: normalizeDesktopMeta(input.desktop),
    keystroke: normalizeKeystroke(input.keystroke),
    annotations: Array.isArray(input.annotations) ? input.annotations.map(normalizeAnnotation) : [],
    audio: normalizeStepAudio(input.audio),
    ocrStatus: OCR_STATUSES.includes(input.ocrStatus) ? input.ocrStatus : 'skipped',
    ...(input.semanticRegions && Object.keys(input.semanticRegions).length ? { semanticRegions: normalizeCaptureRegionMap(input.semanticRegions) } : {}),
  };
}

function normalizeRectInput(rect) {
  return {
    left: round(Number(rect.left) || 0, 2),
    top: round(Number(rect.top) || 0, 2),
    width: round(Math.max(0, Number(rect.width) || 0), 2),
    height: round(Math.max(0, Number(rect.height) || 0), 2),
  };
}

/**
 * Builds a full session record. `frames` is never stored on the session row in
 * IndexedDB (frames live in their own object store) but may be attached in
 * memory by the Studio and the exporter.
 */
export function normalizeReviewNote(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 500) : '';
  if (!text) return null;
  let rect = null;
  if (raw.rect && typeof raw.rect === 'object' && Number(raw.rect.w) > 0 && Number(raw.rect.h) > 0) {
    const x = clamp(raw.rect.x ?? 0, 0, 0.995);
    const y = clamp(raw.rect.y ?? 0, 0, 0.995);
    rect = {
      x: round(x),
      y: round(y),
      w: round(clamp(raw.rect.w, 0.005, Math.max(0.005, 1 - x))),
      h: round(clamp(raw.rect.h, 0.005, Math.max(0.005, 1 - y))),
    };
  }
  const status = raw.status === 'resolved' ? 'resolved' : 'open';
  const createdAt = timestampMs(raw.createdAt) || Date.now();
  return {
    id: projectKey(raw.id) || createId('note'),
    sceneId: projectKey(raw.sceneId),
    timeMs: Math.max(0, Math.round(Number(raw.timeMs) || 0)),
    rect,
    author: ['human', 'critic', 'agent'].includes(raw.author) ? raw.author : 'human',
    text,
    status,
    createdAt,
    resolvedAt: status === 'resolved' ? (timestampMs(raw.resolvedAt) || createdAt) : null,
  };
}

export function normalizeReviewNotes(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 200).map(normalizeReviewNote).filter(Boolean);
}

export function normalizeSpeedRamps(raw) {
  if (!Array.isArray(raw)) return [];
  const parsed = raw
    .filter((r) => r && Number.isFinite(Number(r.startMs)) && Number.isFinite(Number(r.endMs)) && Number(r.endMs) > Number(r.startMs))
    .map((r) => ({
      id: projectKey(r.id) || createId('ramp'),
      startMs: Math.max(0, Math.round(Number(r.startMs))),
      endMs: Math.round(Number(r.endMs)),
      rate: round(clamp(r.rate ?? 2, 0.25, 8), 2),
      ...(typeof r.reason === 'string' && r.reason.trim() ? { reason: r.reason.trim().slice(0, 64) } : {}),
    }))
    .sort((a, b) => a.startMs - b.startMs);
  const out = [];
  for (const item of parsed) {
    const prev = out.at(-1);
    const startMs = prev ? Math.max(prev.endMs, item.startMs) : item.startMs;
    if (item.endMs > startMs) out.push({ ...item, startMs });
    if (out.length >= 120) break;
  }
  return out;
}

export function createSession(input = {}) {
  const now = Date.now();
  const id = input.id || projectKey(input.projectId) || createId('session');
  const rawSteps = Array.isArray(input.steps) ? input.steps
    : (input.tracks?.visual || []).filter((scene) => scene?.type === 'capture-step').map(captureSceneToStep);
  const steps = rawSteps.slice(0, MAX_STEPS).map(createStep);
  const session = {
    id,
    schema: SESSION_SCHEMA_VERSION,
    schemaVersion: SESSION_SCHEMA_VERSION,
    revision: Math.max(0, Math.trunc(Number(input.revision) || 0)),
    updatedBy: typeof input.updatedBy === 'string' ? input.updatedBy.slice(0, 120) : 'local',
    title: typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : 'Untitled Demo',
    description: typeof input.description === 'string' ? input.description.slice(0, 500) : '',
    siteUrl: typeof input.siteUrl === 'string' ? input.siteUrl.slice(0, 500) : '',
    motion: typeof input.motion === 'string' && input.motion ? input.motion.slice(0, 24) : 'smooth',
    stageStyle: input.stageStyle === 'bleed' ? 'bleed' : 'framed',
    director: input.director && typeof input.director === 'object' ? JSON.parse(JSON.stringify(input.director)) : null,
    workflowPreset: WORKFLOW_PRESET_IDS.includes(input.workflowPreset) ? input.workflowPreset : null,
    retakeTarget: normalizeRetakeTarget(input.retakeTarget),
    projectId: projectKey(input.projectId) || projectKey(id),
    revisionId: projectKey(input.revisionId),
    ancestors: Array.isArray(input.ancestors) ? [...new Set(input.ancestors.map(projectKey).filter(Boolean))].slice(-2048) : [],
    historyOf: projectKey(input.historyOf),
    archivedAt: Number.isFinite(Number(input.archivedAt)) && Number(input.archivedAt) > 0 ? Math.trunc(Number(input.archivedAt)) : null,
    recordingState: ['recording', 'paused', 'complete', 'interrupted'].includes(input.recordingState) ? input.recordingState : null,
    createdAt: timestampMs(input.createdAt) || now,
    updatedAt: timestampMs(input.updatedAt) || now,
    viewport: {
      width: Math.max(1, Math.round(Number(input.viewport?.width) || steps[0]?.viewport?.width || 1280)),
      height: Math.max(1, Math.round(Number(input.viewport?.height) || steps[0]?.viewport?.height || 800)),
    },
    steps,
  };
  session.canvas = normalizeCanvas(input.canvas, session.viewport);
  // Missing metadata denotes an imported v3–v5 workspace, never a new production.
  const prod = input.production;
  session.production = !prod || prod.mode === 'legacy' ? { mode: 'legacy' } : {
    mode: ['draft', 'streamlined'].includes(prod.mode) ? prod.mode : 'strict', genreId: projectKey(prod.genreId),
    gateStatus: structuredClone(prod.gateStatus || {}), artifacts: structuredClone(prod.artifacts || {}),
    stateHash: String(prod.stateHash || ''),
  };
  session.script = normalizeScript(input.script);
  session.tracks = normalizeTracks(steps, input.tracks);
  session.coverRef = safeAssetSource(input.coverRef);
  const captures = (Array.isArray(input.captures) ? input.captures : [])
    .slice(0, 120)
    .map(normalizeWebCapture)
    .filter(Boolean);
  if (captures.length) session.captures = captures;
  const brief = normalizeBrief(input.brief);
  if (Array.isArray(input.assetCredits)) {
    session.assetCredits = input.assetCredits.filter(row => row && typeof row.src === 'string' && /^sha256:[a-f0-9]{64}$/.test(row.digest)
      && typeof row.source === 'string' && typeof row.license === 'string').map(({ src, digest, source, license }) => ({ src, digest, source, license }));
  }
  if (brief) session.brief = brief;
  const reviewNotes = normalizeReviewNotes(input.reviewNotes);
  if (reviewNotes.length) session.reviewNotes = reviewNotes;
  session.compat = { v3StepsAvailable: true };
  return session;
}

function timestampMs(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : Date.parse(value) || 0;
}

/** Asset references are portable; paths outside the workspace are never accepted. */
export function safeAssetSource(value) {
  if (typeof value !== 'string' || !value) return null;
  if (/^data:(?:image\/(?:png|jpeg|webp)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+);base64,/i.test(value)) return value;
  const path = value.replaceAll('\\', '/');
  if (path.startsWith('/') || /[:\x00-\x1f]/.test(path) || path.split('/').some((part) => part === '..' || part === '.')) return null;
  return path.slice(0, 500);
}

export function normalizeCameraPolicy(raw = {}) {
  const src = raw || {};
  return {
    mode: CAMERA_MODES.includes(src.mode) ? src.mode : DEFAULT_CAMERA_POLICY.mode,
    safeZoneFraction: clamp(src.safeZoneFraction ?? 0.70, 0.3, 0.95),
    panMaxDiagonal: clamp(src.panMaxDiagonal ?? 0.35, 0.05, 1),
    maxConsecutiveZoomSteps: Math.round(clamp(src.maxConsecutiveZoomSteps ?? 4, 1, 40)),
    pullOutOnPageChange: src.pullOutOnPageChange !== false,
    defaultScale: clamp(src.defaultScale ?? 1.65, 1, 2.6),
  };
}

/** Sensitive text is removed before it can enter storage, including imported input. */
export function normalizeInputPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = typeof raw.typedText === 'string' ? raw.typedText.slice(0, 16000) : '';
  const initialText = String(raw.initialText || '').slice(0, 16000);
  const masked = raw.masked === true || detectPiiMatches(text).length > 0 || detectPiiMatches(initialText).length > 0;
  const style = raw.computedStyle || {};
  const color = (value, fallback) => typeof value === 'string' && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\)|transparent)$/i.test(value) ? value : fallback;
  return {
    renderMode: raw.renderMode === 'micro-clip' && (safeAssetSource(raw.microClip?.src) || raw.microFrames?.length) && !masked ? 'micro-clip' : 'style-typewriter',
    typedText: masked ? '•'.repeat(Math.min(16, Math.max(0, Number(raw.charCount) || [...text].length))) : text,
    initialText: masked ? '' : initialText,
    masked,
    edited: raw.edited === true,
    multiline: raw.multiline === true,
    capturedDurationMs: clamp(raw.capturedDurationMs ?? 0, 0, 300000),
    microRect: raw.microRect ? normalizeTargetRect(raw.microRect) : null,
    charCount: Math.min(16000, Math.max(0, Number(raw.charCount) || [...text].length)),
    charDelayMs: clamp(raw.charDelayMs ?? 62, 12, 400),
    jitterRatio: clamp(raw.jitterRatio ?? 0.25, 0, 0.75),
    caretColor: color(raw.caretColor, '#0f172a'),
    timestamps: (Array.isArray(raw.timestamps) ? raw.timestamps : []).slice(0, 16000).map((ms) => Math.max(0, Number(ms) || 0)),
    computedStyle: {
      fontFamily: typeof style.fontFamily === 'string' ? style.fontFamily.slice(0, 240) : 'system-ui, sans-serif',
      fontSizePx: clamp(style.fontSizePx ?? 15, 6, 120),
      fontWeight: Math.round(clamp(style.fontWeight ?? 400, 100, 900)),
      color: color(style.color, '#0f172a'), backgroundColor: color(style.backgroundColor, '#ffffff'),
      paddingPx: [0, 1, 2, 3].map((i) => clamp(style.paddingPx?.[i] ?? 8, 0, 160)),
      textAlign: ['left', 'right', 'center'].includes(style.textAlign) ? style.textAlign : 'left',
      lineHeightPx: clamp(style.lineHeightPx ?? 22, 6, 180),
    },
    microClip: !masked && safeAssetSource(raw.microClip?.src) ? {
      src: safeAssetSource(raw.microClip.src), nRect: raw.microClip.nRect ? normalizeRegion(raw.microClip.nRect) : null,
      fps: clamp(raw.microClip.fps ?? 15, 1, 60), durationMs: clamp(raw.microClip.durationMs ?? 0, 0, 300000),
    } : null,
    ...(Array.isArray(raw.microFrames) ? { microFrames: raw.microFrames.slice(0, 900).map((frame) => ({
      timeMs: Math.max(0, Number(frame.timeMs) || 0), src: safeAssetSource(frame.src), frameId: projectKey(frame.frameId),
    })).sort((a, b) => a.timeMs - b.timeMs) } : {}),
  };
}

export function normalizeBrandOverride(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const hex = (v) => (typeof v === 'string' && SAFE_HEX_COLOR_RE.test(v.trim()) ? v.trim() : null);
  const accent = hex(raw.accent);
  const secondaryAccent = hex(raw.secondaryAccent);
  const primary = hex(raw.primary);
  const surface = hex(raw.surface);
  const logoSrc = safeAssetSource(raw.logoSrc);
  const brandName = typeof raw.brandName === 'string' ? raw.brandName.trim().slice(0, 80) : '';
  const watermarkCorner = ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'none'].includes(raw.watermarkCorner)
    ? raw.watermarkCorner
    : 'top-right';
  const enabled = raw.enabled !== false && Boolean(accent || secondaryAccent || primary || surface || logoSrc || brandName);
  if (!enabled && raw.enabled === undefined) return null;
  return {
    enabled: Boolean(raw.enabled ?? enabled),
    ...(accent ? { accent } : {}),
    ...(secondaryAccent ? { secondaryAccent } : {}),
    ...(primary ? { primary } : {}),
    ...(surface ? { surface } : {}),
    ...(logoSrc ? { logoSrc } : {}),
    ...(brandName ? { brandName } : {}),
    watermarkCorner,
  };
}

export function normalizeScoreConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    enabled: raw.enabled !== false,
    preset: typeof raw.preset === 'string' && raw.preset.trim() ? raw.preset.trim().slice(0, 64) : 'auto',
    ...(typeof raw.key === 'string' && /^[A-G][#b]?m?$/i.test(raw.key.trim()) ? { key: raw.key.trim() } : {}),
    ...(Number.isFinite(Number(raw.bpm)) ? { bpm: Math.round(clamp(raw.bpm, 60, 180)) } : {}),
    intensity: round(clamp(raw.intensity ?? 0.72, 0.1, 1.0), 3),
    seed: Math.trunc(clamp(raw.seed ?? 2026, 1, 2147483647)),
    chapterArc: raw.chapterArc !== false,
    transitionSfxMode: ['musical-restrained', 'musical-full', 'legacy', 'none'].includes(raw.transitionSfxMode)
      ? raw.transitionSfxMode
      : 'musical-restrained',
    maxImpacts: Math.round(clamp(raw.maxImpacts ?? 4, 0, 16)),
    baseVolume: round(clamp(raw.baseVolume ?? 0.24, 0, 1), 3),
    duckingDb: round(clamp(raw.duckingDb ?? -14, -30, 0), 1),
  };
}

export function normalizeCanvas(raw = {}, viewport = {}) {
  const src = raw || {};
  const brandOverride = normalizeBrandOverride(src.brandOverride);
  const theme = isValidThemeId(src.theme) ? src.theme : 'obsidian-glass';
  return {
    aspectRatio: ['auto', '16:9', '9:16', '3:4', '1:1', '4:3', '1.91:1'].includes(src.aspectRatio) ? src.aspectRatio : 'auto',
    width: Math.round(clamp(src.width ?? viewport.width ?? 1920, 2, 7680)),
    height: Math.round(clamp(src.height ?? viewport.height ?? 1080, 2, 7680)),
    fps: [24, 25, 30, 50, 60].includes(Number(src.fps)) ? Number(src.fps) : 60,
    theme,
    ...(brandOverride ? { brandOverride } : {}),
  };
}

function normalizeLanguageHintList(raw) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' && raw.trim() ? [raw] : []);
  for (const item of list) {
    const code = String(item ?? '').trim().toLowerCase().slice(0, 24);
    if (code && /^[a-z]{2,8}(?:-[a-z0-9]{2,8})?$/i.test(code)) return [code];
  }
  return [];
}

function normalizeVoiceFields(raw = {}) {
  const out = {};
  const voice = typeof raw.voice === 'string' ? raw.voice.trim().slice(0, 128) : '';
  const model = typeof raw.model === 'string' ? raw.model.trim().slice(0, 128) : '';
  const rolePreset = typeof raw.rolePreset === 'string' ? raw.rolePreset.trim().slice(0, 64) : '';
  const instructions = typeof raw.instructions === 'string' ? raw.instructions.trim().slice(0, 2000) : '';
  const languageHints = normalizeLanguageHintList(raw.languageHints);
  if (voice) out.voice = voice;
  if (model) out.model = model;
  if (rolePreset) out.rolePreset = rolePreset;
  if (instructions) out.instructions = instructions;
  if (languageHints.length) out.languageHints = languageHints;
  if (raw.speed !== undefined && raw.speed !== null && Number.isFinite(Number(raw.speed))) {
    out.speed = round(clamp(Number(raw.speed), 0.5, 2), 3);
  }
  if (raw.pitch !== undefined && raw.pitch !== null && raw.pitch !== '') {
    if (typeof raw.pitch === 'string' && raw.pitch.trim()) out.pitch = raw.pitch.trim().slice(0, 24);
    else if (Number.isFinite(Number(raw.pitch))) out.pitch = round(clamp(Number(raw.pitch), 0.5, 2), 3);
  }
  if (raw.enableSsml === true) out.enableSsml = true;
  return out;
}

export function normalizeCastMember(raw = {}) {
  const id = projectKey(raw?.id) || createId('spk');
  const name = typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 64) : id;
  const color = typeof raw?.color === 'string' && SAFE_HEX_COLOR_RE.test(raw.color.trim())
    ? raw.color.trim().toLowerCase()
    : '';
  return {
    id,
    name,
    ...normalizeVoiceFields(raw),
    ...(color ? { color } : {}),
  };
}

export function normalizeScript(raw = {}) {
  const src = raw || {};
  const tele = src.teleprompter || {};
  const castMap = new Map();
  for (const member of (Array.isArray(src.cast) ? src.cast : []).slice(0, 40)) {
    if (!member || typeof member !== 'object') continue;
    const normalized = normalizeCastMember(member);
    castMap.set(normalized.id, normalized);
  }
  const cast = [...castMap.values()];
  return {
    pacingMode: src.pacingMode === 'manual' ? 'manual' : 'audio-driven',
    gapBetweenBlocksMs: clamp(src.gapBetweenBlocksMs ?? 220, 0, 5000),
    ...(cast.length ? { cast } : {}),
    teleprompter: {
      enabled: tele.enabled === true, dubbingMode: tele.dubbingMode === 'continuous' ? 'continuous' : 'scene-by-scene',
      fontSizePx: clamp(tele.fontSizePx ?? 28, 16, 72), scrollWpm: clamp(tele.scrollWpm ?? 180, 40, 450),
      mirrorText: tele.mirrorText === true, countdownSec: Math.round(clamp(tele.countdownSec ?? 3, 0, 10)),
    },
    blocks: (Array.isArray(src.blocks) ? src.blocks : []).slice(0, 400).map((block) => {
      const cloned = structuredClone(block);
      for (const field of ['speaker', 'voice', 'model', 'rolePreset', 'instructions', 'languageHints', 'speed', 'pitch', 'enableSsml']) {
        delete cloned[field];
      }
      const speaker = projectKey(block.speaker);
      const role = SCRIPT_BLOCK_ROLES.includes(block.role) ? block.role : undefined;
      const question = typeof block.question === 'string' && block.question.trim() ? block.question.trim().slice(0, 200) : '';
      const visualAnchor = typeof block.visualAnchor === 'string' && block.visualAnchor.trim() ? block.visualAnchor.trim().slice(0, 240) : '';
      const breathAfterMs = Number.isFinite(Number(block.breathAfterMs)) && Number(block.breathAfterMs) > 0
        ? Math.round(clamp(block.breathAfterMs, 0, 4000))
        : undefined;
      const designedHolds = Array.isArray(block.designedHolds)
        ? block.designedHolds
            .filter((h) => h && Number.isFinite(Number(h.startMs)) && Number.isFinite(Number(h.endMs)) && Number(h.endMs) > Number(h.startMs))
            .slice(0, 12)
            .map((h) => ({
              startMs: Math.max(0, Math.round(Number(h.startMs))),
              endMs: Math.round(Number(h.endMs)),
              ...(typeof h.reason === 'string' && h.reason.trim() ? { reason: h.reason.trim().slice(0, 120) } : {}),
            }))
        : [];
      return {
        ...cloned,
        id: projectKey(block.id) || createId('blk'),
        sceneId: projectKey(block.sceneId),
        text: String(block.text || '').slice(0, 16000),
        cueNote: String(block.cueNote || '').slice(0, 600),
        ...(role ? { role } : {}),
        ...(question ? { question } : {}),
        ...(visualAnchor ? { visualAnchor } : {}),
        ...(breathAfterMs ? { breathAfterMs } : {}),
        ...(designedHolds.length ? { designedHolds } : {}),
        ...(speaker ? { speaker } : {}),
        ...normalizeVoiceFields(block),
        dubbingStatus: ['pending', 'recorded', 'retaken'].includes(block.dubbingStatus) ? block.dubbingStatus : 'pending',
        takes: (block.takes || []).map((take) => ({ ...take, audioSrc: safeAssetSource(take.audioSrc), webcamSrc: safeAssetSource(take.webcamSrc) })),
      };
    }),
  };
}

export function captureSceneToStep(scene) {
  const target = scene.target || {};
  return {
    ...scene, ...target, id: scene.id,
    nx: target.nx ?? scene.nx, ny: target.ny ?? scene.ny, nRect: target.nRect ?? scene.nRect,
    label: scene.label ?? target.label, pageUrl: target.pageUrl ?? scene.pageUrl,
    viewport: scene.frame?.viewport ?? scene.viewport, devicePixelRatio: scene.frame?.devicePixelRatio ?? scene.devicePixelRatio,
    calloutTitle: scene.callout?.title ?? scene.calloutTitle, calloutBody: scene.callout?.body ?? scene.calloutBody,
  };
}

function normalizeSceneV4Meta(scene) {
  const out = {};
  if (GROUND_VARIANTS.includes(scene?.groundVariant)) out.groundVariant = scene.groundVariant;
  if (ENERGY_LEVELS.includes(scene?.energyLevel)) out.energyLevel = scene.energyLevel;
  if (typeof scene?.chapterId === 'string' && scene.chapterId.trim()) out.chapterId = scene.chapterId.trim().slice(0, 64);
  if (typeof scene?.chapterTitle === 'string' && scene.chapterTitle.trim()) out.chapterTitle = scene.chapterTitle.trim().slice(0, 120);
  if (Number.isFinite(Number(scene?.audioLeadMs)) && Number(scene.audioLeadMs) > 0) out.audioLeadMs = Math.round(clamp(scene.audioLeadMs, 0, 600));
  if (Number.isFinite(Number(scene?.audioTailMs)) && Number(scene.audioTailMs) > 0) out.audioTailMs = Math.round(clamp(scene.audioTailMs, 0, 600));
  return out;
}

export function stepToCaptureScene(step, previous = {}) {
  const transition = normalizeTransition(step.transition ?? previous.transition);
  const v4Meta = normalizeSceneV4Meta({ ...previous, ...step });
  return {
    ...structuredClone(previous), ...structuredClone(step), type: 'capture-step',
    ...(transition ? { transition } : {}),
    ...v4Meta,
    frame: {
      before: safeAssetSource(step.frame ? step.frame.before : previous.frame?.before),
      after: safeAssetSource(step.frame ? step.frame.after : previous.frame?.after),
      viewport: { ...step.viewport }, devicePixelRatio: step.devicePixelRatio,
    },
    target: { nx: step.nx, ny: step.ny, nRect: step.nRect, selector: step.selector, label: step.label, pageUrl: step.pageUrl },
    callout: { title: step.calloutTitle, body: step.calloutBody },
  };
}

export function normalizeCameraBlock(raw = {}) {
  const startMs = Math.max(0, Number(raw.startMs) || 0);
  const endMs = Math.max(startMs + 1, Number(raw.endMs) || startMs + 1000);
  return {
    id: projectKey(raw.id) || createId('cam'), source: raw.source === 'manual' ? 'manual' : 'auto',
    startMs, endMs, pullOutAfterMs: clamp(raw.pullOutAfterMs ?? 0, 0, 2000),
    keyframes: (raw.keyframes || []).map((frame) => ({
      timeMs: clamp(frame.timeMs ?? startMs, startMs, endMs), fx: clamp(frame.fx ?? frame.nx ?? 0.5, 0, 1),
      fy: clamp(frame.fy ?? frame.ny ?? 0.5, 0, 1), scale: clamp(frame.scale ?? 1.65, 1, 2.6),
      easing: ['smooth', 'spring', 'glide', 'snap', 'linear'].includes(frame.easing) ? frame.easing : 'smooth',
    })).sort((a, b) => a.timeMs - b.timeMs),
  };
}

/** Legacy step edits update their capture slots while retaining all other tracks. */
export function normalizeTracks(steps, raw = {}) {
  const src = raw || {};
  const original = Array.isArray(src.visual) ? src.visual : [];
  const byId = new Map(original.filter((scene) => scene?.type === 'capture-step').map((scene) => [scene.id, scene]));
  const visual = [];
  let stepIndex = 0;
  for (const scene of original) {
    if (scene?.type === 'capture-step') {
      const step = steps[stepIndex++];
      if (step) visual.push(stepToCaptureScene(step, byId.get(step.id)));
    } else if (VISUAL_SCENE_TYPES.includes(scene?.type)) {
      const transition = normalizeTransition(scene.transition);
      const v4Meta = normalizeSceneV4Meta(scene);
      const captureRefs = Array.isArray(scene.captureRefs)
        ? [...new Set(scene.captureRefs.map(projectKey).filter(Boolean))].slice(0, 32)
        : [];
      const sfxTriggers = normalizeSfxTriggers(scene.sfxTriggers);
      const speedRamps = scene.type === 'video-clip' ? normalizeSpeedRamps(scene.speedRamps) : [];
      visual.push({ ...structuredClone(scene), id: projectKey(scene.id) || createId('scn'),
        ...(scene.type === 'code-scene' ? { entry: safeAssetSource(scene.entry) } : { src: safeAssetSource(scene.src) }),
        ...(captureRefs.length ? { captureRefs } : {}),
        ...(sfxTriggers.length ? { sfxTriggers } : {}),
        ...(speedRamps.length ? { speedRamps } : {}),
        ...(transition ? { transition } : {}),
        ...v4Meta,
        durationMs: clamp(scene.durationMs ?? 4000, 1, 3600000), holdMs: 0 });
    }
  }
  while (stepIndex < steps.length) {
    const step = steps[stepIndex++];
    visual.push(stepToCaptureScene(step, byId.get(step.id)));
  }
  let clock = 0;
  for (const scene of visual) {
    scene.startMs = clock;
    clock += scene.durationMs + (scene.type === 'capture-step' ? scene.holdMs ?? 1400 : 0);
  }
  const voiceovers = structuredClone(src.audio?.voiceovers || []);
  for (const scene of visual) {
    if (scene.audio && !voiceovers.some((clip) => clip.sceneId === scene.id)) voiceovers.push({
      id: `vo_${scene.id}`, origin: 'recorded', sceneId: scene.id, src: scene.audio.dataUrl,
      startMs: scene.startMs, durationMs: scene.audio.durationMs, volume: 1,
    });
  }
  const score = normalizeScoreConfig(src.audio?.score);
  return {
    visual,
    camera: (src.camera || []).map(normalizeCameraBlock),
    webcam: structuredClone(src.webcam || []), captions: structuredClone(src.captions || []),
    audio: {
      voiceovers,
      bgm: structuredClone(src.audio?.bgm || []),
      sfx: structuredClone(src.audio?.sfx || []),
      ...(score ? { score } : {}),
    },
  };
}

export function getVisualScenes(session) {
  const steps = Array.isArray(session?.steps) ? session.steps.map(createStep)
    : (session?.tracks?.visual || []).filter((scene) => scene.type === 'capture-step').map((scene) => createStep(captureSceneToStep(scene)));
  return normalizeTracks(steps, session?.tracks).visual;
}

/** Creates a script-first project; the legacy steps projection stays available. */
export function createProject(input = {}) {
  return createSession({ ...input, steps: undefined, canvas: {
    aspectRatio: '16:9', width: 1920, height: 1080, fps: 60, ...input.canvas,
  } });
}

export function migrateSessionV3ToV4(sessionV3) {
  const source = sessionV3?.session || sessionV3 || {};
  return { ...structuredClone(source), ...createSession(source) };
}

export function normalizeRetakeTarget(input) {
  const sessionId = projectKey(input?.sessionId);
  const stepId = projectKey(input?.stepId);
  if (!sessionId || !stepId || !input.base || !Number.isFinite(Number(input.base.updatedAt))) return null;
  return { sessionId, stepId, base: { revisionId: projectKey(input.base.revisionId), updatedAt: Math.max(0, Number(input.base.updatedAt)) }, applied: input.applied === true };
}

/** Adds a step, keeping the session inside MAX_STEPS and refreshing updatedAt. */
export function addStep(session, stepInput) {
  const next = createSession(session);
  if (next.steps.length >= MAX_STEPS) {
    return { session: createSession(next), added: false, reason: 'step_limit_reached' };
  }
  next.steps.push(createStep(stepInput));
  next.updatedAt = Date.now();
  return { session: createSession(next), added: true };
}

export function updateStep(session, stepId, patch = {}) {
  const next = createSession(session);
  const index = next.steps.findIndex((s) => s.id === stepId);
  if (index === -1) return { session: createSession(next), updated: false };
  next.steps[index] = createStep({ ...next.steps[index], ...patch, id: stepId });
  next.updatedAt = Date.now();
  return { session: createSession(next), updated: true };
}

export function removeStep(session, stepId) {
  const next = createSession(session);
  const before = next.steps.length;
  next.steps = next.steps.filter((s) => s.id !== stepId);
  next.updatedAt = Date.now();
  return { session: createSession(next), removed: before !== next.steps.length };
}

export function moveStep(session, stepId, direction) {
  const next = createSession(session);
  const index = next.steps.findIndex((s) => s.id === stepId);
  const target = index + (direction === 'up' ? -1 : 1);
  if (index === -1 || target < 0 || target >= next.steps.length) {
    return { session: createSession(next), moved: false };
  }
  const [item] = next.steps.splice(index, 1);
  next.steps.splice(target, 0, item);
  next.updatedAt = Date.now();
  return { session: createSession(next), moved: true };
}

export function moveStepTo(session, fromIndex, toIndex) {
  const next = createSession(session);
  const from = Math.trunc(Number(fromIndex));
  const to = Math.trunc(Number(toIndex));
  if (from < 0 || from >= next.steps.length || to < 0 || to >= next.steps.length || from === to) {
    return { session: createSession(next), moved: false };
  }
  const [item] = next.steps.splice(from, 1);
  next.steps.splice(to, 0, item);
  next.updatedAt = Date.now();
  return { session: createSession(next), moved: true };
}

export function duplicateStep(session, stepId) {
  const next = createSession(session);
  if (next.steps.length >= MAX_STEPS) {
    return { session: createSession(next), duplicated: false, reason: 'step_limit_reached', step: null };
  }
  const index = next.steps.findIndex((s) => s.id === stepId);
  if (index === -1) return { session: createSession(next), duplicated: false, step: null };
  const source = next.steps[index];
  const copy = createStep({
    ...source,
    id: createId('step'),
    originId: null,
    label: source.label ? `${source.label} (copy)` : '',
    timestamp: Date.now(),
    regions: (source.regions || []).map((r) => ({ ...r })),
    desktop: source.desktop ? { ...source.desktop } : null,
    keystroke: source.keystroke ? { ...source.keystroke, keys: [...(source.keystroke.keys || [])] } : null,
    annotations: (source.annotations || []).map((a) => ({ ...a, id: createId('ann') })),
    audio: source.audio ? { ...source.audio } : null,
  });
  next.steps.splice(index + 1, 0, copy);
  next.updatedAt = Date.now();
  return { session: createSession(next), duplicated: true, step: copy };
}

/**
 * Inserts a new camera beat (`result` 1.0x overview pause or `pan` cursorless
 * zoom/focus) right after `afterStepId`, inheriting viewport geometry, URL,
 * desktop metadata and baked/existing redactions from the anchor step.
 */
export function insertKeyframeStep(session, afterStepId, overrides = {}) {
  const next = createSession(session);
  if (next.steps.length >= MAX_STEPS) {
    return { session: createSession(next), inserted: false, reason: 'step_limit_reached', step: null };
  }
  const idx = afterStepId ? next.steps.findIndex((s) => s.id === afterStepId) : -1;
  const anchorIdx = idx >= 0 ? idx : next.steps.length - 1;
  const anchor = anchorIdx >= 0 ? next.steps[anchorIdx] : null;
  const kind = overrides.kind === 'pan' ? 'pan' : 'result';
  const zoomEnabled = kind === 'pan';
  const created = createStep({
    viewport: anchor?.viewport,
    devicePixelRatio: anchor?.devicePixelRatio ?? 1,
    pageUrl: anchor?.pageUrl || '',
    desktop: anchor?.desktop ? { ...anchor.desktop } : null,
    regions: (anchor?.regions || []).map((r) => ({ ...r })),
    piiTypes: [...(anchor?.piiTypes || [])],
    id: createId('step'),
    originId: null,
    kind,
    zoomEnabled,
    scale: overrides.scale ?? (kind === 'pan' ? 1.4 : 1),
    nx: overrides.nx ?? anchor?.nx ?? 0.5,
    ny: overrides.ny ?? anchor?.ny ?? 0.5,
    rect: null,
    nRect: null,
    highlightEnabled: false,
    spotlight: false,
    durationMs: overrides.durationMs ?? 850,
    holdMs: overrides.holdMs ?? 1600,
    label: typeof overrides.label === 'string' ? overrides.label : '',
    timestamp: Date.now(),
  });
  const insertAt = anchorIdx >= 0 ? anchorIdx + 1 : next.steps.length;
  next.steps.splice(insertAt, 0, created);
  next.updatedAt = Date.now();
  return { session: createSession(next), inserted: true, step: created };
}

export function addRegion(session, stepId, region) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step) return { session: createSession(next), added: false };
  step.regions.push(normalizeRegion(region));
  next.updatedAt = Date.now();
  return { session: createSession(next), added: true };
}

export function updateRegion(session, stepId, regionIndex, patch = {}) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step || regionIndex < 0 || regionIndex >= step.regions.length) {
    return { session: createSession(next), updated: false };
  }
  step.regions[regionIndex] = normalizeRegion({ ...step.regions[regionIndex], ...patch });
  next.updatedAt = Date.now();
  return { session: createSession(next), updated: true };
}

export function removeRegion(session, stepId, regionIndex) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step || regionIndex < 0 || regionIndex >= step.regions.length) {
    return { session: createSession(next), removed: false };
  }
  step.regions.splice(regionIndex, 1);
  next.updatedAt = Date.now();
  return { session: createSession(next), removed: true };
}

function regionIoU(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const areaA = Math.max(1e-9, a.w * a.h);
  const areaB = Math.max(1e-9, b.w * b.h);
  return {
    iou: inter / Math.max(1e-9, areaA + areaB - inter),
    coverageOfA: inter / areaA,
  };
}

function urlOriginKey(rawUrl) {
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!text) return '';
  try {
    return new URL(text).origin;
  } catch {
    return text.split(/[?#]/)[0];
  }
}

function stepsSharePageContext(a, b) {
  const aw = Number(a?.viewport?.width);
  const ah = Number(a?.viewport?.height);
  const bw = Number(b?.viewport?.width);
  const bh = Number(b?.viewport?.height);
  if (aw > 0 && ah > 0 && bw > 0 && bh > 0) {
    if (Math.abs((aw / ah) - (bw / bh)) > 0.12) return false;
  }
  const origA = urlOriginKey(a?.pageUrl);
  const origB = urlOriginKey(b?.pageUrl);
  if (origA || origB) return Boolean(origA && origB && origA === origB);

  const appA = typeof a?.desktop?.appName === 'string' ? a.desktop.appName.trim().toLowerCase() : '';
  const appB = typeof b?.desktop?.appName === 'string' ? b.desktop.appName.trim().toLowerCase() : '';
  if (appA || appB) return Boolean(appA && appB && appA === appB);

  return true;
}

/**
 * Copies redaction masks from `sourceStepId` onto other steps in `session`
 * (optionally constrained to steps from the same site/app viewport), skipping
 * targets that already have strong overlap (`IoU >= iouThreshold` or 90% coverage).
 */
export function syncRegionsAcrossSteps(session, sourceStepId, options = {}) {
  const next = createSession(session);
  const sourceStep = next.steps.find((s) => s.id === sourceStepId);
  if (!sourceStep || next.steps.length < 2) {
    return { session: createSession(next), stepsUpdated: 0, regionsAdded: 0, updatedStepIds: [] };
  }

  let sourceRegions;
  if (Number.isInteger(options.regionIndex) && options.regionIndex >= 0 && options.regionIndex < sourceStep.regions.length) {
    sourceRegions = [sourceStep.regions[options.regionIndex]];
  } else if (options.includeBaked === false) {
    sourceRegions = sourceStep.regions.filter((r) => !r.baked);
  } else {
    sourceRegions = [...sourceStep.regions];
  }

  if (!sourceRegions.length) {
    return { session: createSession(next), stepsUpdated: 0, regionsAdded: 0, updatedStepIds: [] };
  }

  const scope = options.scope === 'matching-page' ? 'matching-page' : 'all';
  const iouThreshold = Number.isFinite(Number(options.iouThreshold))
    ? clamp(options.iouThreshold, 0.2, 0.99)
    : 0.65;

  let regionsAdded = 0;
  const updatedStepIds = [];

  for (const target of next.steps) {
    if (target.id === sourceStep.id) continue;
    if (scope === 'matching-page' && !stepsSharePageContext(sourceStep, target)) continue;

    let addedToStep = false;
    for (const src of sourceRegions) {
      const covered = target.regions.some((existing) => {
        const { iou, coverageOfA } = regionIoU(src, existing);
        return iou >= iouThreshold || coverageOfA >= 0.9;
      });
      if (covered) continue;

      target.regions.push(normalizeRegion({ ...src, source: 'manual', baked: false }));
      regionsAdded += 1;
      addedToStep = true;
    }
    if (addedToStep) updatedStepIds.push(target.id);
  }

  if (regionsAdded > 0) next.updatedAt = Date.now();
  return { session: createSession(next), stepsUpdated: updatedStepIds.length, regionsAdded, updatedStepIds };
}

export function countRegions(session) {
  return (session?.steps || []).reduce((sum, step) => sum + (step.regions?.length || 0), 0);
}

/** Appends a normalized annotation to the target step. */
export function addAnnotation(session, stepId, annotation) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step) return { session: createSession(next), added: false, annotation: null };
  const normalized = normalizeAnnotation(annotation);
  step.annotations.push(normalized);
  next.updatedAt = Date.now();
  return { session: createSession(next), added: true, annotation: normalized };
}

/** Updates an existing annotation by id on the target step. */
export function updateAnnotation(session, stepId, annotationId, patch = {}) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  const index = step ? step.annotations.findIndex((a) => a.id === annotationId) : -1;
  if (!step || index === -1) return { session: createSession(next), updated: false };
  step.annotations[index] = normalizeAnnotation({ ...step.annotations[index], ...patch, id: annotationId });
  next.updatedAt = Date.now();
  return { session: createSession(next), updated: true };
}

/** Removes an annotation by id from the target step. */
export function removeAnnotation(session, stepId, annotationId) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step) return { session: createSession(next), removed: false };
  const before = step.annotations.length;
  step.annotations = step.annotations.filter((a) => a.id !== annotationId);
  next.updatedAt = Date.now();
  return { session: createSession(next), removed: before !== step.annotations.length };
}

/**
 * Reconciles a step's normalized coordinates with the *actual* captured frame.
 *
 * `window.innerHeight` and the area `captureVisibleTab` returns are not always the
 * same size (scrollbars, browser-chrome rounding, DPR rounding), which shifts every
 * hotspot and every blur region vertically by a few dozen pixels.
 *
 * The frame is ground truth, but it does not advertise its scale factor and
 * `devicePixelRatio` is unreliable under OS-level scaling. The horizontal axis has
 * no chrome to eat into it, so we derive the scale from it:
 *
 *   scale      = frameWidth / viewportWidth
 *   cssHeight  = frameHeight / scale        ← how much of the page was captured
 *   ny         *= viewportHeight / cssHeight
 *
 * At DPR 1.5 (frame 1800x1200 for a 1200x800 viewport) the scale is exactly 1.5 and
 * cssHeight is 800 — nothing changes. At DPR 2 with a 16 px difference the ratio is
 * 800/784 and the click lands where the user actually clicked.
 *
 * @param {object} step        step record with x/y and regions
 * @param {{width:number,height:number}} frameSize  captured bitmap size in device px
 * @returns {object} a corrected copy of the step (same object identity if nothing changed)
 */
/**
 * Reconciles normalized regions recorded against `reportedViewport` to the actual
 * captured bitmap size so capture-time redaction lands on the exact pixels.
 */
export function reconcileRegionsToFrame(regions, reportedViewport, frameSize) {
  const list = Array.isArray(regions) ? regions : [];
  if (!list.length) return [];
  const reportedW = Math.max(1, Number(reportedViewport?.width) || 0);
  const reportedH = Math.max(1, Number(reportedViewport?.height) || 0);
  const frameW = Number(frameSize?.width) || 0;
  const frameH = Number(frameSize?.height) || 0;
  if (!frameW || !frameH || !reportedW || !reportedH) return list.map(normalizeRegion);

  const scale = frameW / reportedW;
  const capturedCssH = frameH / scale;
  const ratio = reportedH / capturedCssH;
  if (Math.abs(ratio - 1) < 0.005) return list.map(normalizeRegion);

  return list.map((region) => {
    const y = clamp(region.y * ratio, 0, 1);
    return normalizeRegion({
      ...region,
      y,
      h: clamp(region.h * ratio, 0.001, Math.max(0.001, 1 - y)),
    });
  });
}

export function reconcileStepToFrame(step, frameSize) {
  const reportedW = Math.max(1, Number(step?.viewport?.width) || 0);
  const reportedH = Math.max(1, Number(step?.viewport?.height) || 0);
  const frameW = Number(frameSize?.width) || 0;
  const frameH = Number(frameSize?.height) || 0;
  if (!frameW || !frameH || !reportedW || !reportedH) return step;

  const scale = frameW / reportedW;
  const capturedCssH = frameH / scale;
  const ratio = reportedH / capturedCssH;

  // Ignore sub-percent noise: rounding is not worth a rescale.
  if (Math.abs(ratio - 1) < 0.005) return step;

  const ny = round(clamp((Number(step.y) || 0) / capturedCssH, 0, 1));
  const regions = reconcileRegionsToFrame(step.regions || [], step.viewport, frameSize);
  let nRect = step.nRect || null;
  if (nRect) {
    const ry = clamp(nRect.y * ratio, 0, 1);
    nRect = {
      x: nRect.x,
      y: round(ry),
      w: nRect.w,
      h: round(clamp(nRect.h * ratio, 0.002, Math.max(0.002, 1 - ry))),
    };
  }

  return {
    ...step,
    nx: round(clamp((Number(step.x) || 0) / reportedW, 0, 1)),
    ny,
    nRect,
    regions,
    viewport: { width: Math.round(reportedW), height: round(capturedCssH, 2) },
  };
}

/**
 * Cheap title heuristic used when a recording stops: prefer the page title,
 * otherwise fall back to the first captured label.
 */
export function guessTitle({ pageTitle, siteUrl, steps } = {}) {
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const title = clean(pageTitle);
  if (title) return title.slice(0, 100);
  try {
    if (siteUrl) return `${new URL(siteUrl).hostname} demo`;
  } catch {
    /* ignore malformed URLs */
  }
  const firstLabel = clean(steps?.[0]?.label);
  if (firstLabel) return firstLabel.slice(0, 100);
  return 'Untitled Demo';
}
