import fs from 'node:fs';
import path from 'node:path';
import { defaultFfmpegBinary, runMediaCommand } from '../render/media.mjs';
import { parseNarrationMarkup, scriptWords, stripCueMarkup } from '../captions/captions.js';

function normalizeWord(w) {
  return String(w || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function buildAtoms(words) {
  const atoms = [];
  words.forEach((w, wordIndex) => {
    const norm = normalizeWord(w.word ?? w);
    if (!norm) return;
    // Expand CJK characters so matching works reliably for both ZH & EN
    const isAscii = /^[\x00-\x7f]+$/.test(norm);
    if (isAscii) {
      atoms.push({ atom: norm, wordIndex, startMs: w.startMs || 0, endMs: w.endMs || 0 });
    } else {
      for (const ch of norm) {
        atoms.push({ atom: ch, wordIndex, startMs: w.startMs || 0, endMs: w.endMs || 0 });
      }
    }
  });
  return atoms;
}

function findBlockCandidates(blockAtoms, streamAtoms, minStart, maxEnd) {
  if (!blockAtoms.length || !streamAtoms.length) return [];
  const first = blockAtoms[0].atom;
  const results = [];
  const len = blockAtoms.length;
  for (let i = minStart; i < Math.min(maxEnd, streamAtoms.length); i += 1) {
    if (streamAtoms[i].atom !== first) continue;
    let hits = 0;
    let sIdx = i;
    for (let k = 0; k < len && sIdx < maxEnd && sIdx < i + len * 2; k += 1) {
      const target = blockAtoms[k].atom;
      for (let look = sIdx; look < Math.min(maxEnd, sIdx + 3); look += 1) {
        if (streamAtoms[look].atom === target) {
          hits += 1;
          sIdx = look + 1;
          break;
        }
      }
    }
    const score = hits / len;
    if (score >= 0.55) {
      results.push({ atomStart: i, atomEnd: Math.max(i + 1, sIdx), score });
    }
  }
  return results;
}

/**
 * Matches one continuous human take (`transcriptWords`) against ordered script blocks,
 * automatically discarding restarts/stumbles by preferring the latest clean retake in window.
 */
export function splitVoiceTakeToBlocks({ transcriptWords = [], blocks = [], totalDurationMs = null } = {}) {
  const atomStream = buildAtoms(transcriptWords);
  const parsed = blocks.map((b, idx) => {
    const clean = stripCueMarkup(parseNarrationMarkup(b.text || b.narration || '').plainText);
    const words = scriptWords(clean);
    return {
      blockId: b.id || `seg_${idx + 1}`,
      text: b.text || b.narration || '',
      atoms: buildAtoms(words),
    };
  });

  const segments = [];
  const unmatched = [];
  let cursor = 0;

  for (let i = 0; i < parsed.length; i += 1) {
    const blk = parsed[i];
    if (!blk.atoms.length) {
      unmatched.push(blk.blockId);
      continue;
    }
    let limit = atomStream.length;
    for (let j = i + 1; j < parsed.length; j += 1) {
      const next = findBlockCandidates(parsed[j].atoms, atomStream, cursor, atomStream.length);
      if (next.length) {
        limit = next.at(-1).atomStart;
        break;
      }
    }
    const candidates = findBlockCandidates(blk.atoms, atomStream, cursor, limit);
    const chosen = candidates.at(-1) || findBlockCandidates(blk.atoms, atomStream, cursor, atomStream.length).at(-1);
    if (!chosen) {
      unmatched.push(blk.blockId);
      continue;
    }

    const rawStartMs = atomStream[chosen.atomStart].startMs;
    const rawEndMs = atomStream[chosen.atomEnd - 1].endMs;
    const paddedStartMs = Math.max(0, rawStartMs - 60);
    const maxEndMs = totalDurationMs != null && Number.isFinite(Number(totalDurationMs)) ? Number(totalDurationMs) : rawEndMs + 120;
    const paddedEndMs = Math.min(maxEndMs, Math.max(paddedStartMs + 250, rawEndMs + 120));

    const words = transcriptWords
      .slice(atomStream[chosen.atomStart].wordIndex, atomStream[chosen.atomEnd - 1].wordIndex + 1)
      .map((w) => ({
        word: w.word,
        startMs: Math.max(0, Math.round((w.startMs || 0) - paddedStartMs)),
        endMs: Math.max(0, Math.round((w.endMs || 0) - paddedStartMs)),
      }));

    segments.push({
      blockId: blk.blockId,
      text: blk.text,
      startMs: paddedStartMs,
      endMs: paddedEndMs,
      durationMs: paddedEndMs - paddedStartMs,
      score: chosen.score,
      retakeSkipped: candidates.length > 1,
      words,
    });
    cursor = chosen.atomEnd;
  }

  return { segments, unmatched };
}

export async function sliceTakeToWavFiles({
  audioPath,
  segments,
  outputDir,
  ffmpeg = defaultFfmpegBinary(),
  signal,
} = {}) {
  const absAudio = path.resolve(audioPath);
  const outDir = path.resolve(outputDir);
  fs.mkdirSync(outDir, { recursive: true });
  const results = [];

  for (const seg of segments) {
    const wavPath = path.join(outDir, `split_${seg.blockId}.wav`);
    await runMediaCommand(ffmpeg, [
      '-v', 'error', '-y',
      '-ss', (seg.startMs / 1000).toFixed(3),
      '-t', (seg.durationMs / 1000).toFixed(3),
      '-i', absAudio,
      '-ac', '1', '-ar', '48000',
      wavPath,
    ], { signal, timeoutMs: 30000 });
    results.push({ ...seg, wavPath });
  }
  return results;
}
