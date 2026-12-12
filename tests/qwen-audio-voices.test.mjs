import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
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
import { DEFAULT_CONFIG } from '../packages/engine/config/index.mjs';

const { WebSocketServer } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('ws');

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
