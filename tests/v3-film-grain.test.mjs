import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import { captureStageFrames, composeTimeline } from '../apps/motion-engine/src/render/master-renderer.mjs';
import { planSegments } from '../apps/motion-engine/src/render/segment-cache.mjs';

const motion = createRequire(new URL('../apps/motion-engine/package.json', import.meta.url));
const { createCanvas, loadImage } = motion('@napi-rs/canvas');

function script() {
  const dark = { id: 'dark', primitive: 'editorial-statement', durationMs: 1200, props: { statement: 'X' } };
  return { segments: [dark, { ...dark, id: 'paper', palette: 'editorial-paper' },
    { id: 'screen', primitive: 'cvcap-stage', props: {}, durationMs: 1200 },
    { id: 'chart', primitive: 'benchmark-motion', durationMs: 1200,
      props: { series: [{ id: 'x', label: 'X', value: 10 }] } }] };
}

test('film grain accepts CLI and MCP opacity, and isolates cache changes to dark generated backgrounds', async (t) => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-grain-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));
  for (const filmGrain of [-1, 0.031, true, 'invalid', NaN]) {
    assert.throws(() => composeTimeline({ script: script(), filmGrain }), /filmGrain/);
  }
  const { structuredContent } = await handleToolCall('compose_scenes', {
    workspaceDir, script: script(), filmGrain: '0.025', skipGeometryAudit: true,
  });
  const timeline = JSON.parse(fs.readFileSync(structuredContent.timelinePath, 'utf8'));
  assert.equal(timeline.filmGrain, 0.025);
  const keys = async () => (await planSegments(timeline, workspaceDir, {})).map(({ file }) => file);
  const enabled = await keys();
  timeline.filmGrain = 0;
  const disabled = await keys();
  assert.deepEqual(enabled.map((v, i) => v !== disabled[i]), [true, false, false, true]);
  delete timeline.filmGrain;
  assert.deepEqual(await keys(), disabled);
  timeline.segments[1].carryOver = { mechanism: 'camera-pan' };
  const bridge = await keys();
  timeline.filmGrain = 0.03;
  assert.notEqual((await keys())[1], bridge[1], 'transition still contains the dark outgoing shot');
});

test('low resolution grain moves with virtual time, preserves foreground ink, paper and capture pixels', async () => {
  const { timeline } = composeTimeline({ script: script() });
  Object.assign(timeline, { width: 320, height: 180 });
  const capture = async (filmGrain) => {
    const result = await captureStageFrames({ timeline: { ...timeline, filmGrain },
      timestampsMs: [800, 900, 2000, 3200, 4400, 800] });
    assert.deepEqual(result.pageErrors, []);
    assert.deepEqual(result.failedUrls, []);
    return result.frames.map(({ png }) => png);
  };
  const off = await capture(0);
  const on = await capture(0.025);
  assert.ok(off[0].equals(off[1]));
  assert.ok(!on[0].equals(on[1]));
  assert.ok(on[0].equals(on[5]));
  assert.deepEqual(on.slice(0, 5).map((png, i) => png.equals(off[i])), [false, false, true, true, false]);
  const ctx = createCanvas(320, 180).getContext('2d');
  async function pixels(png) {
    ctx.drawImage(await loadImage(png), 0, 0);
    return ctx.getImageData(0, 0, 320, 180).data;
  }
  const before = await pixels(off[0]);
  const after = await pixels(on[0]);
  let ink = 0, changed = 0, peak = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (before[i] === 243 && before[i + 1] === 244 && before[i + 2] === 246) {
      ink++;
      assert.equal(after[i], before[i]);
    }
    if (before[i] !== after[i]) changed++;
    peak = Math.max(peak, Math.abs(before[i] - after[i]));
  }
  assert.ok(ink > 20 && changed > 10000 && peak <= 14, JSON.stringify({ ink, changed, peak }));
});
