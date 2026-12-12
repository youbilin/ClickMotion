import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createProject } from '../packages/core/model.js';
import { normalizeDirector } from '../packages/core/director.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { ensureWorkspace, readProject, writeProject } from '../packages/engine/workspace.mjs';
import { setScriptBlocks } from '../packages/engine/editing.mjs';
import {
  DEFAULT_DASHSCOPE_TTS_MODEL,
  DEFAULT_DASHSCOPE_TTS_VOICE,
  QWEN_AUDIO_31_PLUS_VOICES,
  getDashScopeRolePreset,
  getDashScopeVoice,
  getDashScopeVoiceCatalog,
  listDashScopeVoices,
  normalizeLanguageHints,
  resolveDashScopeInstructions,
  validateDashScopeModelVoice,
} from '../packages/engine/ai-router/dashscope-voices.mjs';
import { synthesizeDashScope } from '../packages/engine/ai-router/dashscope-tts.mjs';
import { synthesizeVoiceover } from '../packages/engine/ai-router/tts.mjs';
import { drawSkiaCaptions } from '../packages/engine/render/overlay-skia.mjs';
import { pcmToWav } from '../packages/engine/render/media.mjs';
import { DEFAULT_CONFIG, writeUserConfig } from '../packages/engine/config/index.mjs';
import { startBridge } from '../packages/engine/bridge/index.mjs';
import { handleV2Tool } from '../mcp/v2-tools.mjs';

const engineRequire = createRequire(new URL('../packages/engine/package.json', import.meta.url));
const { WebSocketServer } = engineRequire('ws');
const { createCanvas } = engineRequire('@napi-rs/canvas');
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;

function tempDir(t, prefix = 'cv-qwen-voices-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sampleWav(ms = 600) {
  const count = Math.max(4800, Math.round(48000 * ms / 1000));
  return pcmToWav(Float32Array.from({ length: count }, (_, i) => Math.sin(i * 0.06) * 0.2));
}

test('Qwen-Audio-3.1 voice catalog defaults to flash + magnetic male xunanchuan_v3.1 and covers magnetic male, magnetic female, all 6 child voices, and roleplay', () => {
  assert.equal(DEFAULT_DASHSCOPE_TTS_MODEL, 'qwen-audio-3.1-tts-flash');
  assert.equal(DEFAULT_DASHSCOPE_TTS_VOICE, 'xunanchuan_v3.1');
  assert.equal(DEFAULT_CONFIG.providers.tts.dashscopeTts.model, 'qwen-audio-3.1-tts-flash');
  assert.equal(DEFAULT_CONFIG.providers.tts.dashscopeTts.voice, 'xunanchuan_v3.1');

  const catalog = getDashScopeVoiceCatalog();
  assert.equal(catalog.models.length, 2);
  assert.deepEqual(catalog.plusVoices, ['xunanchuan_v3.1', 'longanlingxin_v3.1', 'longanhuan_v3.1', 'longanfengyue_v3.1']);

  const magneticMale = listDashScopeVoices({ category: 'magnetic-male' });
  const magneticFemale = listDashScopeVoices({ category: 'magnetic-female' });
  const child = listDashScopeVoices({ category: 'child' });
  const roleplay = listDashScopeVoices({ category: 'roleplay' });

  assert.ok(magneticMale.some((v) => v.id === 'xunanchuan_v3.1' && v.models.includes('qwen-audio-3.1-tts-plus')));
  assert.ok(magneticMale.some((v) => v.id === 'longshu_v3.1'));
  assert.ok(magneticMale.some((v) => v.id === 'longxiaocheng_v3.1'));
  assert.ok(magneticMale.some((v) => v.id === 'longtian_v3.1'));
  assert.ok(magneticFemale.some((v) => v.id === 'xuyanchu_v3.1'));
  assert.ok(magneticFemale.some((v) => v.id === 'baianran_v3.1'));
  assert.ok(magneticFemale.some((v) => v.id === 'longxiaobai_v3.1'));
  assert.ok(magneticFemale.some((v) => v.id === 'loongbella_v3.1'));

  assert.deepEqual(
    child.map((v) => v.id).sort(),
    ['longjielidou_v3.1', 'longke_v3.1', 'longling_v3.1', 'longniuniu_v3.1', 'longpaopao_v3.1', 'longshanshan_v3.1'],
  );
  assert.ok(roleplay.some((v) => v.id === 'libai_v3.1'));
  assert.ok(roleplay.some((v) => v.id === 'longanyuanfei_v3.1'));
  assert.ok(roleplay.some((v) => v.id === 'longhuohuo_v3.1'));

  assert.ok(catalog.rolePresets.length >= 12);
  assert.ok(getDashScopeRolePreset('magnetic-documentary')?.defaultVoice === 'xunanchuan_v3.1');
  assert.ok(getDashScopeRolePreset('curious-child')?.defaultVoice === 'longjielidou_v3.1');
  assert.ok(getDashScopeVoice('xunanchuan_v3.1')?.supportsLanguageHints === true);
});

test('validateDashScopeModelVoice enforces Bailian plus vs flash rules without blocking custom cloned voices', () => {
  // All 4 flagship plus voices pass on both flash and plus
  for (const voice of QWEN_AUDIO_31_PLUS_VOICES) {
    assert.equal(validateDashScopeModelVoice('qwen-audio-3.1-tts-plus', voice).voice, voice);
    assert.equal(validateDashScopeModelVoice('qwen-audio-3.1-tts-flash', voice).voice, voice);
  }

  // Flash accepts magnetic, child, roleplay, and minor-language voices
  for (const voice of ['longshu_v3.1', 'xuyanchu_v3.1', 'longke_v3.1', 'libai_v3.1', 'qwen-audio-3.1-tts-flash-nagi_ja']) {
    assert.equal(validateDashScopeModelVoice('qwen-audio-3.1-tts-flash', voice).model, 'qwen-audio-3.1-tts-flash');
  }

  // Plus rejects known flash-only system voices with an actionable error before network IO
  for (const voice of ['longshu_v3.1', 'xuyanchu_v3.1', 'longke_v3.1', 'libai_v3.1', 'qwen-audio-3.1-tts-flash-nagi_ja']) {
    assert.throws(
      () => validateDashScopeModelVoice('qwen-audio-3.1-tts-plus', voice),
      /only supports qwen-audio-3\.1-tts-flash/i,
    );
  }

  // Custom cloned/designed plus voice IDs pass through freely
  assert.equal(
    validateDashScopeModelVoice('qwen-audio-3.1-tts-plus', 'qwen-audio-3.1-tts-plus-mybrand-01').voice,
    'qwen-audio-3.1-tts-plus-mybrand-01',
  );

  // language_hints warning on non-dialect flash voice, clean on dialect voice
  const warnRes = validateDashScopeModelVoice('qwen-audio-3.1-tts-flash', 'longshu_v3.1', { languageHints: ['zh-sh'] });
  assert.equal(warnRes.warnings.length, 1);
  const cleanRes = validateDashScopeModelVoice('qwen-audio-3.1-tts-flash', 'xunanchuan_v3.1', { languageHints: ['zh-sh'] });
  assert.equal(cleanRes.warnings.length, 0);
  assert.deepEqual(cleanRes.languageHints, ['zh-sh']);
});

test('normalizeLanguageHints and resolveDashScopeInstructions follow Bailian single-hint and rolePreset composition rules', () => {
  assert.deepEqual(normalizeLanguageHints('zh-yue'), ['zh-yue']);
  assert.deepEqual(normalizeLanguageHints(['zh-sh', 'ja']), ['zh-sh']);
  assert.deepEqual(normalizeLanguageHints([]), []);
  assert.throws(() => normalizeLanguageHints('invalid dialect!'), /Invalid Bailian language_hints/);

  const combined = resolveDashScopeInstructions({ rolePreset: 'curious-child', instructions: '语尾稍微上扬。' });
  assert.ok(combined.includes('天真好奇'));
  assert.ok(combined.includes('语尾稍微上扬。'));
  assert.equal(resolveDashScopeInstructions({ instructions: '沉稳讲述' }), '沉稳讲述');
});

test('synthesizeDashScope sends default xunanchuan_v3.1, rolePreset instruction, language_hints, enable_ssml, and fails fast on plus mismatch', async (t) => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(() => server.close());

  let seenPayload = null;
  let connections = 0;
  server.on('connection', (socket) => {
    connections += 1;
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      const taskId = msg.header.task_id;
      if (msg.header.action === 'run-task') {
        seenPayload = msg.payload;
        socket.send(JSON.stringify({ header: { task_id: taskId, event: 'task-started' }, payload: {} }));
      } else if (msg.header.action === 'finish-task') {
        socket.send(Buffer.alloc(32, 3));
        socket.send(JSON.stringify({ header: { task_id: taskId, event: 'task-finished' }, payload: {} }));
      }
    });
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}/compatible-mode/v1`;

  // Fail fast before opening any WebSocket when plus + flash-only voice are mismatched
  await assert.rejects(
    synthesizeDashScope('测试冲突', {
      apiKey: 'sk-test',
      baseUrl,
      model: 'qwen-audio-3.1-tts-plus',
      voice: 'longke_v3.1',
    }),
    /only supports qwen-audio-3\.1-tts-flash/i,
  );
  assert.equal(connections, 0);

  // Valid request with default voice + rolePreset + languageHints + enableSsml
  const res = await synthesizeDashScope('<speak>侬好，今朝天气蛮好。</speak>', {
    apiKey: 'sk-test',
    baseUrl,
    rolePreset: 'dialect-storyteller',
    languageHints: ['zh-sh'],
    enableSsml: true,
  });
  assert.equal(connections, 1);
  assert.equal(seenPayload.model, 'qwen-audio-3.1-tts-flash');
  assert.equal(seenPayload.parameters.voice, 'xunanchuan_v3.1');
  assert.deepEqual(seenPayload.parameters.language_hints, ['zh-sh']);
  assert.equal(seenPayload.parameters.enable_ssml, true);
  assert.ok(seenPayload.parameters.instruction.includes('接地气'));
  assert.equal(res.audio.length, 32);
});

test('multi-character script.cast and per-block voice/rolePreset/dialect synthesis work end-to-end with cache isolation and pure cinema captions', { skip: !hasFfmpeg }, async (t) => {
  const projectDir = tempDir(t, 'cv-cast-proj-');
  const configDir = tempDir(t, 'cv-cast-cfg-');
  ensureWorkspace(projectDir);
  writeProject(projectDir, createProject({
    projectId: 'cast_demo',
    tracks: {
      visual: [
        { id: 's1', type: 'code-scene', entry: 'scenes/s1.html', durationMs: 2000 },
        { id: 's2', type: 'code-scene', entry: 'scenes/s2.html', durationMs: 2000 },
        { id: 's3', type: 'code-scene', entry: 'scenes/s3.html', durationMs: 2000 },
        { id: 's4', type: 'code-scene', entry: 'scenes/s4.html', durationMs: 2000 },
      ],
    },
  }));

  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(() => server.close());

  const wavBytes = sampleWav(700);
  const requests = [];
  server.on('connection', (socket) => {
    let current = null;
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      const taskId = msg.header.task_id;
      if (msg.header.action === 'run-task') {
        current = { model: msg.payload.model, params: msg.payload.parameters, text: '' };
        requests.push(current);
        socket.send(JSON.stringify({ header: { task_id: taskId, event: 'task-started' }, payload: {} }));
      } else if (msg.header.action === 'continue-task') {
        if (current) current.text = msg.payload.input?.text || '';
      } else if (msg.header.action === 'finish-task') {
        socket.send(wavBytes);
        socket.send(JSON.stringify({
          header: { task_id: taskId, event: 'result-generated' },
          payload: {
            output: {
              type: 'sentence-end',
              sentence: {
                index: 0,
                words: [
                  { text: (current?.text || '测试').slice(0, 4), begin_time: 60, end_time: 320 },
                  { text: (current?.text || '测试').slice(4) || '结束', begin_time: 320, end_time: 620 },
                ],
              },
            },
          },
        }));
        socket.send(JSON.stringify({ header: { task_id: taskId, event: 'task-finished' }, payload: {} }));
      }
    });
  });

  writeUserConfig({
    providers: {
      dashscope: { baseUrl: `http://127.0.0.1:${server.address().port}/compatible-mode/v1`, secretRef: 'clickvideo:dashscope:primary' },
      tts: { activeProvider: 'dashscope-tts', dashscopeTts: { format: 'wav', useSharedDashScope: true } },
    },
  }, { configDir });

  // Configure a 3-character cast (magnetic male flagship plus, curious child via rolePreset, magnetic female) + 1 dialect block override
  setScriptBlocks(projectDir, {
    cast: [
      { id: 'narrator', name: '许南川', voice: 'xunanchuan_v3.1', model: 'qwen-audio-3.1-tts-plus', rolePreset: 'magnetic-documentary' },
      { id: 'kid', name: '小明', rolePreset: 'curious-child' },
      { id: 'cohost', name: '许言初', voice: 'xuyanchu_v3.1', instructions: '沉稳磁性女解说。' },
    ],
    blocks: [
      { id: 'b1', sceneId: 's1', speaker: 'narrator', text: '欢迎来到科学探索之夜。' },
      { id: 'b2', sceneId: 's2', speaker: 'kid', text: '为什么星星会一闪一闪的呀？' },
      { id: 'b3', sceneId: 's3', speaker: 'cohost', instructions: '语气略带惊喜。', text: '因为大气层在折射星光。' },
      { id: 'b4', sceneId: 's4', voice: 'xunanchuan_v3.1', rolePreset: 'dialect-storyteller', languageHints: ['zh-sh'], text: '侬看今朝夜空蛮清亮。' },
    ],
  });

  const secretStore = { async get() { return 'sk-cast-test'; } };
  const firstRun = await synthesizeVoiceover(projectDir, { configDir, secretStore, concurrency: 1 });
  assert.equal(firstRun.synthesized, 4);
  assert.equal(firstRun.cacheHits, 0);
  assert.equal(requests.length, 4);

  // Block 1: flagship plus + magnetic male
  assert.equal(requests[0].model, 'qwen-audio-3.1-tts-plus');
  assert.equal(requests[0].params.voice, 'xunanchuan_v3.1');
  assert.ok(requests[0].params.instruction.includes('低沉磁性'));

  // Block 2: rolePreset auto-resolved child voice longjielidou_v3.1 on flash
  assert.equal(requests[1].model, 'qwen-audio-3.1-tts-flash');
  assert.equal(requests[1].params.voice, 'longjielidou_v3.1');
  assert.ok(requests[1].params.instruction.includes('天真好奇'));

  // Block 3: magnetic female combining cast base instruction + block emotion instruction
  assert.equal(requests[2].model, 'qwen-audio-3.1-tts-flash');
  assert.equal(requests[2].params.voice, 'xuyanchu_v3.1');
  assert.ok(requests[2].params.instruction.includes('沉稳磁性女解说。'));
  assert.ok(requests[2].params.instruction.includes('语气略带惊喜。'));

  // Block 4: dialect language_hints
  assert.equal(requests[3].model, 'qwen-audio-3.1-tts-flash');
  assert.equal(requests[3].params.voice, 'xunanchuan_v3.1');
  assert.deepEqual(requests[3].params.language_hints, ['zh-sh']);

  // Verify stored project metadata & captions keep speaker metadata while staying clean film text by default
  const saved = readProject(projectDir).project;
  assert.equal(saved.script.cast.length, 3);
  assert.equal(normalizeDirector(saved.director).captionStyle.showSpeakerLabel, false);
  const kidCue = saved.tracks.captions.find((c) => c.speaker === 'kid');
  assert.ok(kidCue);
  assert.equal(kidCue.speakerName, '小明');
  assert.ok(!kidCue.text.includes('小明：'));

  // Editing ONLY block 3's instruction re-synthesizes only block 3 (other 3 hit cache)
  setScriptBlocks(projectDir, {
    merge: true,
    blocks: [{ id: 'b3', sceneId: 's3', speaker: 'cohost', instructions: '语气温柔笃定。', text: '因为大气层在折射星光。' }],
  });
  const secondRun = await synthesizeVoiceover(projectDir, { configDir, secretStore, concurrency: 1 });
  assert.equal(secondRun.cacheHits, 3);
  assert.equal(requests.length, 5);

  // Unknown speaker throws clearly
  setScriptBlocks(projectDir, {
    merge: true,
    blocks: [{ id: 'b5', sceneId: 's4', speaker: 'ghost', text: '未知角色测试。' }],
  });
  await assert.rejects(
    synthesizeVoiceover(projectDir, { configDir, secretStore, blockIds: ['b5'] }),
    /Unknown speaker "ghost"/,
  );
});

test('Skia captions hide speaker prefix by default (cinema-subtitle) and render opt-in speaker prefix when showSpeakerLabel is true', () => {
  const project = createProject({
    projectId: 'cap_speaker_parity',
    tracks: {
      visual: [{ id: 's1', type: 'code-scene', entry: 'scenes/s1.html', durationMs: 2000 }],
      captions: [{
        id: 'cap_1',
        sceneId: 's1',
        voiceoverId: 'vo_1',
        speaker: 'kid',
        speakerName: '小明',
        startMs: 0,
        endMs: 1800,
        text: '为什么天空是蓝色的？',
        words: [
          { word: '为什么', startMs: 0, endMs: 500, emphasis: false },
          { word: '天空是蓝色的？', startMs: 500, endMs: 1600, emphasis: false },
        ],
      }],
    },
  });

  const renderCanvas = (showSpeakerLabel) => {
    const p = createProject({
      ...project,
      director: normalizeDirector({ ...project.director, captionStyle: { template: 'cinema-subtitle', showSpeakerLabel } }),
    });
    const timeline = buildTimeline(p);
    const canvas = createCanvas(960, 540);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, 960, 540);
    drawSkiaCaptions(ctx, p, timeline, 600, {}, 960, 540);
    return canvas.toBuffer('image/png');
  };

  const cleanPng = renderCanvas(false);
  const labeledPng = renderCanvas(true);
  assert.ok(cleanPng.length > 500);
  assert.ok(labeledPng.length > 500);
  assert.notDeepEqual(cleanPng, labeledPng);
});

test('MCP get_user_presets exposes curated Qwen-Audio-3.1 ttsCatalog without secrets', async (t) => {
  const configDir = tempDir(t, 'cv-mcp-presets-');
  const res = await handleV2Tool('get_user_presets', { configDir }, {
    resolvePath: (p) => p,
    textResult: (payload) => payload,
  });
  assert.equal(res.providers.tts.dashscopeTts.model, 'qwen-audio-3.1-tts-flash');
  assert.equal(res.providers.tts.dashscopeTts.voice, 'xunanchuan_v3.1');
  assert.equal(res.ttsCatalog.defaultVoice, 'xunanchuan_v3.1');
  assert.ok(res.ttsCatalog.voices.some((v) => v.category === 'magnetic-male'));
  assert.ok(res.ttsCatalog.voices.some((v) => v.category === 'magnetic-female'));
  assert.ok(res.ttsCatalog.voices.some((v) => v.category === 'child'));
  assert.ok(res.ttsCatalog.rolePresets.length >= 12);
  assert.ok(!JSON.stringify(res).includes('secretRef'));
});

test('Bridge exposes GET /v1/settings/tts-voices catalog and forwards voice/model overrides on POST /v1/settings/tts-test', async (t) => {
  const root = tempDir(t, 'cv-bridge-tts-');
  const configDir = join(root, 'private');
  const workspaceDir = join(root, 'workspace');
  const bridge = await startBridge({ port: 0, configDir, workspaceDir });
  t.after(() => bridge.close());

  const url = `http://127.0.0.1:${bridge.runtime.port}`;
  const headers = { Authorization: `Bearer ${bridge.runtime.token}`, 'Content-Type': 'application/json' };

  const catalogRes = await fetch(`${url}/v1/settings/tts-voices`, { headers });
  assert.equal(catalogRes.status, 200);
  const catalog = await catalogRes.json();
  assert.equal(catalog.defaultModel, 'qwen-audio-3.1-tts-flash');
  assert.equal(catalog.defaultVoice, 'xunanchuan_v3.1');
  assert.equal(catalog.categories.length, 5);
  assert.equal(catalog.voices.filter((v) => v.category === 'child').length, 6);
  assert.ok(catalog.rolePresets.some((r) => r.id === 'magnetic-documentary'));

  // Bridge tts-test accepts custom model/voice overrides and surfaces clear error before hitting network when plus+flash conflict occurs
  writeUserConfig({
    providers: {
      dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', secretRef: '' },
      tts: { activeProvider: 'dashscope-tts', dashscopeTts: { useSharedDashScope: true } },
    },
  }, { configDir });
  const testRes = await fetch(`${url}/v1/settings/tts-test`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: 'qwen-audio-3.1-tts-plus', voice: 'longke_v3.1', text: '试听冲突检测' }),
  });
  assert.equal(testRes.status, 400);
  const testErr = await testRes.json();
  assert.ok(/API Key|only supports qwen-audio-3\.1-tts-flash/i.test(testErr.error || ''));
});
