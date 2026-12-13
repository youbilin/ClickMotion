/**
 * ClickVideo v11 One-Take Human Voice Splitter (`split-take`).
 *
 * Matches a single read-aloud recording against `project.script.blocks` so a speaker
 * can read naturally and re-read any flubbed sentence in one take: keeps the LAST clean
 * take of every block, slices trimmed audio segments into `audio/voice/`, attaches them
 * to voiceovers, and aligns scenes + word cues automatically.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { alignKnownScript, captionsForVoiceover, parseNarrationMarkup, resolveCuesFromWords } from '../../core/captions.js';
import { createProject } from '../../core/model.js';
import { buildTimeline } from '../../core/motion-engine.js';
import { readProject, resolveProjectAsset, writeProject } from '../workspace.mjs';
import { decodeAudio, defaultFfmpegBinary, probeMedia, runMediaCommand } from '../render/media.mjs';
import { alignProjectVoiceovers } from './tts.mjs';

function normalizeAtoms(text) {
  const atoms = [];
  const raw = String(text || '').normalize('NFKC').toLowerCase();
  const re = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]|[a-z0-9]+/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    atoms.push(m[0]);
  }
  return atoms;
}

function orderedMatchScore(blockAtoms, windowAtoms) {
  if (!blockAtoms.length || !windowAtoms.length) return 0;
  let bi = 0;
  for (let wi = 0; wi < windowAtoms.length && bi < blockAtoms.length; wi += 1) {
    if (windowAtoms[wi] === blockAtoms[bi]) bi += 1;
  }
  return bi / blockAtoms.length;
}

function findBlockCandidates(blockAtoms, atomStream, searchStart, searchEnd) {
  const n = blockAtoms.length;
  if (!n || searchEnd - searchStart < Math.max(1, Math.floor(n * 0.45))) return [];
  const candidates = [];
  const minSpan = Math.max(1, Math.floor(n * 0.55));
  const maxSpan = Math.min(searchEnd - searchStart, Math.ceil(n * 1.45) + 3);

  for (let start = searchStart; start <= searchEnd - minSpan; start += 1) {
    if (atomStream[start].atom !== blockAtoms[0] && (start + 1 >= searchEnd || atomStream[start + 1].atom !== blockAtoms[0])) {
      continue;
    }
    let bestLocal = null;
    for (let end = Math.min(searchEnd, start + minSpan); end <= Math.min(searchEnd, start + maxSpan); end += 1) {
      const sliceAtoms = atomStream.slice(start, end).map((x) => x.atom);
      const coverage = orderedMatchScore(blockAtoms, sliceAtoms);
      const lenRatio = Math.min(sliceAtoms.length, n) / Math.max(sliceAtoms.length, n);
      const combined = coverage * 0.78 + lenRatio * 0.22;
      if (coverage >= 0.62 && (!bestLocal || combined > bestLocal.score)) {
        bestLocal = {
          atomStart: start,
          atomEnd: end,
          score: Math.round(combined * 1000) / 1000,
          coverage,
        };
      }
    }
    if (bestLocal) candidates.push(bestLocal);
  }

  // Merge overlapping candidate windows inside the same attempt and keep highest-scoring span per attempt
  const merged = [];
  for (const cand of candidates) {
    const prev = merged.at(-1);
    if (prev && cand.atomStart < prev.atomEnd) {
      if (cand.score > prev.score) merged[merged.length - 1] = cand;
    } else {
      merged.push(cand);
    }
  }
  return merged;
}

/**
 * Pure deterministic matcher locating the LAST clean take of every script block in order.
 */
export function splitVoiceTakeToBlocks({ transcriptWords = [], blocks = [], totalDurationMs = null } = {}) {
  const atomStream = [];
  for (let wIdx = 0; wIdx < transcriptWords.length; wIdx += 1) {
    const w = transcriptWords[wIdx];
    const wAtoms = normalizeAtoms(w?.word || '');
    const sMs = Math.max(0, Number(w?.startMs) || 0);
    const eMs = Math.max(sMs + 20, Number(w?.endMs) || sMs + 120);
    wAtoms.forEach((atom, aIdx) => {
      const t0 = sMs + (aIdx / Math.max(1, wAtoms.length)) * (eMs - sMs);
      const t1 = sMs + ((aIdx + 1) / Math.max(1, wAtoms.length)) * (eMs - sMs);
      atomStream.push({ atom, wordIndex: wIdx, startMs: Math.round(t0), endMs: Math.round(t1) });
    });
  }

  const parsedBlocks = blocks.map((blk, i) => ({
    blockId: blk.id || `b${i}`,
    sceneId: blk.sceneId || null,
    text: blk.text || '',
    plainText: parseNarrationMarkup(blk.text || '').plainText,
    atoms: normalizeAtoms(parseNarrationMarkup(blk.text || '').plainText),
  }));

  const segments = [];
  const unmatched = [];
  let cursor = 0;

  for (let i = 0; i < parsedBlocks.length; i += 1) {
    const blk = parsedBlocks[i];
    if (!blk.atoms.length) {
      unmatched.push(blk.blockId);
      continue;
    }

    // Upper bound stops cleanly where next block's earliest plausible match finishes,
    // allowing earlier retakes of block `i` to be skipped while never stealing block `i+1`.
    let limit = atomStream.length;
    for (let j = i + 1; j < parsedBlocks.length; j += 1) {
      const nextCands = findBlockCandidates(parsedBlocks[j].atoms, atomStream, cursor, atomStream.length);
      if (nextCands.length) {
        // Reserve room for the LAST match of next block so even whole-take restarts keep clean order
        limit = nextCands.at(-1).atomStart;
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
    const paddedStartMs = Math.max(0, rawStartMs - 80);
    const maxEndMs = Number.isFinite(Number(totalDurationMs)) ? Number(totalDurationMs) : rawEndMs + 140;
    const paddedEndMs = Math.min(maxEndMs, Math.max(paddedStartMs + 200, rawEndMs + 140));

    const sliceWords = transcriptWords
      .slice(atomStream[chosen.atomStart].wordIndex, atomStream[chosen.atomEnd - 1].wordIndex + 1)
      .map((w) => ({
        word: w.word,
        startMs: Math.max(0, Math.round((w.startMs || 0) - paddedStartMs)),
        endMs: Math.max(20, Math.round((w.endMs || 0) - paddedStartMs)),
      }));

    segments.push({
      blockId: blk.blockId,
      sceneId: blk.sceneId,
      text: blk.text,
      startMs: paddedStartMs,
      endMs: paddedEndMs,
      durationMs: Math.max(200, paddedEndMs - paddedStartMs),
      score: chosen.score,
      retakeSkipped: candidates.length > 1,
      words: sliceWords,
    });
    cursor = chosen.atomEnd;
  }

  return { segments, unmatched };
}

/**
 * Slices a single continuous voice recording into clean per-block WAV tracks via FFmpeg,
 * binds them to voiceovers + captions + resolved cues, and realigns project scenes cleanly.
 */
export async function applySplitTakeToProject(projectPath, {
  audioPath,
  transcriptWords = null,
  ffmpeg: ffBin = null,
  alignTimeline = true,
  signal,
} = {}) {
  const absAudio = resolve(audioPath);
  if (!existsSync(absAudio)) throw new Error(`Voice recording not found: ${absAudio}`);
  const { project, projectDir } = readProject(projectPath);
  if (!project.script?.blocks?.length) throw new Error('Project has no script blocks to split onto.');

  const ffmpeg = ffBin || defaultFfmpegBinary();
  const probed = await probeMedia(absAudio, { ffmpeg, signal });
  let words = Array.isArray(transcriptWords) && transcriptWords.length ? transcriptWords : null;
  if (!words) {
    const decoded = await decodeAudio(absAudio, { ffmpeg, sampleRate: 16000, channels: 1, signal });
    const fullText = project.script.blocks.map((b) => parseNarrationMarkup(b.text).plainText).join(' ');
    words = alignKnownScript(fullText, decoded.samples, decoded.sampleRate).words;
  }

  const split = splitVoiceTakeToBlocks({
    transcriptWords: words,
    blocks: project.script.blocks,
    totalDurationMs: probed.durationMs,
  });
  if (!split.segments.length) {
    throw new Error('Could not match any script block in the supplied recording.');
  }

  const voiceDir = resolveProjectAsset(projectDir, 'audio/voice');
  mkdirSync(voiceDir, { recursive: true });

  const voiceovers = [];
  const captions = [];
  const next = createProject(project);
  const timeline = buildTimeline(next);

  for (const seg of split.segments) {
    const fileName = `split_${seg.blockId}.wav`;
    const relSrc = `audio/voice/${fileName}`;
    const absDest = join(voiceDir, fileName);
    await runMediaCommand(ffmpeg, [
      '-v', 'error', '-y',
      '-ss', (seg.startMs / 1000).toFixed(3),
      '-t', (seg.durationMs / 1000).toFixed(3),
      '-i', absAudio,
      '-ac', '1', '-ar', '48000',
      absDest,
    ], { signal, timeoutMs: 30000 });

    const block = next.script.blocks.find((b) => b.id === seg.blockId);
    const sceneTiming = timeline.scenes.find((s) => s.id === seg.sceneId) || { startMs: 0 };
    const parsed = parseNarrationMarkup(seg.text || '');
    const cues = resolveCuesFromWords(parsed.cues, seg.words || [], seg.durationMs);
    const voId = `vo_split_${seg.blockId}`;
    if (block) {
      block.voiceoverId = voId;
      block.resolvedCues = cues;
      block.dubbingStatus = seg.retakeSkipped ? 'retaken' : 'recorded';
    }
    const startMs = Math.round((sceneTiming.startMs || 0) + 120);
    const voiceover = {
      id: voId,
      src: relSrc,
      origin: 'recorded',
      sceneId: seg.sceneId,
      blockId: seg.blockId,
      offsetMs: 120,
      startMs,
      durationMs: seg.durationMs,
      volume: 1,
      cues,
    };
    voiceovers.push(voiceover);
    captions.push(...captionsForVoiceover(voiceover, seg.words || [], {
      aspectRatio: next.canvas?.aspectRatio,
      width: next.canvas?.width,
      height: next.canvas?.height,
      alignment: Array.isArray(transcriptWords) ? 'provider' : 'vad-estimated',
    }));
  }

  next.tracks.audio.voiceovers = voiceovers;
  next.tracks.captions = captions;

  const aligned = alignTimeline ? alignProjectVoiceovers(next) : next;
  const saved = writeProject(projectDir, aligned, { expectedRevision: project.revision, updatedBy: 'split-take' });

  return {
    revision: saved.revision,
    matchedCount: split.segments.length,
    unmatched: split.unmatched,
    segments: split.segments.map(({ words: _w, ...rest }) => rest),
  };
}
