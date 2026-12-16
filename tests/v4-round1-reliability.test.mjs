import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CvcapWriter } from '../packages/cvcap/index.js';
import { captureStageFrames } from '../apps/motion-engine/src/render/master-renderer.mjs';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import { evaluatePrivacyDeliveryGate } from '../apps/motion-engine/src/script/timeline-revision.mjs';

test('Round 1: privacy gate rejects missing audit on viewer-mp4 tier', () => {
  const res = evaluatePrivacyDeliveryGate({ deliveryTier: 'viewer-mp4' });
  assert.equal(res.allowed, false);
  assert.equal(res.recoveryAction, 'return-to-capture-bake-safe-copy');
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
    assert.equal(firstExport.shotlist.outputDir, './captures');
    assert.ok(fs.statSync(path.join(wsDir, 'captures')).isDirectory());
    const custom = path.join(wsDir, 'subfolder', 'shotlist.json');
    const send = async outputDir => (await handleToolCall('export_shotlist', {
      workspaceDir: wsDir, script, shotlistPath: custom, outputDir,
    })).structuredContent.shotlist.outputDir;
    assert.equal(await send('./local-takes'), './local-takes');
    assert.ok(fs.statSync(path.join(wsDir, 'subfolder', 'local-takes')).isDirectory());
    assert.equal(await send(), './local-takes');
    const absolute = path.join(wsDir, 'external');
    assert.equal(await send(absolute), absolute);
    assert.ok(fs.statSync(absolute).isDirectory());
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

    assert.equal(composed.contactSheetPath, null);
    assert.match(composed.privacyBlock, /PRIVACY_DELIVERY_BLOCKED/);
    assert.equal(fs.existsSync(path.join(wsDir, 'contact-sheet.png')), false);
    // render_master must block unbaked cuts & redactions
    await assert.rejects(
      () => handleToolCall('render_master', { workspaceDir: wsDir, fps: 5, resolution: '720p', maxWorkers: 1 }),
      /PRIVACY_DELIVERY_BLOCKED/,
    );
    const manifestPath = path.join(capDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath));
    manifest.tracks.edit = 'recipe.json';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const recipePath = path.join(capDir, 'recipe.json');
    fs.renameSync(path.join(capDir, 'edit.json'), recipePath);
    const recipe = JSON.parse(fs.readFileSync(recipePath));
    for (const value of [recipe, { ...recipe, cuts: [], redactions: [], cameraPip: { backgroundRemoval: 'onnx-portrait' } }, {}, null]) {
      if (value) fs.writeFileSync(recipePath, JSON.stringify(value));
      else fs.unlinkSync(recipePath);
      const scene = await handleToolCall('compose_scenes', { workspaceDir: wsDir, script, generateContactSheet: true });
      assert.equal(scene.structuredContent.contactSheetPath, null);
      await assert.rejects(() => captureStageFrames({ timeline }), /PRIVACY_DELIVERY_BLOCKED/);
      assert.equal(fs.existsSync(path.join(wsDir, 'contact-sheet.png')), false);
      await assert.rejects(() => handleToolCall('render_master', { workspaceDir: wsDir }), /PRIVACY_DELIVERY_BLOCKED/);
    }
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});
