import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import { alignNarration, matchScript, parseAlignment, validateWords } from '../apps/motion-engine/src/captions/forced-aligner.mjs';
import { pcmToWav } from '../apps/motion-engine/src/render/media.mjs';
import { voiceAndCaptions } from '../apps/motion-engine/src/voice/index.mjs';
import { splitVoiceTakeToBlocks } from '../apps/motion-engine/src/voice/split-take.mjs';

const mixed = '你好，[cue:api] **API**。';
const audio = { text: mixed, samples: new Float32Array(16000), sampleRate: 16000 };
const para = { tokens: ['你', '好', '▁a@@', 'p@@', 'i'], timestamps: [0.02, 0.13, 0.35, 0.5, 0.7], durations: [0.11, 0.17, 0.15, 0.2, 0.2] };
const whisper = { word_segments: [{ word: '你好', start: 0.02, end: 0.3 }, { word: 'api', start: 0.35, end: 0.9 }] };

function setEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    t.after(() => {
      if (old == null) delete process.env[name];
      else process.env[name] = old;
    });
    if (value == null) delete process.env[name];
    else process.env[name] = value;
  }
}

function workDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'align-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Paraformer and WhisperX restore mixed narration, source case, emphasis and punctuation across token boundaries', () => {
  const expected = [
    { word: '你好，', startMs: 20, endMs: 300, emphasis: false },
    { word: 'API。', startMs: 350, endMs: 900, emphasis: true },
  ];
  assert.deepEqual(matchScript(parseAlignment('paraformer', para, 1000), mixed), expected);
  assert.deepEqual(matchScript(parseAlignment('whisperx', whisper, 1000), mixed), expected);
  const raw = { segments: [{ words: [{ word: '你好API', start: 0, end: 1 }] }] };
  const matched = matchScript(parseAlignment('whisperx', raw, 1000), mixed);
  assert.equal(matched[0].endMs, 400);
  assert.equal(matched[1].startMs, 400);
  assert.throws(() => matchScript(expected, '再见'), /do not match/);
});

test('rejects missing, overlapping, reversed, nonfinite and out-of-bounds timings', () => {
  for (const [start, end] of [[-1, 1], [1, 0.2], [0.5, 1.2], [null, 1], [0, NaN], [0, undefined]]) {
    assert.throws(() => parseAlignment('whisperx', { word_segments: [{ word: 'A', start, end }] }, 1000), /timestamps/);
  }
  assert.throws(() => parseAlignment('paraformer', { tokens: ['A'], timestamps: [] }, 1000), /timestamps/);
  assert.throws(() => parseAlignment('paraformer', { ...para, durations: [0.5, 0.1, 0.1, 0.1, 0.1] }, 1000), /timestamps/);
  assert.equal(parseAlignment('paraformer', { ...para, durations: [] }, 1000).at(-1).endMs, 1000);
  assert.throws(() => validateWords([], 1000), /no timed words/);
});

test('auto tries configured local engines in order, labels estimation, and propagates cancellation', async t => {
  const dir = workDir(t);
  setEnv(t, { CLICKMOTION_PARAFORMER_MODEL: dir, CLICKMOTION_WHISPERX_MODEL: dir });
  const run = async ({ engine }) => engine === 'paraformer' ? {} : whisper;
  const result = await alignNarration({ ...audio, run });
  assert.deepEqual(result.failed, ['paraformer']);
  assert.equal(result.alignment, 'whisperx');
  const fallback = await alignNarration({ ...audio, run: async () => ({}) });
  assert.equal(fallback.alignment, 'duration-estimated');
  assert.deepEqual(fallback.failed, ['paraformer', 'whisperx']);
  await assert.rejects(alignNarration({ ...audio, aligner: 'paraformer', run }), /alignment failed/);
  const controller = new AbortController();
  await assert.rejects(alignNarration({ ...audio, signal: controller.signal, run: async () => controller.abort() }), { name: 'AbortError' });
  setEnv(t, { CLICKMOTION_PARAFORMER_MODEL: undefined });
  await assert.rejects(alignNarration({ ...audio, aligner: 'paraformer' }), /CLICKMOTION_PARAFORMER_MODEL/);
});

test('Python worker carries PCM to local adapters and MCP writes actual cue offsets for both engines', async t => {
  const dir = workDir(t);
  // No model packages or network needed. These tiny stand-ins check the worker protocol.
  fs.writeFileSync(path.join(dir, 'numpy.py'), 'def frombuffer(raw, dtype):\n    assert dtype == "<f4" and len(raw) >= 64000\n    return [0] * (len(raw) // 4)\n');
  fs.writeFileSync(path.join(dir, 'whisperx.py'), [
    'def load_align_model(language_code, device, model_name, model_cache_only):',
    '    assert language_code == "zh" and model_cache_only and device == "cpu"',
    '    return 1, {}',
    'def align(transcript, aligner, metadata, samples, device):',
    '    assert transcript[0]["text"] == "你好， API。" and transcript[0]["end"] == len(samples)/16000',
    '    print("model output")',
    '    return ' + JSON.stringify(whisper),
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'sherpa_onnx.py'), [
    'from types import SimpleNamespace',
    'class OfflineRecognizer:',
    '    @staticmethod',
    '    def from_paraformer(paraformer, tokens, num_threads, provider):',
    '        assert tokens.endswith("tokens.txt") and provider == "cpu"',
    '        return OfflineRecognizer()',
    '    def create_stream(self): return self',
    '    def accept_waveform(self, rate, samples): assert rate == 16000 and len(samples) > 0',
    '    def decode_stream(self, stream): stream.result = SimpleNamespace(**' + JSON.stringify(para) + ')',
  ].join('\n'));
  setEnv(t, { PYTHONPATH: dir, CLICKMOTION_ALIGN_LANGUAGE: 'zh', CLICKMOTION_WHISPERX_MODEL: dir, CLICKMOTION_PARAFORMER_MODEL: dir });
  const script = { segments: [{ id: 'a', narration: mixed }, { id: 'b', narration: mixed }] };
  for (const aligner of ['whisperx', 'paraformer']) {
    const { structuredContent: result } = await handleToolCall('voice_and_captions', { workspaceDir: dir, script, aligner });
    assert.deepEqual(result.alignments, [aligner]);
    const { captions, voiceovers, resolvedCues } = JSON.parse(fs.readFileSync(result.voiceManifestPath));
    assert.equal(resolvedCues.b[0].absoluteAtMs, voiceovers[1].startMs + 350);
    assert.equal(captions[0].alignment, aligner);
    assert.equal(captions[0].words.at(-1).emphasis, true);
    assert.ok(captions.every((c, i) => c.startMs <= c.endMs && (!i || captions[i - 1].endMs <= c.startMs)));
  }
  const take = path.join(dir, 'take.wav');
  fs.writeFileSync(take, pcmToWav(audio.samples, { sampleRate: 16000 }));
  const split = await voiceAndCaptions({
    workspaceDir: dir, script: { segments: [script.segments[0]] }, mode: 'split-take', audioPath: take, aligner: 'paraformer',
  });
  assert.equal(split.voiceovers[0].alignment, 'paraformer');
  assert.equal(split.resolvedCues.a[0].atMs, 350);
  assert.equal(split.captions[0].words.at(-1).emphasis, true);
  const mismatch = { workspaceDir: dir, script: { segments: [{ id: 'x', narration: '无关文本' }] }, mode: 'split-take', audioPath: take };
  await assert.rejects(voiceAndCaptions({ ...mismatch, aligner: 'paraformer' }), /alignment failed/);
  setEnv(t, { CLICKMOTION_WHISPERX_MODEL: undefined });
  const estimated = await voiceAndCaptions(mismatch);
  assert.deepEqual(estimated.alignmentFallbacks, ['paraformer']);
  assert.equal(estimated.voiceovers[0].alignment, 'duration-estimated');
});

test('short human takes respect media end and optional duration does not truncate to zero', () => {
  const words = [{ word: 'Hi', startMs: 10, endMs: 90 }];
  const args = { transcriptWords: words, blocks: [{ id: 'intro', narration: 'Hi' }] };
  assert.equal(splitVoiceTakeToBlocks({ ...args, totalDurationMs: 100 }).segments[0].durationMs, 100);
  assert.equal(splitVoiceTakeToBlocks(args).segments[0].endMs, 210);
});
