import {
  ASPECT_RATIOS,
  CAPTION_STYLES,
  CAPTURE_MODES,
  CURSOR_SHAPES,
  CVCAP_SCHEMA,
  DEFAULT_KEYFRAME_INTERVAL_MS,
  DEFAULT_TILE_SIZE,
  EDIT_SCHEMA,
  ENCODINGS,
  EVENT_KINDS,
  SHOTLIST_SCHEMA,
  SHOT_STATUSES,
} from './constants.js';

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isFinitePositive(n) {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isFiniteNonNeg(n) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

export function defaultEditRecipe() {
  return {
    schema: EDIT_SCHEMA,
    aspectRatio: '16:9',
    frame: {
      background: { type: 'gradient', from: '#161B26', to: '#0B0D12' },
      padding: 48,
      radius: 16,
      shadow: 0.65,
    },
    cursor: {
      scale: 1.15,
      smoothing: 0.82,
      hideWhenIdleMs: 2200,
      clickRipple: true,
    },
    zooms: [],
    speedRamps: [],
    cuts: [],
    redactions: [],
    captions: {
      style: 'editorial-serif',
      cues: [],
    },
    audio: {
      micVolume: 1.0,
      systemVolume: 0.75,
    },
  };
}

export function normalizeEditRecipe(raw) {
  const base = defaultEditRecipe();
  if (!isPlainObject(raw)) return base;
  const aspectRatio = ASPECT_RATIOS.includes(raw.aspectRatio) ? raw.aspectRatio : base.aspectRatio;

  const rawFrame = isPlainObject(raw.frame) ? raw.frame : {};
  const rawBg = isPlainObject(rawFrame.background) ? rawFrame.background : base.frame.background;
  const bgType = rawBg.type === 'solid' || rawBg.type === 'gradient' ? rawBg.type : 'gradient';
  const background = bgType === 'solid'
    ? { type: 'solid', color: typeof rawBg.color === 'string' && rawBg.color ? rawBg.color : (rawBg.from || '#13151A') }
    : {
        type: 'gradient',
        from: typeof rawBg.from === 'string' && rawBg.from ? rawBg.from : base.frame.background.from,
        to: typeof rawBg.to === 'string' && rawBg.to ? rawBg.to : base.frame.background.to,
      };

  const rawCursor = isPlainObject(raw.cursor) ? raw.cursor : {};
  const rawCaptions = isPlainObject(raw.captions) ? raw.captions : {};
  const rawAudio = isPlainObject(raw.audio) ? raw.audio : {};

  return {
    schema: EDIT_SCHEMA,
    aspectRatio,
    ...(typeof raw.themeId === 'string' && { themeId: raw.themeId }),
    ...(isPlainObject(raw.cameraPhysics) && { cameraPhysics: { ...raw.cameraPhysics } }),
    ...(isPlainObject(raw.keystrokeHud) && { keystrokeHud: { ...raw.keystrokeHud } }),
    ...(isPlainObject(raw.cameraPip) && { cameraPip: normalizeCameraPip(raw.cameraPip) }),
    frame: {
      background,
      padding: Number.isFinite(Number(rawFrame.padding)) ? Math.max(0, Math.min(180, Number(rawFrame.padding))) : base.frame.padding,
      radius: Number.isFinite(Number(rawFrame.radius)) ? Math.max(0, Math.min(48, Number(rawFrame.radius))) : base.frame.radius,
      shadow: Number.isFinite(Number(rawFrame.shadow)) ? Math.max(0, Math.min(1, Number(rawFrame.shadow))) : base.frame.shadow,
    },
    cursor: {
      ...(Number.isFinite(rawCursor.springOmega) && { springOmega: rawCursor.springOmega }),
      ...(Number.isFinite(rawCursor.springZeta) && { springZeta: rawCursor.springZeta }),
      ...(typeof rawCursor.velocityTilt === 'boolean' && { velocityTilt: rawCursor.velocityTilt }),
      scale: Number.isFinite(Number(rawCursor.scale)) ? Math.max(0.5, Math.min(2.5, Number(rawCursor.scale))) : base.cursor.scale,
      smoothing: Number.isFinite(Number(rawCursor.smoothing)) ? Math.max(0, Math.min(1, Number(rawCursor.smoothing))) : base.cursor.smoothing,
      hideWhenIdleMs: Number.isFinite(Number(rawCursor.hideWhenIdleMs)) ? Math.max(0, Math.min(15000, Number(rawCursor.hideWhenIdleMs))) : base.cursor.hideWhenIdleMs,
      clickRipple: rawCursor.clickRipple !== undefined ? Boolean(rawCursor.clickRipple) : base.cursor.clickRipple,
    },
    zooms: Array.isArray(raw.zooms)
      ? raw.zooms
          .filter(isPlainObject)
          .map((z, idx) => ({
            id: typeof z.id === 'string' && z.id ? z.id : `z${idx + 1}`,
            startMs: Math.max(0, Math.round(Number(z.startMs) || 0)),
            endMs: Math.max(0, Math.round(Number(z.endMs) || 0)),
            fx: Math.max(0, Math.min(1, Number.isFinite(Number(z.fx)) ? Number(z.fx) : 0.5)),
            fy: Math.max(0, Math.min(1, Number.isFinite(Number(z.fy)) ? Number(z.fy) : 0.5)),
            scale: Math.max(1.0, Math.min(3.0, Number(z.scale) || 1.6)),
            source: z.source === 'manual' ? 'manual' : 'auto',
            ...(z.locked === true && { locked: true }),
            ...(Array.isArray(z.focusPoints) && {
              focusPoints: z.focusPoints.filter((p) => isPlainObject(p) && isFiniteNonNeg(p.t)
                && Number.isFinite(p.fx) && Number.isFinite(p.fy))
                .map((p) => ({ t: Math.round(p.t), fx: Math.max(0, Math.min(1, p.fx)), fy: Math.max(0, Math.min(1, p.fy)) }))
                .sort((a, b) => a.t - b.t),
            }),
          }))
          .filter((z) => z.endMs > z.startMs)
      : [],
    ...(Array.isArray(raw.suppressedZoomRanges) && {
      suppressedZoomRanges: raw.suppressedZoomRanges
        .filter((r) => isPlainObject(r) && isFiniteNonNeg(r.startMs) && isFiniteNonNeg(r.endMs))
        .map((r) => ({ startMs: Math.round(Number(r.startMs)), endMs: Math.round(Number(r.endMs)) }))
        .filter((r) => r.endMs > r.startMs),
    }),
    speedRamps: Array.isArray(raw.speedRamps)
      ? raw.speedRamps
          .filter(isPlainObject)
          .map((s, idx) => ({
            id: typeof s.id === 'string' && s.id ? s.id : `sr${idx + 1}`,
            startMs: Math.max(0, Math.round(Number(s.startMs) || 0)),
            endMs: Math.max(0, Math.round(Number(s.endMs) || 0)),
            rate: Math.max(0.25, Math.min(8.0, Number(s.rate) || 2.0)),
          }))
          .filter((s) => s.endMs > s.startMs)
      : [],
    cuts: Array.isArray(raw.cuts)
      ? raw.cuts
          .filter(isPlainObject)
          .map((c, idx) => ({
            id: typeof c.id === 'string' && c.id ? c.id : `cut${idx + 1}`,
            startMs: Math.max(0, Math.round(Number(c.startMs) || 0)),
            endMs: Math.max(0, Math.round(Number(c.endMs) || 0)),
            reason: typeof c.reason === 'string' && c.reason ? c.reason : 'manual',
          }))
          .filter((c) => c.endMs > c.startMs)
      : [],
    redactions: Array.isArray(raw.redactions)
      ? raw.redactions
          .filter(isPlainObject)
          .map((r, idx) => ({
            id: typeof r.id === 'string' && r.id ? r.id : `red${idx + 1}`,
            x: Math.max(0, Math.min(1, Number(r.x) || 0)),
            y: Math.max(0, Math.min(1, Number(r.y) || 0)),
            w: Math.max(0.002, Math.min(1, Number(r.w) || 0.05)),
            h: Math.max(0.002, Math.min(1, Number(r.h) || 0.05)),
            mode: ['mosaic', 'solid', 'gaussian-blur'].includes(r.mode) ? r.mode : 'blur',
            startMs: Math.max(0, Math.round(Number(r.startMs) || 0)),
            endMs: Math.max(0, Math.round(Number(r.endMs) || 0)),
          }))
      : [],
    captions: {
      style: CAPTION_STYLES.includes(rawCaptions.style) ? rawCaptions.style : base.captions.style,
      cues: Array.isArray(rawCaptions.cues) ? rawCaptions.cues : [],
    },
    audio: {
      micVolume: Number.isFinite(Number(rawAudio.micVolume)) ? Math.max(0, Math.min(2, Number(rawAudio.micVolume))) : base.audio.micVolume,
      systemVolume: Number.isFinite(Number(rawAudio.systemVolume)) ? Math.max(0, Math.min(2, Number(rawAudio.systemVolume))) : base.audio.systemVolume,
    },
  };
}

function normalizeCameraPip(pip) {
  const { backgroundMode, ...result } = pip;
  if (backgroundMode != null && (result.backgroundRemoval == null || result.backgroundRemoval === 'none')) {
    result.backgroundRemoval = backgroundMode;
  }
  return result;
}

export function validateManifest(manifest) {
  const errors = [];
  if (!isPlainObject(manifest)) {
    return { ok: false, errors: ['manifest must be a JSON object'] };
  }
  if (manifest.schema !== CVCAP_SCHEMA) {
    errors.push(`manifest.schema must equal "${CVCAP_SCHEMA}"`);
  }
  if (typeof manifest.id !== 'string' || !manifest.id.trim()) {
    errors.push('manifest.id must be a non-empty string');
  }
  if (manifest.shotId !== undefined && manifest.shotId !== null && typeof manifest.shotId !== 'string') {
    errors.push('manifest.shotId must be a string or null');
  }
  if (!isFiniteNonNeg(manifest.createdAt)) {
    errors.push('manifest.createdAt must be a non-negative timestamp');
  }
  if (!isPlainObject(manifest.source)) {
    errors.push('manifest.source must be an object');
  } else if (!CAPTURE_MODES.includes(manifest.source.mode)) {
    errors.push(`manifest.source.mode must be one of: ${CAPTURE_MODES.join(', ')}`);
  }

  if (!isPlainObject(manifest.video)) {
    errors.push('manifest.video must be an object');
  } else {
    const v = manifest.video;
    if (!isFinitePositive(v.width) || !isFinitePositive(v.height)) {
      errors.push('manifest.video.width and height must be positive numbers');
    }
    if (!isFinitePositive(v.nominalFps)) {
      errors.push('manifest.video.nominalFps must be positive');
    }
    if (!isFiniteNonNeg(v.durationMs)) {
      errors.push('manifest.video.durationMs must be non-negative');
    }
    if (!ENCODINGS.includes(v.encoding)) {
      errors.push(`manifest.video.encoding must be one of: ${ENCODINGS.join(', ')}`);
    }
    if (v.encoding !== 'mkv-ffv1') {
      if (!isFinitePositive(v.tileSize || DEFAULT_TILE_SIZE)) {
        errors.push('manifest.video.tileSize must be positive');
      }
      if (!isFinitePositive(v.keyframeIntervalMs || DEFAULT_KEYFRAME_INTERVAL_MS)) {
        errors.push('manifest.video.keyframeIntervalMs must be positive');
      }
    }
    if (!isFiniteNonNeg(v.frameCount)) {
      errors.push('manifest.video.frameCount must be a non-negative number');
    }
  }

  if (!isPlainObject(manifest.tracks)) {
    errors.push('manifest.tracks must be an object');
  } else if (manifest.video?.encoding !== 'mkv-ffv1') {
    if (typeof manifest.tracks.framesIndex !== 'string' || !manifest.tracks.framesIndex) {
      errors.push('manifest.tracks.framesIndex is required');
    }
    if (typeof manifest.tracks.screenStream !== 'string' || !manifest.tracks.screenStream) {
      errors.push('manifest.tracks.screenStream is required');
    }
  } else if (!((typeof manifest.tracks.screenMkv === 'string' && manifest.tracks.screenMkv)
    || (typeof manifest.tracks.screenStream === 'string' && manifest.tracks.screenStream))) {
    errors.push('manifest.tracks.screenMkv or screenStream is required for mkv-ffv1');
  }
  const edit = manifest.tracks?.edit;
  if (edit != null && (typeof edit !== 'string' || !edit.trim())) {
    errors.push('manifest.tracks.edit must be a non-empty path');
  }

  return { ok: errors.length === 0, errors };
}

export function validateEditRecipe(recipe) {
  const errors = [];
  if (!isPlainObject(recipe)) {
    return { ok: false, errors: ['edit.json must be a JSON object'] };
  }
  if (recipe.schema !== EDIT_SCHEMA) {
    errors.push(`edit.schema must equal "${EDIT_SCHEMA}"`);
  }
  if (!ASPECT_RATIOS.includes(recipe.aspectRatio)) {
    errors.push(`edit.aspectRatio must be one of: ${ASPECT_RATIOS.join(', ')}`);
  }
  if (!isPlainObject(recipe.frame)) errors.push('edit.frame must be an object');
  if (!isPlainObject(recipe.cursor)) errors.push('edit.cursor must be an object');
  if (!Array.isArray(recipe.zooms)) errors.push('edit.zooms must be an array');
  if (!Array.isArray(recipe.speedRamps)) errors.push('edit.speedRamps must be an array');
  // Validate before normalization can silently drop a cut or replace a mask.
  const hasTimes = (entry) => isPlainObject(entry)
    && Number.isSafeInteger(entry.startMs) && entry.startMs >= 0
    && Number.isSafeInteger(entry.endMs);
  if (!Array.isArray(recipe.cuts)) errors.push('edit.cuts must be an array');
  else if (recipe.cuts.some(c => !hasTimes(c) || c.endMs <= c.startMs)) {
    errors.push('edit.cuts contains an invalid interval');
  }
  if (!Array.isArray(recipe.redactions)) errors.push('edit.redactions must be an array');
  else if (recipe.redactions.some(r => !hasTimes(r) || r.endMs < r.startMs
      || !isFiniteNonNeg(r.x) || r.x >= 1 || !isFiniteNonNeg(r.y) || r.y >= 1
      || !isFinitePositive(r.w) || r.w > 1 || !isFinitePositive(r.h) || r.h > 1
      || !['blur', 'gaussian-blur', 'mosaic', 'solid'].includes(r.mode))) {
    errors.push('edit.redactions contains an invalid mask');
  }
  const pip = recipe.cameraPip;
  if (pip != null && (!isPlainObject(pip) || ('backgroundMode' in pip && 'backgroundRemoval' in pip))) {
    errors.push('edit.cameraPip is invalid or has conflicting background settings');
  }
  return { ok: errors.length === 0, errors };
}

export class EditRecipeError extends Error {}

/** A missing file is distinct from an empty file or JSON null. */
export function readPackageEdit(editTrack, input) {
  if (input == null && editTrack == null) return defaultEditRecipe();
  if (input == null) throw new EditRecipeError(`Missing edit.json track: ${editTrack}`);
  let recipe;
  try {
    recipe = typeof input === 'string' ? JSON.parse(input) : input;
  } catch {
    throw new EditRecipeError('Invalid edit.json: malformed JSON');
  }
  const check = validateEditRecipe(recipe);
  if (!check.ok) throw new EditRecipeError(`Invalid edit.json: ${check.errors.join('; ')}`);
  return normalizeEditRecipe(recipe);
}

export function validateCursorSample(sample) {
  const errors = [];
  if (!isPlainObject(sample)) {
    return { ok: false, errors: ['cursor sample must be an object'] };
  }
  if (!isFiniteNonNeg(sample.t)) errors.push('cursor.t must be >= 0');
  if (typeof sample.nx !== 'number' || sample.nx < 0 || sample.nx > 1) errors.push('cursor.nx must be in [0, 1]');
  if (typeof sample.ny !== 'number' || sample.ny < 0 || sample.ny > 1) errors.push('cursor.ny must be in [0, 1]');
  if (typeof sample.visible !== 'boolean') errors.push('cursor.visible must be boolean');
  if (!CURSOR_SHAPES.includes(sample.shape)) errors.push(`cursor.shape must be one of: ${CURSOR_SHAPES.join(', ')}`);
  if (typeof sample.down !== 'boolean') errors.push('cursor.down must be boolean');
  return { ok: errors.length === 0, errors };
}

export function validateEventRecord(event) {
  const errors = [];
  if (!isPlainObject(event)) {
    return { ok: false, errors: ['event record must be an object'] };
  }
  if (!isFiniteNonNeg(event.t)) errors.push('event.t must be >= 0');
  if (!EVENT_KINDS.includes(event.kind)) errors.push(`event.kind must be one of: ${EVENT_KINDS.join(', ')}`);
  if (typeof event.nx !== 'number' || event.nx < 0 || event.nx > 1) errors.push('event.nx must be in [0, 1]');
  if (typeof event.ny !== 'number' || event.ny < 0 || event.ny > 1) errors.push('event.ny must be in [0, 1]');
  if (event.target !== undefined && event.target !== null) {
    if (!isPlainObject(event.target)) {
      errors.push('event.target must be an object');
    } else if (event.target.bbox && !isPlainObject(event.target.bbox)) {
      errors.push('event.target.bbox must be an object');
    }
  }
  return { ok: errors.length === 0, errors };
}

export function validateShotlist(json) {
  const errors = [];
  if (!isPlainObject(json)) {
    return { ok: false, errors: ['shotlist must be a JSON object'] };
  }
  if (json.schema !== SHOTLIST_SCHEMA) {
    errors.push(`shotlist.schema must equal "${SHOTLIST_SCHEMA}"`);
  }
  if (typeof json.projectId !== 'string' || !json.projectId.trim()) {
    errors.push('shotlist.projectId must be a non-empty string');
  }
  if (typeof json.projectTitle !== 'string' || !json.projectTitle.trim()) {
    errors.push('shotlist.projectTitle must be a non-empty string');
  }
  if (typeof json.outputDir !== 'string' || !json.outputDir.trim()) {
    errors.push('shotlist.outputDir must be a non-empty string');
  }
  if (!Array.isArray(json.shots) || json.shots.length === 0) {
    errors.push('shotlist.shots must be a non-empty array');
    return { ok: false, errors };
  }

  const seenIds = new Set();
  for (let i = 0; i < json.shots.length; i += 1) {
    const shot = json.shots[i];
    const prefix = `shots[${i}]`;
    if (!isPlainObject(shot)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }
    if (typeof shot.shotId !== 'string' || !shot.shotId.trim()) {
      errors.push(`${prefix}.shotId must be a non-empty string`);
    } else if (seenIds.has(shot.shotId)) {
      errors.push(`${prefix}.shotId "${shot.shotId}" is duplicated`);
    } else {
      seenIds.add(shot.shotId);
    }
    if (typeof shot.title !== 'string' || !shot.title.trim()) {
      errors.push(`${prefix}.title must be a non-empty string`);
    }
    if (typeof shot.appHint !== 'string' || !shot.appHint.trim()) {
      errors.push(`${prefix}.appHint must be a non-empty string`);
    }
    if (!CAPTURE_MODES.includes(shot.captureMode)) {
      errors.push(`${prefix}.captureMode must be one of: ${CAPTURE_MODES.join(', ')}`);
    }
    if (!isFinitePositive(shot.durationTargetSec)) {
      errors.push(`${prefix}.durationTargetSec must be a positive number`);
    }
    if (!Array.isArray(shot.steps) || shot.steps.length === 0 || shot.steps.length > 6) {
      errors.push(`${prefix}.steps must contain 1-6 concise step instructions`);
    } else if (shot.steps.some((s) => typeof s !== 'string' || !s.trim())) {
      errors.push(`${prefix}.steps items must be non-empty strings`);
    }
    if (typeof shot.expectedEndState !== 'string' || !shot.expectedEndState.trim()) {
      errors.push(`${prefix}.expectedEndState must be a non-empty string`);
    }
    if (shot.teleprompter !== undefined && shot.teleprompter !== null && typeof shot.teleprompter !== 'string') {
      errors.push(`${prefix}.teleprompter must be a string if provided`);
    }
    if (!SHOT_STATUSES.includes(shot.status)) {
      errors.push(`${prefix}.status must be one of: ${SHOT_STATUSES.join(', ')}`);
    }
    if (shot.cvcapPath !== undefined && shot.cvcapPath !== null && typeof shot.cvcapPath !== 'string') {
      errors.push(`${prefix}.cvcapPath must be a string or null`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function buildShotlistDeepLink(shotlistPath) {
  if (typeof shotlistPath !== 'string' || !shotlistPath.trim()) {
    throw new Error('shotlistPath must be a non-empty string');
  }
  return `cvcap://shoot?list=${encodeURIComponent(shotlistPath.trim())}`;
}

export function parseShotlistDeepLink(url) {
  if (typeof url !== 'string' || !url.startsWith('cvcap://')) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'cvcap:' || (parsed.hostname !== 'shoot' && parsed.pathname !== '//shoot')) {
      return null;
    }
    const listPath = parsed.searchParams.get('list');
    if (!listPath || !listPath.trim()) return null;
    return { action: 'shoot', listPath: listPath.trim() };
  } catch {
    return null;
  }
}
