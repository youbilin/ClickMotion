/**
 * V4-4/V4-5 CVCap Public Media Reference & Observation Record Subset.
 * Allows both native `.cvcap` packages and plain `.mp4` videos to share
 * a common identity, time-base, capability, and observation contract
 * without modifying `clickvideo.cvcap/1` or fabricating events for MP4s.
 */

export const MEDIA_REF_SCHEMA = 'clickvideo.media-ref/1';
export const VALID_MEDIA_KINDS = Object.freeze(['cvcap', 'mp4', 'image']);
export const VALID_OBSERVATION_SOURCES = Object.freeze([
  'recorded-event',
  'visual-change',
  'transcript',
  'ocr',
  'model-inference',
  'user-marker',
]);

export function createMediaRef({
  assetId,
  kind,
  digest,
  relativePath = null,
  width,
  height,
  durationMs,
  timeBase = '1/1000',
  capabilities = {},
} = {}) {
  const isCvcap = kind === 'cvcap';
  return {
    schema: MEDIA_REF_SCHEMA,
    assetId: String(assetId || ''),
    kind,
    digest: String(digest || ''),
    relativePath: relativePath ? String(relativePath) : null,
    width: Math.max(0, Math.round(Number(width) || 0)),
    height: Math.max(0, Math.round(Number(height) || 0)),
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
    timeBase: String(timeBase || '1/1000'),
    capabilities: {
      hasEvents: isCvcap ? Boolean(capabilities.hasEvents ?? true) : false,
      hasAudio: Boolean(capabilities.hasAudio ?? false),
      hasTracks: isCvcap ? Boolean(capabilities.hasTracks ?? true) : false,
    },
  };
}

export function validateMediaRef(ref) {
  const errors = [];
  if (!ref || typeof ref !== 'object') {
    return { ok: false, errors: ['MediaRef must be an object'] };
  }
  if (ref.schema !== MEDIA_REF_SCHEMA) errors.push(`Invalid schema: ${ref.schema}`);
  if (!ref.assetId || typeof ref.assetId !== 'string') errors.push('Missing assetId');
  if (!VALID_MEDIA_KINDS.includes(ref.kind)) errors.push(`Invalid media kind: ${ref.kind}`);
  if (!ref.digest || typeof ref.digest !== 'string') errors.push('Missing content digest');
  if (!Number.isFinite(ref.durationMs) || ref.durationMs < 0) errors.push('Invalid durationMs');
  if (ref.kind === 'mp4' && ref.capabilities?.hasEvents === true) {
    errors.push('Plain MP4 mediaRef must not fabricate recorded input events (hasEvents must be false)');
  }
  return { ok: errors.length === 0, errors };
}

export function createObservationRecord({
  observationId,
  assetId,
  assetDigest,
  sourceRangeMs,
  source = 'visual-change',
  region = null,
  confidence = null,
  privacyScope = 'local-only',
} = {}) {
  if (!VALID_OBSERVATION_SOURCES.includes(source)) {
    throw new Error(`Invalid observation source: ${source}`);
  }
  const [startMs, endMs] = Array.isArray(sourceRangeMs) ? sourceRangeMs : [0, 0];
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs < startMs) {
    throw new Error(`Invalid observation sourceRangeMs: [${startMs}, ${endMs}]`);
  }
  return {
    observationId: String(observationId || ''),
    assetId: String(assetId || ''),
    assetDigest: String(assetDigest || ''),
    sourceRangeMs: [Math.round(startMs), Math.round(endMs)],
    source,
    region: region ? { ...region } : null,
    confidence: confidence === null ? null : Number(confidence),
    privacyScope: String(privacyScope || 'local-only'),
  };
}
