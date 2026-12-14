/** Known-script alignment is explicitly labelled as estimated when the provider has no word timing. */
export function speechRegions(samples, sampleRate = 48000, { thresholdDb = -42, windowMs = 20, minSilenceMs = 160 } = {}) {
  const stride = Math.max(1, Math.round(sampleRate * windowMs / 1000));
  const threshold = 10 ** (thresholdDb / 20);
  const regions = []; let start = null, lastActive = 0;
  for (let offset = 0; offset < samples.length; offset += stride) {
    let power = 0; const end = Math.min(samples.length, offset + stride);
    for (let i = offset; i < end; i++) power += samples[i] ** 2;
    const t = offset / sampleRate * 1000;
    if (Math.sqrt(power / Math.max(1, end - offset)) >= threshold) { if (start === null) start = t; lastActive = end / sampleRate * 1000; }
    else if (start !== null && t - lastActive >= minSilenceMs) { regions.push({ startMs: start, endMs: lastActive }); start = null; }
  }
  if (start !== null) regions.push({ startMs: start, endMs: lastActive });
  return regions;
}

export function scriptWords(text) {
  const tokens = typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(String(text))] : Array.from(String(text), (segment) => ({ segment, isWordLike: /[\p{L}\p{N}]/u.test(segment) }));
  const words = [];
  for (const token of tokens) {
    if (token.isWordLike) words.push(token.segment);
    else if (/[^\s]/u.test(token.segment) && words.length) words[words.length - 1] += token.segment;
  }
  return words;
}

export const CUE_TAG_RE = /\[cue:\s*([a-zA-Z0-9_-]{1,64})\]/gi;
const PAUSE_TAG_RE = /\[pause(?::\s*\d+(?:\.\d+)?(?:ms|s)?)?\]/gi;

/** Removes [cue:id] semantic markers without corrupting spacing. */
export function stripCueMarkup(text) {
  return String(text ?? '')
    .replace(CUE_TAG_RE, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Parses **emphasis**, [pause:...], and [cue:id] markup in a single pass.
 * Records every cue's wordIndex relative to the clean spoken word sequence so
 * TTS or human ADR word timings map each [cue:id] to exact milliseconds.
 */
export function parseNarrationMarkup(text) {
  const raw = String(text ?? '');
  const cues = [];
  const emphasizedWords = [];
  let plainForWords = '';
  let lastIndex = 0;

  // Walk [cue:id] tags in order
  CUE_TAG_RE.lastIndex = 0;
  let match;
  while ((match = CUE_TAG_RE.exec(raw)) !== null) {
    const chunk = raw.slice(lastIndex, match.index);
    plainForWords += chunk;
    const cleanBefore = plainForWords
      .replace(PAUSE_TAG_RE, ' ')
      .replace(/\*\*([^*\n]+?)\*\*/g, '$1');
    const precedingWords = scriptWords(cleanBefore);
    cues.push({
      id: match[1].trim(),
      wordIndex: precedingWords.length,
      charOffset: cleanBefore.trim().length,
      cleanCharOffset: cleanBefore.replace(/[\s\p{P}]/gu, '').length,
    });
    lastIndex = match.index + match[0].length;
  }
  plainForWords += raw.slice(lastIndex);

  const withoutCues = plainForWords.replace(/\s{2,}/g, ' ').trim();
  const plainText = withoutCues
    .replace(PAUSE_TAG_RE, ' ')
    .replace(/\*\*([^*\n]+?)\*\*/g, (_, inner) => {
      const clean = inner.trim();
      if (clean) {
        for (const token of scriptWords(clean)) {
          const key = token.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
          if (key) emphasizedWords.push(key);
        }
      }
      return inner;
    })
    .replace(/\s{2,}/g, ' ')
    .trim();

  return {
    plainText,
    withoutCues,
    emphasizedWords,
    cues,
  };
}

/** Maps parsed [cue:id] character offsets (fallback wordIndex) onto aligned word timings (ms). */
export function resolveCuesFromWords(cues, words, durationMs = 0) {
  if (!Array.isArray(cues) || !cues.length) return [];
  const list = Array.isArray(words) ? words : [];
  const stripLen = (s) => String(s || '').replace(/[\s\p{P}]/gu, '').length;
  // Precompute cumulative non-space/non-punct char counts per spoken word token
  const cumChars = [];
  let running = 0;
  for (const w of list) {
    cumChars.push(running);
    running += Math.max(1, stripLen(w.word));
  }
  return cues.map((cue) => {
    const idx = Math.max(0, Math.trunc(Number(cue.wordIndex) || 0));
    if (!list.length) {
      return { id: cue.id, atMs: 0, wordIndex: idx, word: '' };
    }
    // Prefer tokenization-invariant charCount matching when cue.cleanCharOffset is available
    let targetIdx = idx;
    if (Number.isFinite(Number(cue.cleanCharOffset)) && running > 0) {
      const targetChar = Math.max(0, Number(cue.cleanCharOffset));
      targetIdx = list.length;
      for (let i = 0; i < list.length; i += 1) {
        if (cumChars[i] >= targetChar) { targetIdx = i; break; }
      }
    }
    if (targetIdx < list.length) {
      return {
        id: cue.id,
        atMs: Math.max(0, Math.round(Number(list[targetIdx].startMs) || 0)),
        wordIndex: targetIdx,
        word: String(list[targetIdx].word || ''),
      };
    }
    const tail = list[list.length - 1];
    return {
      id: cue.id,
      atMs: Math.max(0, Math.round(Number(tail?.endMs ?? durationMs) || 0)),
      wordIndex: list.length,
      word: String(tail?.word || ''),
    };
  });
}

/** Parses Markdown-style **emphasized** spans into plain text and emphasized word sets (stripping [cue:id]). */
export function parseEmphasisMarkup(text) {
  const { plainText, emphasizedWords } = parseNarrationMarkup(text);
  return { plainText, emphasizedWords };
}

export function stripEmphasisMarkup(text) {
  return parseEmphasisMarkup(text).plainText;
}

export function applyEmphasisToWords(words, sourceText) {
  if (!Array.isArray(words) || !words.length) return words || [];
  const { emphasizedWords } = parseEmphasisMarkup(sourceText);
  if (!emphasizedWords.length) return words;
  const remaining = [...emphasizedWords];
  return words.map((item) => {
    const key = String(item.word || '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
    const matchIndex = key ? remaining.indexOf(key) : -1;
    if (matchIndex >= 0) {
      remaining.splice(matchIndex, 1);
      return { ...item, emphasis: true };
    }
    return item;
  });
}

const wordUnits = (word) => {
  const s = String(word || '');
  const han = (s.match(/[\p{Script=Han}]/gu) || []).length;
  const nonHan = s.replace(/[\p{Script=Han}\s]/gu, '').length;
  if (han > 0) return han + nonHan * 0.52;
  return Math.max(1.4, nonHan * 0.54);
};

const CONJUNCTION_BEFORE_RE = /^(?:但是|不过|然而|因为|所以|因此|如果|只要|即使|虽然|而且|并且|以及|或者|还是|然后|接着|同时|其实|甚至|比如|例如|通过|利用|把|将|从|向|对|让|被|用|而|但|却|就|才|再|and|but|or|so|because|while|when|with|from|into|that|which|where|then)$/i;
const OPEN_BRACKET_RE = /[「『《（(“‘\[]/;
const CLOSE_BRACKET_RE = /[」』》）”’\]]/;

/**
 * Computes responsive cue & line character-unit budgets from canvas aspect ratio or dimensions.
 * Single source of truth shared by TTS/ASR segmentation, DOM stage.js, and Skia overlay-skia.mjs.
 */
export function captionLineBudget({ aspectRatio = '', width = 0, height = 0, lineBudget = null } = {}) {
  const explicit = Number(lineBudget);
  const ratio = width > 0 && height > 0 ? width / height
    : aspectRatio === '9:16' ? 9 / 16
      : aspectRatio === '3:4' ? 3 / 4
        : aspectRatio === '1:1' ? 1
          : aspectRatio === '4:3' ? 4 / 3
            : 16 / 9;
  const base = ratio < 0.85
    ? { cueMaxUnits: 12, lineMaxUnits: 11, maxWords: 14, maxDurationMs: 3600 }
    : ratio < 1.15
      ? { cueMaxUnits: 14, lineMaxUnits: 13, maxWords: 16, maxDurationMs: 3900 }
      : { cueMaxUnits: 16, lineMaxUnits: 16, maxWords: 20, maxDurationMs: 4200 };
  if (Number.isFinite(explicit) && explicit >= 6 && explicit <= 30) {
    return { ...base, cueMaxUnits: Math.round(explicit), lineMaxUnits: Math.round(explicit) };
  }
  return base;
}

/**
 * Restores source-script punctuation (`，。！？；：、—…`) and brackets/quotes onto TTS/ASR
 * word timing tokens when providers (notably Edge-TTS WordBoundary) strip Chinese punctuation.
 * Preserves exact original word timestamps and never drops tokens if text drifts.
 */
export function restorePunctuationFromScript(words, sourceText = '') {
  if (!Array.isArray(words) || !words.length || !sourceText) return words || [];
  const clean = parseNarrationMarkup(sourceText).plainText;
  if (!clean) return words;
  const cleanLower = clean.toLowerCase();
  const coreOf = (s) => String(s || '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  const leadPunctRe = /^[「『《（(“‘"'\[]+/u;
  const trailPunctRe = /^([」』》）”’"'\]]+[，。！？、；：,.!?;:—…]*|[，。！？、；：,.!?;:—…]+)/u;

  let cursor = 0;
  return words.map((item) => {
    const rawWord = String(item.word || '');
    const core = coreOf(rawWord);
    if (!core) return item;
    // Search forward within a bounded lookahead window so distant duplicate words never hijack alignment
    const windowEnd = Math.min(cleanLower.length, cursor + Math.max(24, core.length * 4));
    let matchIdx = -1;
    let matchEnd = -1;

    // Fast exact substring match first
    const direct = cleanLower.indexOf(core, cursor);
    if (direct >= 0 && direct < windowEnd) {
      matchIdx = direct;
      matchEnd = direct + core.length;
    } else {
      // Character-by-character match skipping interleaved punctuation/spaces in source script
      for (let start = cursor; start < windowEnd; start += 1) {
        if (cleanLower[start] !== core[0]) continue;
        let ci = 0;
        let pos = start;
        while (ci < core.length && pos < cleanLower.length && pos - start <= core.length + 6) {
          if (cleanLower[pos] === core[ci]) ci += 1;
          else if (/[\p{L}\p{N}]/u.test(cleanLower[pos])) break;
          pos += 1;
        }
        if (ci === core.length) {
          matchIdx = start;
          matchEnd = pos;
          break;
        }
      }
    }

    if (matchIdx < 0) return item;

    // Capture any immediate opening quote/bracket between cursor and matchIdx
    const between = clean.slice(cursor, matchIdx).trim();
    const openMatch = between && leadPunctRe.exec(between) ? between.slice(between.search(leadPunctRe)) : '';
    const after = clean.slice(matchEnd);
    const trailMatch = trailPunctRe.exec(after);
    const trail = trailMatch ? trailMatch[1] : '';

    cursor = matchEnd + (trail ? trail.length : 0);
    let nextWord = rawWord;
    if (openMatch && !leadPunctRe.test(nextWord)) nextWord = `${openMatch}${nextWord}`;
    if (trail && !/[，。！？、；：,.!?;:—…]+$/u.test(nextWord)) {
      nextWord = `${nextWord.replace(/[」』》）”’"'\]]+$/u, '')}${trail}`;
    }
    return nextWord === rawWord ? item : { ...item, word: nextWord };
  });
}

function splitBoundaryBonus(prevWord, nextWord, prevEndMs, nextStartMs, bracketDepth) {
  let bonus = 0;
  if (/[.!?。！？…]$/u.test(prevWord)) bonus -= 6;
  else if (/[，；：,;:]$/u.test(prevWord)) bonus -= 4.2;
  else if (/[、]$/u.test(prevWord)) bonus -= 2.4;
  if (CONJUNCTION_BEFORE_RE.test(nextWord.replace(/[，。！？、；：,.!?;:]/gu, ''))) bonus -= 1.8;
  if (CONJUNCTION_BEFORE_RE.test(prevWord.replace(/[，。！？、；：,.!?;:]/gu, ''))) bonus += 1.4;
  const gapMs = Number.isFinite(nextStartMs) && Number.isFinite(prevEndMs) ? nextStartMs - prevEndMs : 0;
  if (gapMs >= 220) bonus -= Math.min(3.5, gapMs / 120);
  if (bracketDepth > 0) bonus += 2.6;
  return bonus;
}

/**
 * Splits a caption's words into visually balanced lines (single-line-first whenever
 * total <= maxUnits; phrase-aware balanced two-line split otherwise with zero orphan tails).
 */
export function balanceCaptionLines(words, maxUnits = 16) {
  if (!Array.isArray(words) || !words.length) return [];
  const total = words.reduce((sum, item) => sum + wordUnits(String(item.word || '')), 0);
  if (total <= maxUnits || words.length <= 2) return [words];
  if (total <= maxUnits * 2) {
    const target = total / 2;
    let bestIndex = Math.floor(words.length / 2);
    let bestScore = Infinity;
    let running = 0;
    let bracketDepth = 0;
    for (let i = 1; i < words.length; i += 1) {
      const prevStr = String(words[i - 1].word || '');
      const nextStr = String(words[i].word || '');
      if (OPEN_BRACKET_RE.test(prevStr)) bracketDepth += 1;
      if (CLOSE_BRACKET_RE.test(prevStr)) bracketDepth = Math.max(0, bracketDepth - 1);
      running += wordUnits(prevStr);
      const right = total - running;
      const orphanPenalty = (i === 1 || i === words.length - 1 || running < 2.2 || right < 2.2) ? 4.5 : 0;
      const natural = splitBoundaryBonus(prevStr, nextStr, words[i - 1].endMs, words[i].startMs, bracketDepth);
      const score = Math.abs(running - target) + Math.max(0, running - maxUnits) * 3.5 + Math.max(0, right - maxUnits) * 3.5 + natural + orphanPenalty;
      if (score < bestScore) { bestScore = score; bestIndex = i; }
    }
    return [words.slice(0, bestIndex), words.slice(bestIndex)];
  }
  const lines = [];
  let line = [];
  let units = 0;
  for (const item of words) {
    const u = wordUnits(String(item.word || ''));
    if (line.length && units + u > maxUnits) {
      lines.push(line);
      line = [];
      units = 0;
    }
    line.push(item);
    units += u;
  }
  if (line.length) lines.push(line);
  return lines;
}

/**
 * Formats caption words into render-ready lines shared by BOTH DOM (stage.js) and Skia (overlay-skia.mjs).
 * Strips dangling trailing soft punctuation (`, ; : ， 、 ； ： 。`) on the last token while preserving `? ! ？ ！ …`.
 */
export function formatCaptionLines(words, {
  aspectRatio = '',
  width = 0,
  height = 0,
  maxUnits = null,
  stripTrailingPunct = true,
} = {}) {
  if (!Array.isArray(words) || !words.length) return [];
  const budget = captionLineBudget({ aspectRatio, width, height, lineBudget: maxUnits });
  const rawLines = balanceCaptionLines(words, budget.lineMaxUnits);
  return rawLines.map((lineWords, lineIdx) => {
    const isLastLine = lineIdx === rawLines.length - 1;
    return lineWords.map((word, idx) => {
      let displayWord = String(word.word || '');
      const isFinalToken = isLastLine && idx === lineWords.length - 1;
      if (stripTrailingPunct && isFinalToken) {
        displayWord = displayWord.replace(/[，、；：,;。]+$/u, '');
      }
      const prevWord = idx > 0 ? String(lineWords[idx - 1]?.word || '') : '';
      const needSpace = idx > 0
        && !/\p{Script=Han}/u.test(displayWord + prevWord)
        && !/[-/(\[「『【“‘]$/.test(prevWord)
        && !/^[-/)\]」』】”’，。！？、；：,.!?;:]/.test(displayWord);
      return {
        ...word,
        displayWord,
        renderedText: `${needSpace ? ' ' : ''}${displayWord}`,
        needSpace,
      };
    });
  });
}

export function alignKnownScript(text, samples, sampleRate = 48000, options = {}) {
  const { plainText } = parseEmphasisMarkup(text);
  const durationMs = samples.length / sampleRate * 1000;
  const detected = speechRegions(samples, sampleRate, options);
  const regions = detected.length ? detected : [{ startMs: 0, endMs: durationMs }];
  const tokens = scriptWords(plainText);
  const weights = tokens.map((word) => /\p{Script=Han}/u.test(word) ? Array.from(word).length : Math.max(1, word.replace(/[^\p{L}\p{N}]/gu, '').length / 3));
  const total = weights.reduce((sum, value) => sum + value, 0) || 1;
  const voicedMs = regions.reduce((sum, region) => sum + region.endMs - region.startMs, 0);
  const at = (position) => {
    let left = position;
    for (const region of regions) { const span = region.endMs - region.startMs; if (left <= span) return region.startMs + left; left -= span; }
    return regions.at(-1).endMs;
  };
  let consumed = 0;
  const rawWords = tokens.map((word, index) => {
    const startMs = at(consumed / total * voicedMs); consumed += weights[index];
    return { word, startMs: Math.round(startMs), endMs: Math.round(at(consumed / total * voicedMs)), emphasis: false };
  });
  const words = applyEmphasisToWords(rawWords, text);
  return { words, regions, alignment: detected.length ? 'vad-estimated' : 'duration-estimated', durationMs: Math.round(durationMs) };
}

/**
 * Rejoins split ASCII/Latin/digit subword tokens (e.g. "sc"+"ulta" -> "sculta", "R"+"ust" -> "Rust",
 * "M"+"C"+"P" -> "MCP", "rust"+"-"+"anything" -> "rust-anything") against the clean source narration
 * so English identifiers and acronyms NEVER render with ugly internal spaces.
 */
export function rejoinSubwordsWithScript(words, sourceText = '') {
  if (!Array.isArray(words) || !words.length) return words || [];
  const clean = parseNarrationMarkup(sourceText).plainText;
  const cleanLower = clean.toLowerCase();
  const isLatinOrDigit = (s) => /^[a-z0-9._-]+$/i.test(String(s || ''));
  const hasHan = (s) => /\p{Script=Han}/u.test(String(s || ''));

  // Build exact dictionary of contiguous non-Han tokens from clean script (preserving original casing)
  const scriptTokens = (clean.match(/[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*/g) || []);
  const byLower = new Map();
  for (const tok of scriptTokens) {
    if (!byLower.has(tok.toLowerCase())) byLower.set(tok.toLowerCase(), tok);
  }

  const out = [];
  let i = 0;
  while (i < words.length) {
    const cur = { ...words[i] };
    // Try greedy multi-token merge (up to 6 pieces) if contiguous in clean script
    if (!hasHan(cur.word)) {
      let bestEnd = i;
      let bestWord = cur.word;
      let acc = String(cur.word || '').trim();
      for (let j = i + 1; j < Math.min(words.length, i + 7); j += 1) {
        const nextRaw = String(words[j]?.word || '').trim();
        if (!nextRaw || hasHan(nextRaw)) break;
        const nextPunct = /^([a-z0-9._-]+)([，。！？、；：,.!?;:]*)$/i.exec(nextRaw);
        const body = nextPunct ? nextPunct[1] : nextRaw;
        const tailPunct = nextPunct ? nextPunct[2] : '';
        const candidate = acc + body;
        const candLower = candidate.toLowerCase();
        // Check exact token match or substring without whitespace in cleanLower
        if (byLower.has(candLower)) {
          bestEnd = j;
          bestWord = byLower.get(candLower) + tailPunct;
          acc = candidate;
          if (tailPunct) break;
          continue;
        }
        if (isLatinOrDigit(body) && cleanLower.includes(candLower)) {
          bestEnd = j;
          bestWord = candidate + tailPunct;
          acc = candidate;
          if (tailPunct) break;
          continue;
        }
        break;
      }
      if (bestEnd > i) {
        const mergedEnd = Math.max(cur.endMs, Number(words[bestEnd]?.endMs) || cur.endMs);
        const anyEmphasis = words.slice(i, bestEnd + 1).some((w) => w.emphasis);
        out.push({ ...cur, word: bestWord, endMs: mergedEnd, emphasis: anyEmphasis });
        i = bestEnd + 1;
        continue;
      }
      // Restore exact casing for single Latin token if present in clean script
      const m = /^([a-z0-9._-]+)([，。！？、；：,.!?;:]*)$/i.exec(cur.word.trim());
      if (m && byLower.has(m[1].toLowerCase())) {
        cur.word = byLower.get(m[1].toLowerCase()) + m[2];
      }
    }
    out.push(cur);
    i += 1;
  }
  return out;
}

const flushWidth = (group) => group.reduce((sum, item) => sum + (/\p{Script=Han}/u.test(item.word) ? Array.from(item.word).length : Math.max(1.4, item.word.length * 0.52)), 0);

function joinCaptionText(group) {
  let out = '';
  for (let i = 0; i < group.length; i += 1) {
    const w = String(group[i]?.word || '');
    if (!i) { out += w; continue; }
    const prev = String(group[i - 1]?.word || '');
    const needSpace = !/\p{Script=Han}/u.test(w + prev)
      && !/[-/(\[「『【]$/.test(prev)
      && !/^[-/)\]」』】，。！？、；：,.!?;:]/.test(w);
    out += (needSpace ? ' ' : '') + w;
  }
  return out;
}

/**
 * Splits a single long natural clause into balanced sub-segments at natural phrase/pause boundaries
 * without leaving tiny 1-3 char orphan tails or slicing inside brackets/quotes.
 */
function splitLongClause(clause, maxUnits, maxWords, maxDurationMs) {
  const totalU = flushWidth(clause);
  const totalDur = clause.length ? (clause.at(-1).endMs - clause[0].startMs) : 0;
  if (clause.length <= 3 || (totalU <= maxUnits && clause.length <= maxWords && totalDur <= maxDurationMs)) {
    return [clause];
  }
  const parts = Math.max(2, Math.ceil(Math.max(totalU / maxUnits, clause.length / maxWords, totalDur / maxDurationMs)));
  const targetU = totalU / parts;
  const chunks = [];
  let start = 0;
  for (let p = 0; p < parts - 1; p += 1) {
    let acc = 0;
    let bestIdx = Math.min(clause.length - 2, start + 1);
    let bestDiff = Infinity;
    let bracketDepth = 0;
    const minEnd = start + 2;
    const maxEnd = clause.length - Math.max(2, (parts - 1 - p) * 2);
    for (let i = start; i < maxEnd; i += 1) {
      const wStr = String(clause[i].word || '');
      const nextStr = String(clause[i + 1]?.word || '');
      if (OPEN_BRACKET_RE.test(wStr)) bracketDepth += 1;
      if (CLOSE_BRACKET_RE.test(wStr)) bracketDepth = Math.max(0, bracketDepth - 1);
      acc += flushWidth([clause[i]]);
      if (i + 1 < minEnd) continue;
      const natural = splitBoundaryBonus(wStr, nextStr, clause[i].endMs, clause[i + 1]?.startMs, bracketDepth);
      const diff = Math.abs(acc - targetU) + natural;
      if (diff < bestDiff) { bestDiff = diff; bestIdx = i + 1; }
    }
    chunks.push(clause.slice(start, bestIdx));
    start = bestIdx;
  }
  if (start < clause.length) chunks.push(clause.slice(start));
  return chunks.filter((c) => c.length > 0);
}

export function captionsForVoiceover(voiceover, words, {
  aspectRatio = '',
  width = 0,
  height = 0,
  maxWords = null,
  maxUnits = null,
  maxDurationMs = null,
  pauseGapMs = 240,
  alignment = 'provider',
  speaker = '',
  speakerName = '',
} = {}) {
  if (!Array.isArray(words) || !words.length) return [];
  const resolvedSpeaker = String(speaker || voiceover?.speaker || '').trim();
  const resolvedSpeakerName = String(speakerName || voiceover?.speakerName || '').trim();
  const budget = captionLineBudget({ aspectRatio, width, height, lineBudget: maxUnits });
  const cueMaxUnits = maxUnits ?? budget.cueMaxUnits;
  const cueMaxWords = maxWords ?? budget.maxWords;
  const cueMaxDurationMs = maxDurationMs ?? budget.maxDurationMs;

  // Step 1: Segment along natural sentence punctuation, clause pauses, AND real acoustic silence gaps.
  const clauses = [];
  let cur = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (cur.length) {
      const prev = cur.at(-1);
      const gapMs = Number(word.startMs) - Number(prev.endMs);
      const curW = flushWidth(cur);
      if (Number.isFinite(gapMs) && gapMs >= pauseGapMs && curW >= 4.5) {
        clauses.push(cur);
        cur = [];
      }
    }
    cur.push(word);
    const w = String(word.word || '');
    const curW = flushWidth(cur);
    if (/[.!?。！？…]$/u.test(w)) {
      clauses.push(cur);
      cur = [];
    } else if (/[，；：,;:]$/u.test(w) && curW >= 4.5) {
      clauses.push(cur);
      cur = [];
    } else if (/[、]$/u.test(w) && curW >= 9) {
      clauses.push(cur);
      cur = [];
    }
  }
  if (cur.length) clauses.push(cur);

  // Merge tiny dangling stub clauses (<= 3 units) with their previous clause ONLY within the same sentence
  const mergedClauses = [];
  for (const clause of clauses) {
    const prev = mergedClauses.at(-1);
    const prevEndsSentence = prev && /[.!?。！？…]$/u.test(String(prev.at(-1)?.word || ''));
    const gapBetween = prev ? (Number(clause[0]?.startMs) - Number(prev.at(-1)?.endMs)) : Infinity;
    if (prev && !prevEndsSentence && gapBetween < 380
        && flushWidth(clause) <= 3.2
        && flushWidth(prev) + flushWidth(clause) <= cueMaxUnits + 2) {
      mergedClauses[mergedClauses.length - 1] = [...prev, ...clause];
    } else {
      mergedClauses.push(clause);
    }
  }

  // Step 2: Balance any over-long clause at natural phrase/pause boundaries and emit absolute-timed cues
  const captions = [];
  for (const clause of mergedClauses) {
    for (const group of splitLongClause(clause, cueMaxUnits, cueMaxWords, cueMaxDurationMs)) {
      const absolute = group.map((word) => ({
        ...word,
        startMs: word.startMs + voiceover.startMs,
        endMs: word.endMs + voiceover.startMs,
      }));
      const text = joinCaptionText(group);
      captions.push({
        id: `cap_${voiceover.id}_${captions.length}`,
        voiceoverId: voiceover.id,
        sceneId: voiceover.sceneId,
        startMs: absolute[0].startMs,
        endMs: absolute.at(-1).endMs,
        text,
        words: absolute,
        alignment,
        ...(resolvedSpeaker ? { speaker: resolvedSpeaker } : {}),
        ...(resolvedSpeakerName ? { speakerName: resolvedSpeakerName } : {}),
      });
    }
  }
  return captions;
}

export function parseSubtitles(text) {
  const source = String(text).replace(/^\uFEFF/, '').replace(/\r/g, '').replace(/^WEBVTT[^\n]*\n/, '');
  const time = (raw) => { const parts = raw.replace(',', '.').split(':').map(Number); return Math.round((parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1]) * 1000); };
  const captions = [];
  for (const block of source.split(/\n\s*\n/)) {
    const lines = block.trim().split('\n'); const index = lines.findIndex((line) => line.includes('-->'));
    if (index < 0) continue;
    const match = /((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})/.exec(lines[index]);
    if (!match) throw new Error('Invalid subtitle timing.');
    const startMs = time(match[1]), endMs = time(match[2]);
    if (!(endMs > startMs)) throw new Error('Subtitle end must follow its start.');
    const content = lines.slice(index + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    const tokens = scriptWords(content);
    captions.push({ id: `cap_import_${captions.length}`, startMs, endMs, text: content, alignment: 'subtitle-estimated',
      words: tokens.map((word, i) => ({ word, startMs: Math.round(startMs + i / tokens.length * (endMs - startMs)), endMs: Math.round(startMs + (i + 1) / tokens.length * (endMs - startMs)), emphasis: false })) });
  }
  return captions.sort((a, b) => a.startMs - b.startMs);
}

export function silenceCuts(samples, sampleRate = 48000, options = {}) {
  const regions = speechRegions(samples, sampleRate, options);
  const cuts = [];
  for (let i = 1; i < regions.length; i++) {
    const startMs = regions[i - 1].endMs, endMs = regions[i].startMs;
    if (endMs - startMs > 450) cuts.push({ startMs: startMs + 90, endMs: endMs - 90, reason: 'silence' });
  }
  return cuts;
}


export function formatSrtTime(ms) {
  const totalMs = Math.max(0, Math.round(Number(ms) || 0));
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const seconds = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function exportSrt(captions = []) {
  return captions
    .filter((cue) => cue && String(cue.text || '').trim().length > 0)
    .map((cue, index) => `${index + 1}\n${formatSrtTime(cue.startMs)} --> ${formatSrtTime(cue.endMs)}\n${String(cue.text).trim()}`)
    .join('\n\n')
    .concat(captions.length ? '\n' : '');
}
