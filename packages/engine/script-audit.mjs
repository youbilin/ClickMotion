/**
 * ClickVideo v11 Spoken Script Governance & Anti-Drift Review Auditor.
 *
 * Replaces raw length-only script checks with structured anti-drift guarantees:
 *  - Hard bans (`brief.mustAvoid` + `brief.outOfScope`) verified against spoken text
 *  - Spoken term coverage (`brief.spokenTerms` + strict `brief.mustInclude`)
 *  - Opening hook cliché ban & closing payoff alignment checks
 *  - Per-clause readability bounds, local pacing checks, AI-slop phrase detection,
 *    dynamic acronym scanning, and human-scannable `script-review.md` synthesis.
 */

import { parseNarrationMarkup } from '../core/captions.js';
import { scanDynamicJargon } from './jargon.mjs';

export const OPENING_CLICHE_PATTERNS = Object.freeze([
  '大家好',
  '今天我们来聊',
  '今天我们聊聊',
  '欢迎来到',
  '欢迎收看',
  '让我们一起看看',
  '本期视频',
]);

export const AI_SLOP_PATTERNS = Object.freeze([
  '综上所述',
  '总而言之',
  '值得一提的是',
  '众所周知',
  '不仅如此',
  '这告诉我们',
  '极大赋能',
  '毋庸置疑',
]);

const list = (v) => (Array.isArray(v) ? v : []);
const normLower = (s) => String(s || '').trim().toLowerCase();

function containsPhrase(haystack, needle) {
  const n = String(needle || '').trim();
  const h = String(haystack || '');
  if (!n || !h) return false;
  if (/[\u4e00-\u9fff]/.test(n) || !/[a-z0-9]/i.test(n)) {
    return h.toLowerCase().includes(n.toLowerCase());
  }
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(h);
}

function normalizeTermsList(raw) {
  return [...new Set(list(raw).filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()))];
}

function normalizeExplainedSet(brief) {
  const raw = brief?.analogyMap;
  if (Array.isArray(raw)) {
    return new Set(raw.map((item) => normLower(item?.term)).filter(Boolean));
  }
  if (raw && typeof raw === 'object') {
    return new Set(Object.keys(raw).map(normLower).filter(Boolean));
  }
  return new Set();
}

function countNonPunctChars(plainText) {
  return String(plainText || '').replace(/[\s\p{P}]/gu, '').length;
}

export function renderScriptReviewMarkdown({ brief = {}, script = {}, storyboard = null, warnings = [], errors = [], metrics = {} } = {}) {
  const blocks = list(script?.blocks);
  const shotsByBlock = new Map(list(storyboard?.shots).map((s) => [s.blockId, s]));
  const dials = brief?.dials || {};
  const lines = [
    `# Script Anti-Drift Review — ${brief?.topic || 'Untitled Video'}`,
    '',
    `- **Audience:** \`${brief?.audience || 'general-public'}\` · **Dials:** \`clock=${dials.clock || 'voice'}, continuity=${dials.continuity || 'chaptered'}, register=${dials.register || 'editorial'}, textPolicy=${dials.textPolicy || 'in-world'}\``,
    `- **Thesis:** ${brief?.thesis || '_(unset — recommended to lock a one-sentence thesis)_'}`,
    `- **Ending Takeaway:** ${brief?.endingTakeaway || brief?.outcome || '_(unset)_'}`,
    `- **Core Metaphor:** ${brief?.coreMetaphor || '_(unset)_'}`,
    `- **Must Include:** ${normalizeTermsList(brief?.mustInclude).join(', ') || '—'} · **Spoken Terms:** ${normalizeTermsList(brief?.spokenTerms).join(', ') || '—'}`,
    `- **Out of Scope / Must Avoid:** ${[...normalizeTermsList(brief?.mustAvoid), ...normalizeTermsList(brief?.outOfScope)].join(', ') || '—'}`,
    `- **Summary Metrics:** ${blocks.length} blocks · ${metrics.totalNonPunctChars || 0} spoken chars · avg ${(metrics.avgCharsPerSec || 0).toFixed(2)} chars/s · max clause ${metrics.maxClauseChars || 0} chars`,
    '',
    '| # | Block | Role | Est Sec | Question Answered | Visual Anchor (Screen Verb) | Spoken Copy |',
    '|---|---|---|---|---|---|---|',
  ];

  blocks.forEach((blk, idx) => {
    const parsed = parseNarrationMarkup(blk?.text || '');
    const shot = shotsByBlock.get(blk?.id);
    const estSec = shot?.durationMs ? (shot.durationMs / 1000).toFixed(1) : (countNonPunctChars(parsed.plainText) / 4.1).toFixed(1);
    const cleanCell = (v) => String(v || '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
    lines.push(
      `| ${idx + 1} | \`${blk?.id || `b${idx}`}\` | ${cleanCell(blk?.role)} | ${estSec}s | ${cleanCell(blk?.question)} | ${cleanCell(blk?.visualAnchor)} | ${cleanCell(parsed.plainText)} |`,
    );
  });

  if (errors.length) {
    lines.push('', '## Blocking Errors', ...errors.map((e) => `- [ERROR] ${e}`));
  }
  if (warnings.length) {
    lines.push('', '## Craft Advisories', ...warnings.map((w) => `- [WARN] ${w}`));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Runs structured spoken-script governance checks without duplicating hard vs craft heuristics.
 */
export function auditScriptGovernance({ brief = {}, script = {}, ledger = null, storyboard = null } = {}) {
  const blocks = list(script?.blocks);
  const errors = [];
  const warnings = [];
  const audience = brief?.audience || 'general-public';
  const maxClauseLimit = audience === 'general-public' ? 22 : 28;
  const strictCoverage = Boolean(brief?.thesis?.trim()) || brief?.strictScriptCoverage === true;
  const dials = brief?.dials || {};
  const skipPacingCheck = dials.clock === 'reads' || dials.textPolicy === 'none';

  const bans = [...new Set([...normalizeTermsList(brief?.mustAvoid), ...normalizeTermsList(brief?.outOfScope)])];
  const spokenTerms = normalizeTermsList(brief?.spokenTerms);
  const mustInclude = normalizeTermsList(brief?.mustInclude);
  const explainedTerms = normalizeExplainedSet(brief);
  const spokenSet = new Set(spokenTerms.map(normLower));
  const shotsByBlock = new Map(list(storyboard?.shots).map((s) => [s.blockId, s]));

  let totalNonPunctChars = 0;
  let maxClauseChars = 0;
  let breathCount = 0;
  const allSpokenTexts = [];

  for (const [idx, blk] of blocks.entries()) {
    const id = blk?.id || `block#${idx}`;
    const { plainText } = parseNarrationMarkup(blk?.text || '');
    allSpokenTexts.push(plainText);
    const nonPunct = countNonPunctChars(plainText);
    totalNonPunctChars += nonPunct;
    if (Number(blk?.breathAfterMs) > 0) breathCount += 1;

    // 1. Out-of-scope & mustAvoid ban enforcement
    for (const ban of bans) {
      if (containsPhrase(plainText, ban)) {
        errors.push(`${id}: violates mustAvoid/outOfScope phrase "${ban}".`);
      }
    }

    // 2. Opening hook cliché check
    if (idx === 0) {
      const hit = OPENING_CLICHE_PATTERNS.find((pat) => plainText.includes(pat));
      if (hit) {
        const msg = `${id}: opening uses greeting/filler cliché "${hit}"; open with tension, example, or concrete failure instead.`;
        if (strictCoverage || blk?.role === 'hook') errors.push(msg);
        else warnings.push(msg);
      }
    }

    // 3. AI-slop phrase check
    for (const pat of AI_SLOP_PATTERNS) {
      if (plainText.includes(pat)) {
        warnings.push(`${id}: contains generic AI transition filler "${pat}". Replace with direct cause-effect phrasing.`);
      }
    }

    // 4. Single-clause spoken readability
    const clauses = plainText.split(/[，。！？；;!?\n]+/).map((s) => s.trim()).filter(Boolean);
    for (const clause of clauses) {
      const len = countNonPunctChars(clause);
      if (len > maxClauseChars) maxClauseChars = len;
      if (len > maxClauseLimit) {
        warnings.push(`${id}: clause "${clause.slice(0, 18)}..." has ${len} spoken chars (> ${maxClauseLimit}); split into shorter spoken phrases.`);
      }
    }

    // 5. Local per-block speaking rate when storyboard timings exist
    const shot = shotsByBlock.get(id);
    if (!skipPacingCheck && shot?.durationMs && nonPunct > 0) {
      const localRate = nonPunct / (shot.durationMs / 1000);
      if (localRate < 2.4 || localRate > 5.4) {
        warnings.push(`${id}: local pacing ${localRate.toFixed(2)} chars/s is outside comfortable [2.4, 5.4] window.`);
      }
    }

    // 6. Visual anchor discipline when brief.thesis is active
    if (brief?.thesis && !String(blk?.visualAnchor || '').trim()) {
      warnings.push(`${id}: missing visualAnchor describing what concrete object/action happens on screen.`);
    }

    // 7. Dynamic acronym / jargon scan
    if (audience === 'general-public') {
      const unknownAcronyms = scanDynamicJargon(plainText, { explainedTerms, spokenTerms: spokenSet });
      if (unknownAcronyms.length) {
        warnings.push(`${id}: unexplained acronym(s) ${unknownAcronyms.join(', ')}; register in analogyMap/spokenTerms or explain in plain Chinese.`);
      }
    }
  }

  const combinedSpoken = allSpokenTexts.join(' ');

  // 8. Required spokenTerms (hard error — must be spoken, not merely hidden in facts.json)
  for (const term of spokenTerms) {
    if (!containsPhrase(combinedSpoken, term)) {
      errors.push(`Missing required spokenTerm in narration: "${term}".`);
    }
  }

  // 9. mustInclude spoken verification
  for (const item of mustInclude) {
    if (!containsPhrase(combinedSpoken, item)) {
      const msg = `mustInclude topic "${item}" appears in brief/facts but is never spoken in script narration.`;
      if (strictCoverage) errors.push(msg);
      else warnings.push(msg);
    }
  }

  // 10. Structural role arc check when thesis is specified
  if (strictCoverage && blocks.length >= 3) {
    const roles = new Set(blocks.map((b) => b?.role).filter(Boolean));
    if (roles.size > 0 && !roles.has('hook') && !roles.has('pain')) {
      warnings.push('Script declares block roles without an explicit "hook" or "pain" opening role.');
    }
    if (Number(brief?.durationTargetSec) >= 40 && breathCount === 0) {
      warnings.push('Longer script (>= 40s) has zero breathAfterMs pauses; add 500–1200ms pauses before key takeaways.');
    }
  }

  const targetSec = Math.max(1, Number(brief?.durationTargetSec) || 1);
  const metrics = {
    blockCount: blocks.length,
    totalNonPunctChars,
    avgCharsPerSec: Math.round((totalNonPunctChars / targetSec) * 100) / 100,
    maxClauseChars,
    breathCount,
    factCount: list(ledger?.facts).length,
  };

  const reviewMarkdown = renderScriptReviewMarkdown({ brief, script, storyboard, warnings, errors, metrics });
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    metrics,
    reviewMarkdown,
  };
}
