import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runMediaCommand } from '../render/media.mjs';
import {
  alignKnownScript, applyEmphasisToWords, parseNarrationMarkup, rejoinSubwordsWithScript, scriptWords,
} from './captions.js';

export const ALIGNERS = Object.freeze(['auto', 'paraformer', 'whisperx', 'estimated']);

export function localModels(aligner) {
  const models = {
    paraformer: process.env.CLICKMOTION_PARAFORMER_MODEL,
    whisperx: process.env.CLICKMOTION_WHISPERX_MODEL,
  };
  if (Object.hasOwn(models, aligner) && (!models[aligner] || !fs.existsSync(models[aligner]))) {
    throw new Error('Set CLICKMOTION_' + aligner.toUpperCase() + '_MODEL to a local model.');
  }
  return models;
}

const worker = fileURLToPath(new URL('./align-local.py', import.meta.url));
const key = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function validateWords(words, durationMs) {
  if (!Array.isArray(words) || !words.length) throw new Error('Alignment has no timed words.');
  let previous = 0;
  return words.map(({ word, startMs, endMs }) => {
    if (typeof word !== 'string' || !word.trim() || !Number.isFinite(startMs) || !Number.isFinite(endMs)
      || startMs < 0 || endMs < startMs || Math.round(startMs) < previous || Math.round(endMs) > durationMs) {
      throw new Error('Invalid or overlapping word timestamps.');
    }
    previous = Math.round(endMs);
    return { word: word.trim(), startMs: Math.round(startMs), endMs: previous };
  });
}

export function parseAlignment(engine, raw, durationMs) {
  if (engine === 'whisperx') {
    const words = raw.word_segments ?? raw.segments?.flatMap(segment => segment.words || []);
    if (!Array.isArray(words)) throw new Error('Missing WhisperX word segments.');
    return validateWords(words.filter(({ word }) => typeof word !== 'string' || key(word)).map(({ word, start, end }) => ({
      word, startMs: Number.isFinite(start) ? start * 1000 : NaN, endMs: Number.isFinite(end) ? end * 1000 : NaN,
    })), durationMs);
  }
  if (engine !== 'paraformer') throw new Error('Unknown alignment engine.');
  const { tokens, timestamps, durations } = raw;
  if (!Array.isArray(tokens) || !Array.isArray(timestamps) || tokens.length !== timestamps.length
    || timestamps.some(t => !Number.isFinite(t))
    || (durations?.length && (durations.length !== tokens.length || durations.some(t => !Number.isFinite(t))))) {
    throw new Error('Missing or invalid Paraformer token timestamps.');
  }
  return validateWords(tokens.map((token, i) => {
    const startMs = timestamps[i] * 1000;
    const endMs = durations?.length ? startMs + durations[i] * 1000
      : i + 1 < tokens.length ? timestamps[i + 1] * 1000 : durationMs;
    return { word: token.replace(/^▁|@@$/gu, ''), startMs, endMs };
  }), durationMs);
}

// Match normalized text exactly. Keep spelling, punctuation and emphasis from the script.
// Interpolate only when a model token crosses a script word boundary.
export function matchScript(words, text) {
  const source = scriptWords(parseNarrationMarkup(text).plainText);
  const letters = [];
  for (const { word, startMs, endMs } of words) {
    const chars = Array.from(key(word));
    const at = i => Math.round(startMs + (endMs - startMs) * i / chars.length);
    chars.forEach((char, i) => letters.push({ char, startMs: at(i), endMs: at(i + 1) }));
  }
  if (!letters.length || source.map(key).join('') !== letters.map(item => item.char).join('')) {
    throw new Error('Aligned words do not match the narration.');
  }
  let cursor = 0;
  const matched = source.map(word => {
    const startMs = letters[cursor].startMs;
    cursor += Array.from(key(word)).length;
    return { word, startMs, endMs: letters[cursor - 1].endMs, emphasis: false };
  });
  return applyEmphasisToWords(matched, text);
}

async function runLocal({ engine, model, text, samples, signal }) {
  const language = process.env.CLICKMOTION_ALIGN_LANGUAGE || (/\p{Script=Han}/u.test(text) ? 'zh' : 'en');
  const header = Buffer.from(JSON.stringify({ engine, model, language, text }) + '\n');
  const pcm = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const { stdout } = await runMediaCommand(process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3'),
    [worker], { input: Buffer.concat([header, pcm]), signal, timeoutMs: 120000, maxBytes: 8 * 1024 * 1024 });
  return JSON.parse(stdout.toString('utf8'));
}

export async function alignNarration({
  text, samples, sampleRate, aligner = 'auto', signal, matchTake, run = runLocal,
}) {
  signal?.throwIfAborted();
  if (!ALIGNERS.includes(aligner)) throw new Error('Unknown aligner. Choose ' + ALIGNERS.join(', ') + '.');
  if (sampleRate !== 16000 || !samples.length) throw new Error('Alignment needs nonempty 16 kHz mono PCM.');
  const models = localModels(aligner);
  const durationMs = Math.round(samples.length * 1000 / sampleRate);
  const engines = aligner === 'auto' ? Object.keys(models).filter(name => models[name])
    : aligner === 'estimated' ? [] : [aligner];
  const failed = [];
  for (const engine of engines) {
    const model = models[engine];
    if (aligner === 'auto' && (!model || !fs.existsSync(model))) {
      failed.push(engine);
      continue;
    }
    const plain = parseNarrationMarkup(text).plainText;
    try {
      const raw = await run({ engine, model, text: plain, samples, signal });
      signal?.throwIfAborted();
      const timed = parseAlignment(engine, raw, durationMs);
      // Paraformer can hear restarts. Keep them until the existing take matcher selects the final read.
      const words = matchTake && engine === 'paraformer'
        ? rejoinSubwordsWithScript(timed, plain) : matchScript(timed, text);
      const take = matchTake?.(words);
      return { words, take, durationMs, alignment: engine, failed };
    } catch (error) {
      signal?.throwIfAborted();
      if (aligner !== 'auto') {
        throw new Error(engine + ' alignment failed. Check the local model, Python runtime and timed transcript.', { cause: error });
      }
      failed.push(engine);
    }
  }
  return { ...alignKnownScript(text, samples, sampleRate), failed };
}
