import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../packages/core/model.js';
import { ensureWorkspace, readProject, writeProject } from '../packages/engine/workspace.mjs';
import { addPresetScene } from '../packages/engine/scenes.mjs';
import { renderVideo } from '../packages/engine/render/stage-composer.mjs';
import { renderCacheDir } from '../packages/engine/render/segment-cache.mjs';
import { runDoctor } from '../packages/engine/doctor.mjs';
import { detectMediaBinaries, probeMedia } from '../packages/engine/render/media.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { handleMessage } from '../mcp/server.mjs';
import { installClickVideoSkills } from '../scripts/install-skills.mjs';

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
const { ffmpeg, ffprobe } = detectMediaBinaries();
const hasFfmpeg = ffmpeg.available && ffprobe.available;

function workspace(t, prefix = 'cv-v10-m3-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('per-scene render segment cache hits untouched scenes on re-render and respects noCache', { skip: !hasBrowser || !hasFfmpeg }, async (t) => {
  const root = workspace(t);
  ensureWorkspace(root);
  writeProject(root, createProject({
    projectId: 'v10cache',
    title: 'Segment Cache QA',
    canvas: { width: 480, height: 270, fps: 24, aspectRatio: '16:9', theme: 'obsidian-glass' },
  }));

  addPresetScene(root, { skillId: 'chaos-to-order-hook', durationMs: 1200, props: { variant: 'split-morph', badge: '01 Hook' } });
  addPresetScene(root, { skillId: 'code-diff-spotlight', durationMs: 1200, props: { variant: 'diff-focus', badge: '02 Diff' } });
  addPresetScene(root, { skillId: 'metric-counter', durationMs: 1200, props: { title: 'Velocity', value: 120, unit: 'fps', series: [30, 75, 120] } });

  const out1 = join(root, 'exports', 'pass1.mp4');
  const res1 = await renderVideo(root, {
    outputPath: out1,
    audio: false,
    encoder: 'libx264',
    preset: 'draft',
    workers: 1,
    titleCards: false,
  });

  assert.equal(res1.cache.enabled, true);
  assert.equal(res1.cache.hits, 0);
  assert.ok(res1.cache.misses >= 3, `Expected >= 3 segment misses, got ${res1.cache.misses}`);
  assert.equal(res1.cache.totalSegments, res1.segments);

  const probe1 = await probeMedia(out1);
  assert.equal(Number(probe1.streams.find((s) => s.codec_type === 'video')?.nb_frames), res1.frameCount);

  const cacheFiles = readdirSync(renderCacheDir(root)).filter((f) => f.endsWith('.mp4') && !f.startsWith('.tmp_'));
  assert.ok(cacheFiles.length >= 3, `Expected >= 3 cached MP4 files, found ${cacheFiles.length}`);

  // Edit ONLY scene 2 while keeping duration & scenes 0..1 completely unchanged
  const info = readProject(root);
  info.project.tracks.visual[2].props = { ...info.project.tracks.visual[2].props, value: 240, series: [40, 120, 240] };
  writeProject(root, createProject(info.project));

  const out2 = join(root, 'exports', 'pass2.mp4');
  const res2 = await renderVideo(root, {
    outputPath: out2,
    audio: false,
    encoder: 'libx264',
    preset: 'draft',
    workers: 1,
    titleCards: false,
  });

  assert.equal(res2.cache.enabled, true);
  assert.ok(res2.cache.hits >= 2, `Expected >= 2 cached segment hits for untouched scenes, got ${res2.cache.hits}`);
  assert.ok(res2.cache.misses >= 1, `Expected >= 1 cache miss for edited scene, got ${res2.cache.misses}`);

  const probe2 = await probeMedia(out2);
  assert.equal(Number(probe2.streams.find((s) => s.codec_type === 'video')?.nb_frames), res2.frameCount);

  // Explicit noCache bypass renders all segments fresh without consulting cache
  const out3 = join(root, 'exports', 'pass3-nocache.mp4');
  const res3 = await renderVideo(root, {
    outputPath: out3,
    audio: false,
    encoder: 'libx264',
    preset: 'draft',
    workers: 1,
    titleCards: false,
    noCache: true,
  });

  assert.equal(res3.cache.enabled, false);
  assert.equal(res3.cache.hits, 0);
  const probe3 = await probeMedia(out3);
  assert.equal(Number(probe3.streams.find((s) => s.codec_type === 'video')?.nb_frames), res3.frameCount);
});

test('runDoctor and MCP project_inspect(action=doctor) report environment health, skills, MCP v3 snippet, and zero leaked secrets', async (t) => {
  const configDir = workspace(t, 'cv-doc-cfg-');
  const homeDir = workspace(t, 'cv-doc-home-');
  const projectDir = workspace(t, 'cv-doc-proj-');

  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, 'app-config.json'),
    JSON.stringify({
      configVersion: 2,
      revision: 1,
      workspaceDir: projectDir,
      providers: {
        dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', secretRef: 'clickvideo:dashscope:secret' },
        tts: { activeProvider: 'dashscope-tts', dashscopeTts: { model: 'qwen-audio-3.1-tts-flash', rolePreset: 'magnetic-tech-male', useSharedDashScope: true } },
      },
    }),
    'utf8',
  );

  ensureWorkspace(projectDir);
  writeProject(projectDir, createProject({ projectId: 'docproj', title: 'Doctor Inspection Project' }));

  // Install skills into isolated fake HOME so allSynced can be verified accurately
  installClickVideoSkills({ home: homeDir, targets: ['claude'] });

  const report = await runDoctor({ configDir, projectPath: projectDir, home: homeDir, probeEncoders: false });
  assert.equal(report.node.ok, true);
  assert.equal(report.dependencies.ok, true);
  assert.equal(typeof report.media.ffmpeg.available, 'boolean');
  assert.equal(typeof report.media.ffprobe.available, 'boolean');
  assert.equal(typeof report.browser.available, 'boolean');
  assert.equal(report.skills.totalSkills, 5);
  assert.equal(report.skills.allSynced, true);
  assert.equal(report.config.tts.activeProvider, 'dashscope-tts');
  assert.equal(report.config.tts.model, 'qwen-audio-3.1-tts-flash');
  assert.equal(report.project.exists, true);
  assert.equal(report.project.projectId, 'docproj');
  assert.ok(report.mcpConfigSnippet?.mcpServers?.clickvideo?.args?.[0]?.endsWith('server.mjs'));
  assert.ok(existsSync(report.mcpConfigSnippet.mcpServers.clickvideo.args[0]));

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('secretRef'), false);
  assert.equal(serialized.includes('clickvideo:dashscope:secret'), false);

  const mcpRes = await handleMessage({
    id: 901,
    method: 'tools/call',
    params: {
      name: 'project_inspect',
      arguments: { action: 'doctor', configDir, projectPath: projectDir },
    },
  });
  assert.ok(!mcpRes.error && !mcpRes.result?.isError, JSON.stringify(mcpRes));
  const mcpText = mcpRes.result.content.find((c) => c.type === 'text').text;
  assert.equal(mcpText.includes('secretRef'), false);
  assert.equal(mcpText.includes('clickvideo:dashscope:secret'), false);
  const parsed = JSON.parse(mcpText);
  assert.equal(parsed.skills.totalSkills, 5);
  assert.equal(parsed.project.projectId, 'docproj');
});
