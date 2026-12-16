import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { handleToolCall, TOOLS } from '../apps/motion-engine/mcp/server.mjs';
import { PRIMITIVES } from '../apps/motion-engine/src/script/choreography.mjs';
import { probeMedia } from '../apps/motion-engine/src/render/media.mjs';
import { installClickVideoSkills } from '../scripts/install-skills.mjs';

test('installed V3 examples run through all six tools, geometry checks and preview export', async (t) => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-skill-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true, maxRetries: 3 }));
  const skills = path.join(workspaceDir, 'skills');
  installClickVideoSkills({ dirs: [skills] });
  const read = (file) => fs.readFileSync(path.join(skills, 'clickmotion-v3', file), 'utf8');
  const router = read('SKILL.md');
  const example = (ref) => JSON.parse(read('references/' + ref + '.md').split('~~~json')[1].split('~~~')[0]);
  const segments = example('primitives');
  assert.deepEqual(new Set(segments.map((seg) => seg.primitive)), new Set(PRIMITIVES));
  const called = new Set();
  async function run(tool, args) {
    assert.ok(router.includes(tool));
    called.add(tool);
    return (await handleToolCall(tool, { workspaceDir, ...args })).structuredContent;
  }
  await run('research_and_script', {
    topic: 'Trace an illustrative export', nonObviousInsight: 'Separate read and encode costs before comparing a single total.',
    hardProofs: [
      { claim: 'The stage interpolates shared elements', filePath: 'apps/motion-engine/src/render/carry-over.js' },
      { claim: 'Composition supports timed events', filePath: 'apps/motion-engine/src/primitives/sequence-lane.js' },
    ],
    tradeOffs: ['The timings in this example are illustrative.'], segments,
    beats: { concreteStakes: 'Export time', mentalModel: 'Split work', causalMechanism: 'Pipeline',
      proofInAction: 'Trace the example', sharpBoundary: 'Measure real clips separately' },
  });
  const { shotlist } = await run('export_shotlist', {});
  assert.equal(shotlist.shots.length, 1);
  const { shotId } = shotlist.shots[0];
  const capture = await run('capture_web', { shotId, html: '<button>Export</button>',
    selectors: ['button'], width: 640, height: 360, deviceScaleFactor: 1 });
  assert.ok(fs.existsSync(capture.cvcapDir));
  const voice = await run('voice_and_captions', example('voice-and-audio'));
  assert.equal(voice.provider, 'synthetic');
  assert.ok(voice.captionCount > 0);
  const scene = await run('compose_scenes', { webCaptures: { [shotId]: capture },
    resolution: '720p', fps: 2, filmGrain: 0.025 });
  assert.deepEqual(scene.geometryAudit.errors, []);
  assert.ok(fs.statSync(scene.contactSheetPath).size > 1000);
  const timeline = JSON.parse(fs.readFileSync(scene.timelinePath, 'utf8'));
  assert.ok(timeline.segments.find((seg) => seg.desktopShot).props.cvcapUrl);
  assert.ok(timeline.segments.find((seg) => seg.primitive === 'code-magic-move').props.steps[0].tokens.length);
  const preview = await run('render_master', { mode: 'preview', encoder: 'libx264', segmentCache: false });
  assert.deepEqual(called, new Set(['research_and_script', 'export_shotlist', 'capture_web',
    'voice_and_captions', 'compose_scenes', 'render_master']));
  const denied = await run('inspect_media', { action: 'detail', assetPath: preview.outputPath });
  assert.equal(denied.error, 'AUTH_DENIED');
  const state = await run('edit_media', { action: 'state', assetPath: preview.outputPath });
  assert.equal(state.revision, 0);
  assert.deepEqual(called, new Set(TOOLS.map((tool) => tool.name)));
  const { streams } = await probeMedia(preview.outputPath);
  assert.equal(+streams.find((stream) => stream.codec_type === 'video').nb_frames, Math.ceil(scene.totalDurationMs / 500));
  assert.ok(streams.some((stream) => stream.codec_name === 'aac'));
});
