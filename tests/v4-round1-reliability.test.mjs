import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CvcapWriter, normalizeEditRecipe } from '../packages/cvcap/index.js';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import { evaluatePrivacyDeliveryGate } from '../apps/motion-engine/src/script/timeline-revision.mjs';
import { recalculateSmartZoomsWithProtection } from '../apps/capture-studio/ui/src/renderer/smart-zoom.js';

test('Round 1: privacy gate rejects missing audit on viewer-mp4 tier', () => {
  const res = evaluatePrivacyDeliveryGate({ deliveryTier: 'viewer-mp4' });
  assert.equal(res.allowed, false);
  assert.equal(res.recoveryAction, 'return-to-capture-bake-safe-copy');
});

test('Round 1: normalizeEditRecipe preserves zoom locked flag and suppressedZoomRanges, and smart-zoom avoids duplicate IDs', () => {
  const normalized = normalizeEditRecipe({
    zooms: [
      { id: 'z1', startMs: 1000, endMs: 2500, fx: 0.3, fy: 0.4, scale: 1.8, source: 'manual', locked: true },
    ],
    suppressedZoomRanges: [{ startMs: 4000, endMs: 5500 }],
  });
  assert.equal(normalized.zooms[0].locked, true);
  assert.deepEqual(normalized.suppressedZoomRanges, [{ startMs: 4000, endMs: 5500 }]);

  const events = [
    { t: 6000, kind: 'click', nx: 0.7, ny: 0.7 },
    { t: 6500, kind: 'click', nx: 0.72, ny: 0.71 },
  ];
  const merged = recalculateSmartZoomsWithProtection(events, 10000, normalized.zooms, {
    suppressedRanges: normalized.suppressedZoomRanges,
  });
  const ids = merged.map((z) => z.id);
  assert.equal(new Set(ids).size, ids.length, `Duplicate zoom IDs detected: ${ids.join(', ')}`);
  assert.ok(merged.some((z) => z.id === 'z1' && z.locked === true));
});

test('Round 1: MCP export_shotlist preserves bindings, compose_scenes resolves relative paths, and render_master blocks unbaked privacy edits', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-round1-'));
  try {
    const capDir = path.join(wsDir, 'test.cvcap');
    const edit = {
      cuts: [{ id: 'c1', startMs: 0, endMs: 800, reason: 'manual' }],
      redactions: [{ id: 'r1', mode: 'solid', startMs: 0, endMs: 2000, x: 0.25, y: 0.25, w: 0.5, h: 0.5 }],
    };
    const writer = new CvcapWriter(capDir, {
      width: 64,
      height: 36,
      nominalFps: 5,
      encoding: 'cvf-tile-qoi',
      edit,
      shotId: 'take3',
    });
    const frame = new Uint8Array(64 * 36 * 4);
    for (let i = 0; i < 5; i += 1) {
      await writer.writeFrame(i * 200, frame);
    }
    await writer.finish({ durationMs: 1000, autoZoom: false });

    const script = {
      projectId: 'round1-smoke',
      title: 'Round 1 Smoke',
      segments: [
        {
          id: 'seg3',
          primitive: 'cvcap-stage',
          durationMs: 1000,
          sourceKind: 'desktop-capture',
          desktopShot: { title: 'test', shotId: 'take3' },
          props: { zoomScale: 1 },
        },
      ],
    };

    const firstExport = (await handleToolCall('export_shotlist', { workspaceDir: wsDir, script })).structuredContent;
    firstExport.shotlist.shots[0].status = 'recorded';
    firstExport.shotlist.shots[0].cvcapPath = './test.cvcap';
    fs.writeFileSync(firstExport.shotlistPath, JSON.stringify(firstExport.shotlist, null, 2));

    // Re-export must preserve recorded status and cvcapPath
    const secondExport = (await handleToolCall('export_shotlist', { workspaceDir: wsDir, script })).structuredContent;
    assert.equal(secondExport.shotlist.shots[0].status, 'recorded');
    assert.equal(secondExport.shotlist.shots[0].cvcapPath, './test.cvcap');

    // compose_scenes must resolve ./test.cvcap against workspaceDir, not process.cwd()
    const composed = (await handleToolCall('compose_scenes', {
      workspaceDir: wsDir,
      script,
      fps: 5,
      resolution: '720p',
    })).structuredContent;
    const timeline = JSON.parse(fs.readFileSync(composed.timelinePath, 'utf8'));
    assert.deepEqual(Object.keys(timeline.cvcapMounts), ['seg3']);

    // render_master must block unbaked cuts & redactions
    await assert.rejects(
      () => handleToolCall('render_master', { workspaceDir: wsDir, fps: 5, resolution: '720p', maxWorkers: 1 }),
      /PRIVACY_DELIVERY_BLOCKED/,
    );
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});
