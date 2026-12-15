import fs from 'node:fs';
import path from 'node:path';
import {
  applyEmphasisToWords,
  captionsForVoiceover,
  exportSrt,
  parseNarrationMarkup,
  resolveCuesFromWords,
  restorePunctuationFromScript,
  stripCueMarkup,
} from '../captions/captions.js';
import { ALIGNERS, alignNarration, localModels, matchScript, validateWords } from '../captions/forced-aligner.mjs';
import { decodeAudio, defaultFfmpegBinary, probeMedia } from '../render/media.mjs';
import { sliceTakeToWavFiles, splitVoiceTakeToBlocks } from './split-take.mjs';
import { resolveTtsConfig } from './providers/index.mjs';
import { synthesizeSpeech } from './tts.mjs';

export const VOICE_ALIGNERS = Object.freeze([...ALIGNERS, 'provider']);

/**
 * Generates or aligns spoken narration for every segment in `script.json`,
 * emits per-block WAV files, word-level captions, resolved `[cue:id]` timestamps,
 * and `captions.srt`.
 */
export async function voiceAndCaptions({
  script,
  workspaceDir,
  mode = 'tts',
  provider = 'synthetic',
  audioPath = null,
  transcriptWords = null,
  aligner = 'auto',
  voice,
  speed = 1,
  captionStyle = null,
  aspectRatio = null,
  baseUrl,
  apiKey,
  model,
  language,
  instructions,
  responseFormat,
  timeoutMs,
  ffmpeg = defaultFfmpegBinary(),
  signal,
} = {}) {
  if (!script || !Array.isArray(script.segments) || script.segments.length === 0) {
    throw new Error('voice_and_captions requires a valid script with at least 1 segment.');
  }
  if (!VOICE_ALIGNERS.includes(aligner)) throw new Error('Unknown aligner. Choose ' + VOICE_ALIGNERS.join(', ') + '.');
  if (aligner === 'provider' && mode !== 'tts') throw new Error('Provider alignment is only available in TTS mode.');

  const outRoot = path.resolve(workspaceDir || process.cwd());
  const voiceDir = path.join(outRoot, 'audio', 'voice');
  fs.mkdirSync(voiceDir, { recursive: true });

  const resolvedAspect = aspectRatio || script.aspectRatio || '16:9';
  const resolvedCaptionStyle = captionStyle || script.captionStyle || 'editorial-serif';
  let usage;
  const voiceovers = [];
  const captions = [];
  const resolvedCues = {};
  const updatedSegments = [];
  const alignmentFallbacks = new Set();
  async function align(text, decoded, matchTake) {
    const aligned = await alignNarration({ text, ...decoded, aligner, signal, matchTake });
    aligned.failed.forEach(engine => alignmentFallbacks.add(engine));
    return aligned;
  }

  if (mode === 'split-take') {
    if (!audioPath || !fs.existsSync(path.resolve(audioPath))) {
      throw new Error(`split-take mode requires an existing audioPath (got: ${audioPath})`);
    }
    const absAudio = path.resolve(audioPath);
    const probed = await probeMedia(absAudio, { signal });
    const splitWords = transcript => splitVoiceTakeToBlocks({
      transcriptWords: transcript,
      blocks: script.segments,
      totalDurationMs: probed.durationMs,
    });
    function matchTake(transcript) {
      const result = splitWords(transcript);
      const byId = new Map(result.segments.map(segment => [segment.blockId, segment]));
      for (const seg of script.segments) {
        if (!parseNarrationMarkup(seg.narration).plainText) continue;
        const segment = byId.get(seg.id);
        if (!segment) throw new Error('No matching take for a spoken segment.');
        segment.words = matchScript(segment.words, seg.narration);
      }
      return result;
    }
    let take;
    let alignment = 'split-take';
    let words = Array.isArray(transcriptWords) && transcriptWords.length
      ? validateWords(transcriptWords, probed.durationMs) : null;
    if (!words) {
      const decoded = await decodeAudio(absAudio, { ffmpeg, sampleRate: 16000, channels: 1, signal });
      const combinedText = script.segments.map((s) => stripCueMarkup(parseNarrationMarkup(s.narration || '').plainText)).join(' ');
      ({ words, alignment, take } = await align(combinedText, decoded, matchTake));
    }

    const split = take || splitWords(words);
    const sliced = await sliceTakeToWavFiles({
      audioPath: absAudio,
      segments: split.segments,
      outputDir: voiceDir,
      ffmpeg,
      signal,
    });
    const byId = new Map(sliced.map((s) => [s.blockId, s]));

    let timelineCursorMs = 0;
    for (const seg of script.segments) {
      const match = byId.get(seg.id);
      const parsed = parseNarrationMarkup(seg.narration || '');
      const durationMs = match ? Math.max(seg.durationMs || 1500, match.durationMs + 300) : Math.max(1500, seg.durationMs || 3000);
      const startMs = timelineCursorMs;

      if (match) {
        const cleanPlain = stripCueMarkup(parsed.plainText);
        const restored = take ? match.words : applyEmphasisToWords(
          restorePunctuationFromScript(match.words, cleanPlain),
          parsed.withoutCues,
        );
        const segCues = resolveCuesFromWords(parsed.cues, restored, match.durationMs).map((c) => ({
          ...c,
          absoluteAtMs: startMs + c.atMs,
        }));
        resolvedCues[seg.id] = segCues;
        const vo = {
          id: `vo_${seg.id}`,
          segmentId: seg.id,
          startMs,
          durationMs: match.durationMs,
          wavPath: match.wavPath,
          retakeSkipped: match.retakeSkipped,
          alignment,
        };
        voiceovers.push(vo);
        captions.push(
          ...captionsForVoiceover(
            { id: vo.id, sceneId: seg.id, startMs },
            restored,
            { aspectRatio: resolvedAspect, alignment },
          ),
        );
      }

      updatedSegments.push({
        ...seg,
        startMs,
        durationMs,
        endMs: startMs + durationMs,
        resolvedCues: resolvedCues[seg.id] || [],
      });
      timelineCursorMs += durationMs;
    }
  } else {
    provider = resolveTtsConfig(provider, { model, voice, speed, responseFormat, timeoutMs }).provider;
    // Detect missing explicit model paths before spending a synthesis request.
    localModels(aligner);
    // Do not replace any previous take when a later segment fails or is cancelled.
    const staging = fs.mkdtempSync(path.join(voiceDir, '.take-'));
    try {
      let timelineCursorMs = 0;
      for (const seg of script.segments) {
        const parsed = parseNarrationMarkup(seg.narration || '');
        const cleanPlain = stripCueMarkup(parsed.plainText);
        const startMs = timelineCursorMs;

        if (!cleanPlain) {
          const durationMs = Math.max(1200, Number(seg.durationMs) || 3000);
          updatedSegments.push({ ...seg, startMs, durationMs, endMs: startMs + durationMs, resolvedCues: [] });
          timelineCursorMs += durationMs;
          continue;
        }

        const wavPath = path.join(voiceDir, `${seg.id}.wav`);
        const stagedPath = path.join(staging, voiceovers.length + '.wav');
        const speech = await synthesizeSpeech({
          text: seg.narration,
          outputPath: stagedPath,
          wordTimestamps: aligner === 'provider',
          provider,
          voice,
          speed,
          baseUrl,
          apiKey,
          model,
          language,
          instructions,
          responseFormat,
          timeoutMs,
          ffmpeg,
          signal,
        });

        if (speech.usage) {
          usage ??= {};
          for (const field of ['characters', 'utf8Bytes', 'estimatedUsd']) {
            if (Number.isFinite(speech.usage[field])) usage[field] = (usage[field] ?? 0) + speech.usage[field];
          }
        }
        const aligned = aligner === 'provider'
          ? { words: speech.words, durationMs: speech.durationMs, alignment: 'provider' }
          : await align(parsed.withoutCues, await decodeAudio(stagedPath, { ffmpeg, sampleRate: 16000, channels: 1, signal }));
        const segDurationMs = Math.max(seg.durationMs || 1500, aligned.durationMs + 350);
        const segCues = resolveCuesFromWords(parsed.cues, aligned.words, aligned.durationMs).map((c) => ({
          ...c,
          absoluteAtMs: startMs + c.atMs,
        }));
        resolvedCues[seg.id] = segCues;

        const vo = {
          id: `vo_${seg.id}`,
          segmentId: seg.id,
          startMs,
          durationMs: aligned.durationMs,
          wavPath,
          provider: speech.provider,
          model: speech.model,
          voice: speech.voice,
          alignment: aligned.alignment,
        };
        voiceovers.push(vo);
        captions.push(
          ...captionsForVoiceover(
            { id: vo.id, sceneId: seg.id, startMs },
            aligned.words,
            { aspectRatio: resolvedAspect, alignment: aligned.alignment },
          ),
        );

        updatedSegments.push({
          ...seg,
          startMs,
          durationMs: segDurationMs,
          endMs: startMs + segDurationMs,
          resolvedCues: segCues,
        });
        timelineCursorMs += segDurationMs;
      }
      signal?.throwIfAborted();
      voiceovers.forEach(({ wavPath }, index) => fs.renameSync(path.join(staging, index + '.wav'), wavPath));
    } finally {
      fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  const srtPath = path.join(outRoot, 'captions.srt');
  fs.writeFileSync(srtPath, exportSrt(captions), 'utf8');

  const updatedScript = {
    ...script,
    aspectRatio: resolvedAspect,
    captionStyle: resolvedCaptionStyle,
    segments: updatedSegments,
  };

  const voiceManifestPath = path.join(outRoot, 'voice-manifest.json');
  fs.writeFileSync(voiceManifestPath, JSON.stringify({
    mode,
    provider,
    usage,
    alignmentFallbacks: [...alignmentFallbacks],
    captionStyle: resolvedCaptionStyle,
    totalDurationMs: updatedSegments.at(-1)?.endMs || 0,
    voiceovers,
    captions,
    resolvedCues,
  }, null, 2), 'utf8');

  return {
    provider,
    usage,
    alignmentFallbacks: [...alignmentFallbacks],
    voiceovers,
    captions,
    resolvedCues,
    srtPath,
    voiceManifestPath,
    updatedScript,
  };
}
