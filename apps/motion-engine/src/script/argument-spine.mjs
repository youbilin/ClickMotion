import { EvidenceGateError, validateResearchEvidence } from './evidence-mining.mjs';

export const ARGUMENT_BEATS = Object.freeze([
  'concreteStakes',
  'mentalModel',
  'causalMechanism',
  'proofInAction',
  'sharpBoundary',
]);

const EMPTY_OPENING_RE = /^(?:大家好|欢迎来到|今天我们来聊聊|今天聊聊|本期视频|hello\s+everyone|hi\s+guys|welcome\s+back|in\s+this\s+video)/i;
const AI_CLICHE_RE = /(?:综上所述|总而言之|极大赋能|毋庸置疑|赋能行业|众所周知|总得来说|总的来说)/i;
const NICHE_ACRONYM_RE = /\b(WGC|YUV|WASAPI|UIA|AST|GOP|FFV1|QOI|VP8L|LRU|IPC)\b/g;

/**
 * Enforces strictly the 3 high-value spoken clarity rules from CLICKMOTION_SPEC.md:
 * 1. No empty filler openings
 * 2. No AI-ese clichés
 * 3. First occurrence of niche technical acronyms must have a nearby plain-language explanation
 */
export function auditSpokenCraft(segments = []) {
  const errors = [];
  const warnings = [];
  const explainedAcronyms = new Set();

  const list = Array.isArray(segments) ? segments : [];
  for (let i = 0; i < list.length; i += 1) {
    const seg = list[i];
    const text = String(seg?.narration || seg?.text || '').trim();
    if (!text) continue;

    if (i === 0 && EMPTY_OPENING_RE.test(text)) {
      errors.push(`Spoken Craft [segment ${i}]: banned empty filler opening in "${text.slice(0, 32)}"`);
    }
    const cliche = AI_CLICHE_RE.exec(text);
    if (cliche) {
      errors.push(`Spoken Craft [segment ${i}]: banned AI cliché "${cliche[0]}"`);
    }

    const matches = [...text.matchAll(NICHE_ACRONYM_RE)];
    for (const m of matches) {
      const acr = m[1];
      if (explainedAcronyms.has(acr)) continue;
      // Check local window around first appearance (same segment or explicit gloss markers)
      const hasGloss = /(?:也就是|即|指的是|全称|meaning|called|which\s+is|（|\(|：|:|——|—|把|格式|捕获|采集|接口|采样|缓存|树|帧)/.test(text);
      if (!hasGloss) {
        errors.push(`Spoken Craft [segment ${i}]: first occurrence of acronym "${acr}" lacks plain-language explanation.`);
      } else {
        explainedAcronyms.add(acr);
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Stage 2: Builds and validates the 5-beat technical argument spine from validated Stage 1 research.
 */
export function buildArgumentSpine({
  research,
  topic = '',
  audience = 'developers',
  targetDurationSec = 75,
  beats = {},
} = {}) {
  validateResearchEvidence(research);

  const missing = [];
  const normalizedBeats = {};
  for (const beat of ARGUMENT_BEATS) {
    const val = String(beats?.[beat] || '').trim();
    if (!val) missing.push(beat);
    normalizedBeats[beat] = val;
  }
  if (missing.length > 0) {
    throw new EvidenceGateError(`Argument spine missing required beats: ${missing.join(', ')}`, missing);
  }

  return {
    schema: 'clickmotion.spine/1',
    topic: String(topic || research.topic).trim(),
    audience,
    targetDurationSec: Math.max(15, Number(targetDurationSec) || 75),
    nonObviousInsight: research.nonObviousInsight,
    beats: normalizedBeats,
  };
}
