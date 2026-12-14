import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import { layoutCanvases } from '../apps/motion-engine/src/render/canvas-layout.mjs';
import { inspectBoxes } from '../apps/motion-engine/src/render/geometry-audit.mjs';

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-geometry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function scene(id, props) {
  return { id, primitive: 'continuous-canvas', durationMs: 2000, props };
}

test('compose_scenes rejects overlapping, clipped and subtitle-obscured manual nodes before encoding', async (t) => {
  const workspaceDir = workspace(t);
  const nodes = [
    { id: 'a', x: 700, y: 440, label: 'A' }, { id: 'b', x: 710, y: 460, label: 'B' },
    { id: 'clipped', x: 1910, y: 460, label: 'C' }, { id: 'low', x: 960, y: 1000, label: 'D' },
  ];
  const script = { segments: [scene('bad', { nodes, cameraKeyframes: [{ atMs: 0, x: 960, y: 443, zoom: 1 }] })] };
  const voiceResult = { captions: [{ startMs: 0, endMs: 2000, words: [{ startMs: 0, endMs: 2000, word: 'example' }] }] };
  const { structuredContent: result } = await handleToolCall('compose_scenes', { workspaceDir, script, voiceResult });
  assert.equal(result.geometryAudit.ok, false);
  for (const rule of ['OVERLAP', 'OUT_OF_BOUNDS', 'CAPTION_SAFE_ZONE_OVERLAP']) {
    assert.ok(result.geometryAudit.errors.some((e) => e.segmentId === 'bad' && e.rule === rule && e.rect.w > 0), rule);
  }
  assert.equal(result.contactSheetPath, null);
  await assert.rejects(handleToolCall('render_master', { workspaceDir }), /Geometry audit failed/);
  assert.equal(fs.existsSync(path.join(workspaceDir, 'master.mp4')), false);
  const skipped = await handleToolCall('compose_scenes', { workspaceDir, script, skipGeometryAudit: true });
  assert.equal(skipped.structuredContent.geometryAudit, null);
});

test('auto layout preserves shared coordinates, resolves camera steps and emits a real PNG sheet', async (t) => {
  const workspaceDir = workspace(t);
  const nodes = [{ id: 'a', group: 'capture', label: 'Input' }, { id: 'b', label: 'Output', appearAtMs: 600 }];
  const script = { segments: [
    scene('start', { nodes: nodes.slice(0, 1) }),
    scene('end', { nodes, edges: [{ from: 'a', to: 'b' }], cameraSteps: [
      { atMs: 0, fitAll: true }, { atMs: 800, focusNodeId: 'b', zoom: 1.2 },
      { atMs: 1500, focusGroupId: 'capture', zoom: 1.3 },
    ] }),
  ] };
  const { structuredContent: result } = await handleToolCall('compose_scenes', { workspaceDir, script });
  assert.deepEqual(result.geometryAudit.errors, []);
  assert.ok(result.geometryAudit.ok);
  assert.equal(fs.readFileSync(result.contactSheetPath).subarray(1, 4).toString(), 'PNG');
  const { segments } = JSON.parse(fs.readFileSync(result.timelinePath, 'utf8'));
  const props = segments[1].props;
  assert.ok(['elk', 'linear-spine'].includes(props.layoutEngine));
  assert.deepEqual(segments[0].props.nodes[0], props.nodes[0]);
  assert.ok(props.nodes[0].x < props.nodes[1].x);
  assert.equal(props.cameraKeyframes[1].x, props.nodes[1].x);
  assert.equal(props.cameraKeyframes[2].x, props.nodes[0].x);
});

test('linear-spine and manual layouts do not require ELK, small fonts trigger warnings', async () => {
  const props = { layout: { engine: 'linear-spine', direction: 'DOWN' }, nodes: [{ id: 'a' }, { id: 'b' }] };
  const manual = { nodes: [{ id: 'a', x: 7, y: 8 }] };
  await layoutCanvases({ width: 1920, height: 1080, segments: [scene('one', props), scene('two', manual)] });
  assert.ok(props.nodes[1].y > props.nodes[0].y);
  assert.deepEqual(manual.nodes, [{ id: 'a', x: 7, y: 8 }]);
  const audit = inspectBoxes([{ x: 0, y: 0, w: 30, h: 12, size: 11 }], { width: 1920, height: 1080 }, 'one', 500);
  assert.equal(audit.warnings[0].rule, 'SMALL_TEXT');
});
