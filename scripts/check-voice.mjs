import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import {
  alignKnownScript, parseNarrationMarkup, parseSubtitles, resolveCuesFromWords,
} from '../apps/motion-engine/src/captions/captions.js';
import { validateWords } from '../apps/motion-engine/src/captions/forced-aligner.mjs';
import { decodeAudio, probeMedia } from '../apps/motion-engine/src/render/media.mjs';

// One fixed, non-private utterance per run. Never read a user's project script.
const narration = '你好，欢迎体验智能配音。点击 [cue:api]**API**，查看字幕。';

export function levels(samples) {
  let peak = 0, power = 0, fullScaleSamples = 0;
  for (const sample of samples) {
    peak = Math.max(peak, Math.abs(sample));
    power += sample ** 2;
    if (sample <= -1 || sample >= 32767 / 32768) fullScaleSamples++;
  }
  const rms = Math.sqrt(power / samples.length);
  assert.ok(Number.isFinite(rms) && rms > 0.001, 'Empty, silent or invalid speech (RMS must exceed -60 dBFS)');
  assert.ok(fullScaleSamples / samples.length < 0.001, 'At least 0.1% of samples hit full scale');
  const db = value => Number((20 * Math.log10(value)).toFixed(2));
  return { peakDbfs: db(peak), rmsDbfs: db(rms), fullScaleSamples };
}

export async function checkVoice(args, parent = '.tmp') {
  let live = false;
  const options = { provider: 'synthetic', aligner: 'auto' };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--live') live = true;
    else if (['--provider', '--aligner'].includes(flag) && args[i + 1] && !args[i + 1].startsWith('--')) {
      options[flag.slice(2)] = args[++i];
    } else throw new Error('Expected --provider <id>, --aligner <id> or --live. Configure services via environment.');
  }
  assert.ok(options.provider === 'synthetic' || live, 'Add --live to contact the configured speech service. Charges may apply.');
  fs.mkdirSync(parent, { recursive: true });
  const workspaceDir = fs.mkdtempSync(path.resolve(parent, 'voice-check-'));
  const start = performance.now();
  const { structuredContent: result } = await handleToolCall('voice_and_captions', {
    ...options, workspaceDir, script: { segments: [{ id: 'demo', narration }] },
  });
  const elapsedMs = Math.round(performance.now() - start);
  const { voiceovers, captions } = JSON.parse(fs.readFileSync(result.voiceManifestPath));
  assert.equal(voiceovers.length, 1);
  const { wavPath, model, voice, alignment, durationMs } = voiceovers[0];
  const { streams, durationMs: probed } = await probeMedia(wavPath);
  assert.equal(streams.length, 1);
  const { codec_name: codec, sample_rate, channels } = streams[0];
  const sampleRate = Number(sample_rate);
  assert.deepEqual([codec, sampleRate, channels], ['pcm_s16le', 48000, 1]);
  const decoded = await decodeAudio(wavPath);
  assert.ok(durationMs > 0 && Math.abs(probed - durationMs) <= 1 && Math.abs(decoded.durationMs - durationMs) <= 1);
  const words = captions.flatMap(c => c.words);
  validateWords(words, durationMs);
  const anchor = words.find(w => w.word.startsWith('API') && w.emphasis);
  const cue = result.resolvedCues.demo[0];
  assert.ok(anchor && anchor.startMs > 0 && anchor.endMs > anchor.startMs);
  assert.deepEqual([cue.id, cue.atMs, cue.absoluteAtMs], ['api', anchor.startMs, anchor.startMs]);
  const srt = parseSubtitles(fs.readFileSync(result.srtPath, 'utf8'));
  const timings = list => list.map(c => [c.startMs, c.endMs, c.text]);
  assert.deepEqual(timings(srt), timings(captions));
  const report = { provider: result.provider, model, voice, usage: result.usage, elapsedMs, durationMs,
    codec, sampleRate, channels, ...levels(decoded.samples), requestedAligner: options.aligner, alignment,
    alignmentFallbacks: result.alignmentFallbacks, words: words.length, captions: captions.length, cueMs: cue.atMs };
  if (!alignment.endsWith('-estimated')) {
    // Compare against the same recording without issuing another TTS request.
    const { samples, sampleRate } = await decodeAudio(wavPath, { sampleRate: 16000 });
    const parsed = parseNarrationMarkup(narration);
    const estimate = alignKnownScript(parsed.withoutCues, samples, sampleRate);
    report.estimatedCueMs = resolveCuesFromWords(parsed.cues, estimate.words, durationMs)[0].atMs;
    report.cueDeltaMs = cue.atMs - report.estimatedCueMs;
  }
  fs.writeFileSync(path.join(workspaceDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  return { workspaceDir, report };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { workspaceDir, report } = await checkVoice(process.argv.slice(2));
  console.log(workspaceDir, report);
}
