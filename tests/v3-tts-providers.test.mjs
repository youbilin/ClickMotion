import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { handleToolCall, TOOLS } from '../apps/motion-engine/mcp/server.mjs';
import { pcmToWav, probeMedia, runMediaCommand } from '../apps/motion-engine/src/render/media.mjs';
import { voiceAndCaptions } from '../apps/motion-engine/src/voice/index.mjs';
import { synthesizeSpeech } from '../apps/motion-engine/src/voice/tts.mjs';
import { resolveTtsConfig, TTS_PROVIDER_IDS } from '../apps/motion-engine/src/voice/providers/index.mjs';
import { checkVoice, levels } from '../scripts/check-voice.mjs';

const wav = pcmToWav(Float32Array.from({ length: 12000 }, (_, i) => Math.sin(i / 20) / 2), { sampleRate: 24000 });
const script = { segments: [{ id: 'intro', narration: '你好 [cue:api] **API** [pause:200ms]。' }] };
const fakeKey = 'test-only-credential';

function environment(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const old = process.env[name];
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

async function fixture(t, respond) {
  const requests = [];
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-tts-'));
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const data of req) chunks.push(data);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    requests.push({ path: req.url, headers: req.headers, body });
    if (respond) respond(res, requests.length, body, baseUrl);
    else res.end(wav);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });
  const outputPath = path.join(workspaceDir, 'audio.wav');
  const speak = opts => synthesizeSpeech({ baseUrl, outputPath, text: script.segments[0].narration, ...opts });
  return { requests, baseUrl, workspaceDir, outputPath, speak };
}

test('MCP keeps six tools, exposes the registered voices and reads endpoint credentials only from environment', async t => {
  const { baseUrl, workspaceDir, requests } = await fixture(t);
  const schema = TOOLS.find(x => x.name === 'voice_and_captions').inputSchema.properties;
  assert.equal(TOOLS.length, 6);
  assert.deepEqual(schema.provider.enum, TTS_PROVIDER_IDS);
  assert.equal(schema.apiKey, undefined);
  assert.equal(schema.baseUrl, undefined);
  environment(t, {
    CLICKMOTION_QWEN_BASE_URL: baseUrl + '/v1/',
    CLICKMOTION_QWEN_API_KEY: undefined, CLICKMOTION_TTS_API_KEY: fakeKey,
    OPENAI_API_KEY: fakeKey, DASHSCOPE_API_KEY: fakeKey,
  });
  const args = { script, workspaceDir, provider: 'qwen3-tts-local', language: 'Chinese', instructions: '轻松', speed: '1.2' };
  await assert.rejects(handleToolCall('voice_and_captions', { ...args, baseUrl }), /environment/);
  const { structuredContent: result } = await handleToolCall('voice_and_captions', args);
  assert.equal(result.voiceoverCount, 1);
  assert.equal(result.resolvedCues.intro[0].id, 'api');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, '/v1/audio/speech');
  assert.equal(requests[0].headers.authorization, undefined);
  assert.deepEqual(requests[0].body, {
    model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', voice: 'vivian', input: '你好 API 。',
    speed: 1.2, response_format: 'wav', language: 'Chinese', instructions: '轻松',
  });
  const manifest = JSON.parse(fs.readFileSync(result.voiceManifestPath));
  assert.equal(manifest.voiceovers[0].voice, 'vivian');
  assert.match(fs.readFileSync(result.srtPath, 'utf8'), /API/);
  assert.doesNotMatch(JSON.stringify([manifest, result]), /test-only-credential|127\.0\.0\.1/);
  const media = await probeMedia(manifest.voiceovers[0].wavPath);
  assert.equal(media.durationMs, 500);
  assert.equal(media.streams[0].channels, 1);
  assert.equal(media.streams[0].sample_rate, '48000');
});

test('generic speech gateway accepts complete URL, service-specific key, custom model and raw PCM', async t => {
  const { requests, baseUrl, speak, outputPath } = await fixture(t, res => res.end(wav.subarray(44)));
  environment(t, { OPENAI_API_KEY: fakeKey, CLICKMOTION_TTS_API_KEY: undefined });
  const provider = 'openai-compatible';
  const options = { provider, model: 'self-hosted', voice: 'reader', responseFormat: 'pcm' };
  await speak({ ...options, baseUrl: baseUrl + '/proxy/v1/audio/speech/' });
  assert.equal(requests[0].path, '/proxy/v1/audio/speech');
  assert.equal(requests[0].headers.authorization, undefined);
  assert.deepEqual(requests[0].body, {
    input: '你好 API 。', model: 'self-hosted', voice: 'reader', speed: 1, response_format: 'pcm',
  });
  await speak({ ...options, apiKey: fakeKey });
  assert.equal(requests[1].headers.authorization, 'Bearer ' + fakeKey);
  assert.equal((await probeMedia(outputPath)).durationMs, 500);
});

test('CLI drives a keyless Kokoro speech server with environment defaults and numeric arguments', async t => {
  const { requests, workspaceDir, baseUrl } = await fixture(t);
  environment(t, { CLICKMOTION_KOKORO_BASE_URL: baseUrl, CLICKMOTION_KOKORO_MODEL: 'kokoro-zh', CLICKMOTION_KOKORO_API_KEY: undefined });
  fs.writeFileSync(path.join(workspaceDir, 'script.json'), JSON.stringify(script));
  const { stdout } = await runMediaCommand(process.execPath, [
    'apps/motion-engine/src/cli.mjs', 'voice', '--workspaceDir', workspaceDir, '--provider', 'kokoro-local', '--speed', '1.1',
  ]);
  assert.equal(JSON.parse(stdout).provider, 'kokoro-local');
  assert.equal(requests[0].body.model, 'kokoro-zh');
  assert.equal(requests[0].body.voice, 'zf_094');
  assert.equal(requests[0].body.speed, 1.1);
  assert.equal(requests[0].headers.authorization, undefined);
});

test('Bailian selects the native 3.0 endpoint and downloads the signed result without Authorization', async t => {
  const { requests, baseUrl, workspaceDir } = await fixture(t, (res, i, body, url) => {
    if (i === 1) res.end(JSON.stringify({ output: { audio: { url: url + '/out?signature=private', data: '' }, finish_reason: 'stop' } }));
    else res.end(wav);
  });
  environment(t, { CLICKMOTION_DASHSCOPE_BASE_URL: baseUrl, CLICKMOTION_DASHSCOPE_API_KEY: undefined, DASHSCOPE_API_KEY: fakeKey });
  const { structuredContent: result } = await handleToolCall('voice_and_captions', {
    workspaceDir, script, provider: 'bailian', speed: 1.1, language: 'Chinese', instructions: '平静',
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].path, '/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.equal(requests[0].headers.authorization, 'Bearer ' + fakeKey);
  assert.deepEqual(requests[0].body, {
    model: 'qwen-audio-3.0-tts-flash',
    input: { text: '你好 API 。', voice: 'longanfengyue', format: 'wav', sample_rate: 24000, rate: 1.1, language_hints: ['zh'], instruction: '平静' },
  });
  assert.equal(requests[1].path, '/out?signature=private');
  assert.equal(requests[1].headers.authorization, undefined);
  for (const file of [result.voiceManifestPath, result.scriptPath, result.srtPath]) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /test-only-credential|signature=|127\.0\.0\.1/);
  }
});

test('Bailian finalizes only the observed PCM streaming header and rejects incomplete samples', async t => {
  const stream = Buffer.from(wav);
  stream.writeUInt32LE(0x7fffffbf, 4);
  stream.writeUInt32LE(0x7fffff9b, 40);
  const { speak, outputPath } = await fixture(t, (res, i, body, url) => {
    if (i === 1) return res.end(JSON.stringify({ output: { audio: { url: url + '/audio' } } }));
    if (i === 2) return res.end(stream);
    const data = i === 3 ? stream.subarray(0, -1) : i === 4 ? stream.subarray(0, 44) : wav.subarray(0, -100);
    res.end(JSON.stringify({ output: { audio: { data: data.toString('base64') } } }));
  });
  const opts = { provider: 'bailian', apiKey: fakeKey };
  assert.equal((await speak(opts)).durationMs, 500);
  const previous = fs.readFileSync(outputPath);
  await assert.rejects(speak(opts), /Incomplete DashScope PCM/);
  await assert.rejects(speak(opts), /Incomplete DashScope PCM/);
  await assert.rejects(speak(opts), /decode TTS audio/);
  assert.deepEqual(fs.readFileSync(outputPath), previous);
});

test('Bailian accepts a workspace chat base, counts reported characters and leaves other providers alone', async t => {
  const { baseUrl, workspaceDir, requests, speak } = await fixture(t, (res, i) => {
    if (i === 5) return res.end(wav);
    res.end(JSON.stringify({ output: { audio: { data: wav.toString('base64') } },
      usage: { characters: i === 3 ? 'invalid' : i, internal: fakeKey } }));
  });
  const base = baseUrl + '/compatible-mode/v1/';
  environment(t, { CLICKMOTION_DASHSCOPE_BASE_URL: base + '?region=test', CLICKMOTION_DASHSCOPE_API_KEY: fakeKey });
  const args = { workspaceDir, provider: 'dashscope', script: { segments: [...script.segments, { id: 'end', narration: '完成。' }] } };
  await assert.rejects(voiceAndCaptions({ ...args, aligner: 'typo' }), /Unknown aligner/);
  await assert.rejects(voiceAndCaptions({ ...args, baseUrl: base }), /DASHSCOPE_API_KEY/);
  assert.equal(requests.length, 0);
  const result = await voiceAndCaptions(args);
  assert.deepEqual(result.usage, { characters: 3 });
  assert.deepEqual(JSON.parse(fs.readFileSync(result.voiceManifestPath)).usage, result.usage);
  assert.equal(requests[0].path, '/api/v1/services/audio/tts/SpeechSynthesizer?region=test');
  assert.equal(requests[0].headers.authorization, 'Bearer ' + fakeKey);
  const flash = await speak({ provider: 'bailian', baseUrl: base, apiKey: fakeKey, model: 'qwen3-tts-flash' });
  assert.equal(flash.usage, undefined);
  assert.equal(requests[2].path, '/api/v1/services/aigc/multimodal-generation/generation');
  await speak({ provider: 'qwen-audio-local', baseUrl: base });
  await speak({ provider: 'openai-compatible', baseUrl: base });
  assert.equal(requests[3].path, '/compatible-mode/v1/services/audio/tts/SpeechSynthesizer');
  assert.equal(requests[4].path, '/compatible-mode/v1/audio/speech');
  assert.ok(requests.slice(3).every(r => !r.headers.authorization));
});

test('voice check requires opt-in, checks PCM levels and round-trips the mixed-language cue', async t => {
  const { baseUrl, requests, workspaceDir } = await fixture(t);
  environment(t, { CLICKMOTION_QWEN_BASE_URL: baseUrl, CLICKMOTION_QWEN_API_KEY: fakeKey });
  const args = ['--provider', 'qwen3-tts-local', '--aligner', 'estimated'];
  await assert.rejects(checkVoice(args, workspaceDir), /--live/);
  await assert.rejects(checkVoice([...args, '--apiKey', fakeKey], workspaceDir), /environment/);
  assert.equal(requests.length, 0);
  const result = await checkVoice([...args, '--live'], workspaceDir);
  assert.equal(requests.length, 1);
  assert.equal(result.report.durationMs, 500);
  assert.equal(result.report.fullScaleSamples, 0);
  assert.ok(result.report.cueMs > 0 && result.report.cueMs < 500);
  assert.doesNotMatch(fs.readFileSync(path.join(result.workspaceDir, 'report.json'), 'utf8'), /test-only-credential|127\.0\.0\.1/);
  for (const samples of [[], [0], [NaN], [0.0001]]) assert.throws(() => levels(samples), /silent/);
  assert.throws(() => levels([-1, 0, 32767 / 32768]), /full scale/);
});

test('Qwen3 Flash and a self-hosted native Qwen Audio endpoint support inline audio and distinct wire formats', async t => {
  const { requests, speak } = await fixture(t, res => res.end(JSON.stringify({ output: { audio: { data: wav.toString('base64') } } })));
  const result = await speak({ provider: 'dashscope', model: 'qwen3-tts-flash', language: 'en', apiKey: fakeKey, speed: 1.5 });
  assert.ok(result.durationMs < 400 && result.durationMs > 280);
  assert.equal(requests[0].path, '/api/v1/services/aigc/multimodal-generation/generation');
  assert.deepEqual(requests[0].body.input, { text: '你好 API 。', voice: 'Cherry', language_type: 'English' });
  await speak({ provider: 'qwen-audio-local' });
  assert.equal(requests[1].path, '/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.equal(requests[1].headers.authorization, undefined);
  assert.equal(requests[1].body.model, 'qwen-audio-3.0-tts-flash');
  assert.equal(resolveTtsConfig('bailian', { model: 'qwen-audio-3.1-tts-flash' }).voice, 'longanhuan_v3.1');
});

function sse(output, extra = {}) {
  return 'event:result\r\ndata: ' + JSON.stringify({ output, ...extra }) + '\r\n\r\n';
}

const token = (text, begin_time, end_time) => ({ text, begin_time, end_time });
const stop = sse({ finish_reason: 'stop', audio: { url: 'https://invalid.example/?signature=private' } },
  { usage: { characters: 8, message: fakeKey } });

test('native SSE merges cumulative word snapshots, preserves cue offsets and ignores the final signed URL', async t => {
  const parts = [wav.subarray(0, 17), wav.subarray(17, 100), wav.subarray(100)];
  const frame = (n, index, words) => sse({ finish_reason: 'null', audio: { data: parts[n].toString('base64') },
    sentence: { index, words } }, { usage: { characters: 2 } });
  const stream = Buffer.from(': heartbeat\n\n' + frame(0, 0, [token('你', 0, 60)])
    + frame(1, 0, [token('你', 20, 80), token('好', 80, 180)])
    + frame(2, 1, [token('，A', 210, 260), token(' P', 260, 330), token(' I。', 330, 440)]) + stop);
  const { requests, workspaceDir, baseUrl } = await fixture(t, res => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=utf-8' });
    const split = stream.indexOf('你') + 1;
    res.write(stream.subarray(0, split));
    setTimeout(() => res.end(stream.subarray(split)), 10);
  });
  const schema = TOOLS.find(x => x.name === 'voice_and_captions').inputSchema.properties;
  assert.ok(schema.aligner.enum.includes('provider'));
  environment(t, { CLICKMOTION_DASHSCOPE_BASE_URL: baseUrl + '/compatible-mode/v1', CLICKMOTION_DASHSCOPE_API_KEY: fakeKey });
  const segments = ['one', 'two'].map(id => ({ id, narration: '你好，[cue:api] **API**。' }));
  const { structuredContent: result } = await handleToolCall('voice_and_captions', {
    workspaceDir, script: { segments }, provider: 'bailian', aligner: 'provider',
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].path, '/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.equal(requests[0].headers['x-dashscope-sse'], 'enable');
  assert.equal(requests[0].headers.authorization, 'Bearer ' + fakeKey);
  assert.equal(requests[0].body.input.word_timestamp_enabled, true);
  assert.equal(requests[0].body.input.text, '你好， API。');
  assert.deepEqual(result.usage, { characters: 16 });
  assert.deepEqual(result.alignments, ['provider']);
  assert.deepEqual(result.alignmentFallbacks, []);
  const manifest = JSON.parse(fs.readFileSync(result.voiceManifestPath));
  assert.equal(manifest.voiceovers[0].durationMs, 500);
  assert.deepEqual(manifest.captions[0].words, [
    { word: '你好，', startMs: 20, endMs: 180, emphasis: false },
    { word: 'API。', startMs: 210, endMs: 440, emphasis: true },
  ]);
  assert.equal(result.resolvedCues.two[0].absoluteAtMs, 1710);
  assert.doesNotMatch(JSON.stringify([manifest, result]), /signature=|test-only-credential|127\.0\.0\.1/);
});

test('explicit provider alignment rejects incompatible modes and malformed streams without replacing a take', async t => {
  const timed = (words, data = wav) => sse({ audio: { data: data.toString('base64') }, sentence: { index: 0, words } });
  const first = token('你好', 20, 150);
  const last = token('API', 250, 450);
  const valid = timed([first, last]);
  const cases = [
    [valid, /Incomplete DashScope/],
    [valid + stop.slice(0, -2), /Incomplete TTS/],
    [valid + stop + stop, /after DashScope/],
    [valid + 'data: {' + fakeKey + '\n\n', /Invalid TTS JSON/],
    [valid + sse({}, { code: 'Failed', message: fakeKey }), /failed or was incomplete/],
    [timed([]) + stop, /word timestamps/],
    [timed([first, last], Buffer.alloc(0)) + stop, /Incomplete DashScope/],
    [timed([first]) + stop, /do not match/],
    [timed([first, token('API', 100, 200)]) + stop, /overlapping/],
    [timed([first, token('API', 400, 510)]) + stop, /timestamps/],
    [timed([first, token('API', 400, 400)]) + stop, /duration/],
  ];
  const { requests, baseUrl, workspaceDir } = await fixture(t, (res, i) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (i > cases.length) return res.write(valid);
    res.end(cases[i - 1][0]);
  });
  const args = { workspaceDir, script, baseUrl, provider: 'qwen-audio-local', aligner: 'provider' };
  environment(t, { CLICKMOTION_WHISPERX_MODEL: undefined });
  await assert.rejects(voiceAndCaptions({ ...args, aligner: 'whisperx' }), /CLICKMOTION_WHISPERX_MODEL/);
  await assert.rejects(voiceAndCaptions({ ...args, mode: 'split-take' }), /only available in TTS/);
  await assert.rejects(voiceAndCaptions({ ...args, model: 'qwen3-tts-flash' }), /SpeechSynthesizer/);
  await assert.rejects(voiceAndCaptions({ ...args, provider: 'openai-compatible' }), /SpeechSynthesizer/);
  assert.equal(requests.length, 0);
  const original = await voiceAndCaptions({ workspaceDir, script });
  const paths = [original.voiceManifestPath, original.voiceovers[0].wavPath, original.srtPath];
  const before = paths.map(p => fs.readFileSync(p));
  for (const [, error] of cases) await assert.rejects(voiceAndCaptions(args), error);
  await assert.rejects(voiceAndCaptions({ ...args, timeoutMs: 100 }), { name: 'TimeoutError' });
  assert.equal(requests.length, cases.length + 1);
  assert.deepEqual(paths.map(p => fs.readFileSync(p)), before);
});

test('DashScope reports a billing hint without including private response fields or retrying', async t => {
  const { requests, speak } = await fixture(t, (res, i) => {
    res.writeHead(400).end(JSON.stringify({ code: i === 1 ? 'Arrearage' : fakeKey, message: fakeKey }));
  });
  const opts = { provider: 'bailian', apiKey: fakeKey };
  await assert.rejects(speak(opts), { message: 'TTS provider returned HTTP 400. DashScope Arrearage. Check account billing before retrying.' });
  await assert.rejects(speak({ ...opts, wordTimestamps: true }), { message: 'TTS provider returned HTTP 400.' });
  assert.equal(requests.length, 2);
});

test('Fish measures clean UTF-8 input and MiniMax decodes only successful hex audio', async t => {
  const { baseUrl, workspaceDir, requests, speak } = await fixture(t, (res, i) => {
    if (i === 1) return res.end(wav);
    res.end(JSON.stringify({ base_resp: { status_code: i === 3 ? 1001 : 0 }, data: { status: 2, audio: i === 4 ? 'a0z' : wav.toString('hex') } }));
  });
  const result = await voiceAndCaptions({ workspaceDir, script, provider: 'fish-audio', apiKey: fakeKey, baseUrl, voice: 'reference' });
  assert.equal(requests[0].path, '/v1/tts');
  assert.equal(requests[0].headers.model, 's3-pro');
  assert.equal(requests[0].body.reference_id, 'reference');
  assert.equal(result.usage.utf8Bytes, Buffer.byteLength('你好 API 。'));
  const options = { provider: 'minimax', apiKey: fakeKey, voice: 'reader' };
  await speak(options);
  assert.equal(requests[1].path, '/v1/t2a_v2');
  assert.equal(requests[1].body.voice_setting.voice_id, 'reader');
  assert.equal(requests[1].body.audio_setting.format, 'wav');
  await assert.rejects(speak(options), /MiniMax/);
  await assert.rejects(speak(options), /hexadecimal/);
});

test('provider selection and invalid settings fail before contacting a service', async t => {
  const { requests, speak } = await fixture(t);
  await assert.rejects(speak({ provider: 'typo' }), /Unknown TTS provider/);
  await assert.rejects(speak({ provider: 'bailian', apiKey: '' }), /DASHSCOPE_API_KEY/);
  await assert.rejects(speak({ provider: 'synthetic', timeoutMs: 'bad' }), /timeoutMs/);
  await assert.rejects(speak({ provider: 'qwen3-tts-local', speed: 0 }), /speed/);
  await assert.rejects(speak({ provider: 'openai-compatible', responseFormat: 'bogus' }), /responseFormat/);
  assert.equal(requests.length, 0);
  const result = await speak({ ffmpeg: 'not-needed' });
  assert.equal(result.provider, 'synthetic');
});

test('timeout, cancellation, invalid media and HTTP errors preserve the previous WAV', async t => {
  const { speak, workspaceDir, outputPath } = await fixture(t, (res, i, body) => {
    if (body.input === 'wait') return;
    if (body.input === 'fail') res.writeHead(429).end(fakeKey);
    else if (body.input === 'empty') res.end();
    else res.end('invalid media');
  });
  fs.writeFileSync(outputPath, 'previous');
  const controller = new AbortController();
  const opts = { provider: 'qwen3-tts-local', text: 'wait', signal: controller.signal };
  await assert.rejects(speak({ ...opts, timeoutMs: 80 }), { name: 'TimeoutError' });
  await assert.rejects(speak({ ...opts, text: 'fail' }), { message: 'TTS provider returned HTTP 429.' });
  await assert.rejects(speak({ ...opts, text: 'empty' }), /empty response/);
  await assert.rejects(speak({ ...opts, text: 'invalid' }), /decode TTS audio/);
  const pending = speak(opts);
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(fs.readdirSync(workspaceDir), ['audio.wav']);
  assert.equal(fs.readFileSync(outputPath, 'utf8'), 'previous');
});

test('failed second segment preserves previous narration, manifest and captions', async t => {
  const { baseUrl, workspaceDir } = await fixture(t, (res, i) => i === 1 ? res.end(wav) : res.writeHead(503).end());
  const args = { workspaceDir, script: { segments: [...script.segments, { id: 'end', narration: '结束。' }] } };
  const original = await voiceAndCaptions(args);
  const paths = [original.srtPath, original.voiceManifestPath, ...original.voiceovers.map(v => v.wavPath)];
  const before = paths.map(file => fs.readFileSync(file));
  await assert.rejects(voiceAndCaptions({ ...args, provider: 'qwen3-tts-local', baseUrl }), /503/);
  assert.deepEqual(paths.map(file => fs.readFileSync(file)), before);
  assert.deepEqual(fs.readdirSync(path.dirname(paths[2])).sort(), ['end.wav', 'intro.wav']);
});

test('rejects incomplete DashScope JSON, unexpected downloads and non-audio PCM responses', async t => {
  const { requests, speak } = await fixture(t, (res, i) => {
    if (i === 1) return res.end(JSON.stringify({ code: 'InvalidParameter', message: fakeKey }));
    if (i === 2) return res.end(JSON.stringify({ output: { audio: { url: 'https://other.invalid/result' } } }));
    if (i === 3) return res.end(JSON.stringify({ output: { audio: { data: '%%%' } } }));
    if (i === 4) return res.end('{"bad":' + fakeKey);
    if (i === 5) return res.writeHead(200, { 'X-Audio-Truncated': 'true' }).end(wav);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: fakeKey }));
  });
  const opts = { provider: 'bailian', apiKey: fakeKey };
  await assert.rejects(speak(opts), { message: 'DashScope synthesis failed or was incomplete.' });
  await assert.rejects(speak(opts), /unexpected audio host/);
  await assert.rejects(speak(opts), /Invalid base64/);
  await assert.rejects(speak(opts), { message: 'Invalid TTS JSON response.' });
  await assert.rejects(speak({ provider: 'qwen3-tts' }), /truncated/);
  await assert.rejects(speak({ provider: 'openai-compatible', responseFormat: 'pcm' }), /instead of audio/);
  assert.equal(requests.length, 6);
});
