import { auditSpokenCraft } from './argument-spine.mjs';
import { EvidenceGateError, validateResearchEvidence } from './evidence-mining.mjs';

export const PRIMITIVES = Object.freeze([
  'cvcap-stage',
  'continuous-canvas',
  'code-magic-move',
  'terminal-trace',
  'editorial-statement',
  'benchmark-motion',
  'sequence-lane',
]);

export const CARRY_OVER_MECHANISMS = Object.freeze([
  'camera-pan',
  'zoom-dive',
  'depth-tilt-bridge',
  'token-morph',
  'trace-continuation',
  'hard-contrast-cut',
]);

/**
 * Stage 3: Visual-First Choreography — validates continuity (`carryOver`) across segments
 * and enforces spoken craft rules without mechanical 22-char chopping or G0-G8 bureaucracy.
 */
export function buildChoreographyScript({
  projectId = 'proj_motion',
  title = 'Technical Deep Dive',
  aspectRatio = '16:9',
  captionStyle = 'editorial-serif',
  research,
  spine,
  segments = [],
} = {}) {
  validateResearchEvidence(research);
  if (!spine || !spine.beats) {
    throw new EvidenceGateError('Stage 3 requires a validated Argument Spine from Stage 2.');
  }
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new EvidenceGateError('Stage 3 requires at least 1 visual segment.');
  }

  const errors = [];
  const normalizedSegments = segments.map((seg, idx) => {
    const id = String(seg.id || `seg_${String(idx + 1).padStart(2, '0')}`);
    const primitive = seg.primitive;
    if (!PRIMITIVES.includes(primitive)) {
      errors.push(`Segment ${id}: invalid primitive "${primitive}" (must be one of ${PRIMITIVES.join(', ')})`);
    }
    const durationMs = Math.max(800, Math.round(Number(seg.durationMs) || 4000));
    let carryOver = null;
    if (idx > 0) {
      const co = seg.carryOver;
      if (!co || typeof co !== 'object' || !co.fromSegmentId || !CARRY_OVER_MECHANISMS.includes(co.mechanism) || !String(co.anchor || '').trim()) {
        errors.push(
          `Segment ${id}: missing explicit carryOver ({ fromSegmentId, mechanism, anchor }) linking from previous shot`,
        );
      } else {
        carryOver = {
          fromSegmentId: String(co.fromSegmentId),
          mechanism: co.mechanism,
          anchor: String(co.anchor).trim(),
        };
        if (co.transitionMs != null) {
          if (!Number.isFinite(co.transitionMs) || co.transitionMs < 0) {
            errors.push(`Segment ${id}: carryOver.transitionMs must be a nonnegative number`);
          } else {
            carryOver.transitionMs = Math.round(co.transitionMs);
          }
        }
      }
    }

    return {
      id,
      beat: seg.beat || 'causalMechanism',
      primitive,
      sourceKind: seg.sourceKind || (primitive === 'cvcap-stage' && seg.desktopShot ? 'desktop-capture' : 'generated'),
      durationMs,
      narration: String(seg.narration || '').trim(),
      carryOver,
      desktopShot: seg.desktopShot || null,
      webCapture: seg.webCapture || null,
      props: seg.props || {},
    };
  });

  const craft = auditSpokenCraft(normalizedSegments);
  if (!craft.ok) {
    errors.push(...craft.errors);
  }

  if (errors.length > 0) {
    throw new EvidenceGateError(`Choreography validation failed:\n- ${errors.join('\n- ')}`, errors);
  }

  return {
    schema: 'clickmotion.script/1',
    projectId,
    title,
    aspectRatio,
    captionStyle,
    researchSummary: {
      topic: research.topic,
      nonObviousInsight: research.nonObviousInsight,
      proofCount: research.hardProofs.length,
    },
    spine,
    segments: normalizedSegments,
  };
}
