import { test } from 'node:test';
import { createInspectionTask } from '../apps/motion-engine/src/media/inspection-task.mjs';
import { sha256File } from '../apps/motion-engine/src/media/inspect-media.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectMedia } from '../apps/motion-engine/src/media/inspect-media.mjs';
import { handleMessage } from '../apps/motion-engine/mcp/server.mjs';

test('Round 3: 30s 1080p MP4 streaming analysis avoids ENOBUFS and end-of-video detail frame succeeds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clickmotion-v4-r3-1080p-'));
  try {
    const srcMp4 = join(dir, 'long-1080p.mp4');
    // 30s @ 10fps, 1920x1080 (previously exceeded 256 MiB maxBuffer at ~25.9s)
    execFileSync('ffmpeg', [
      '-v', 'error',
      '-y',
      '-f', 'lavfi',
      '-i', 'color=c=0x161b22:s=1920x1080:r=10:d=30',
      '-vf',
      "drawbox=x=200:y=150:w=400:h=200:color=0xff5555@1.0:t=fill:enable='between(t,12.0,13.0)'",
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-pix_fmt', 'yuv420p',
      srcMp4,
    ]);

    const overview = await inspectMedia({
      action: 'overview',
      assetPath: srcMp4,
      clientCapabilities: { vision: true },
      authScope: { allowed: true, allowImages: true },
      budget: { maxImageCalls: 2, usedImageCalls: 0 },
      outDir: join(dir, 'frames'),
    });

    assert.equal(overview.ok, true);
    assert.equal(overview.meta.width, 1920);
    assert.equal(overview.meta.height, 1080);
    assert.ok(overview.meta.durationMs >= 29500);
    assert.ok(overview.observations.length >= 1, 'should detect the 12s-13s visual change');
    assert.ok(overview.imagesReturned >= 1, 'vision overview with outDir should extract keyframe(s)');
    assert.ok(existsSync(overview.overviewFrames[0].framePath));

    // End-of-video detail request (exact durationMs) must extract a real non-empty PNG
    const endDetail = await inspectMedia({
      action: 'detail',
      assetPath: srcMp4,
      clientCapabilities: { vision: true },
      authScope: { allowed: true, allowImages: true },
      budget: { maxImageCalls: 2, usedImageCalls: 0 },
      timeMs: overview.meta.durationMs,
      outDir: join(dir, 'frames'),
    });
    assert.equal(endDetail.ok, true);
    assert.equal(endDetail.sentImages, 1);
    assert.ok(existsSync(endDetail.framePath));
    assert.ok(statSync(endDetail.framePath).size > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Round 3: MCP server exposes inspect_media (with native image blocks) and edit_media', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clickmotion-v4-r3-mcp-'));
  try {
    const listReply = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const toolNames = listReply.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('inspect_media'), 'tools/list should include inspect_media');
    assert.ok(toolNames.includes('edit_media'), 'tools/list should include edit_media');

    const srcMp4 = join(dir, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0x111827:s=320x180:r=30:d=4',
      '-vf', "drawbox=x=40:y=40:w=100:h=60:color=0x22c55e@1.0:t=fill:enable='between(t,1.2,2.0)'",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      srcMp4,
    ]);

    const inspectionTask = createInspectionTask({
      taskId: 'sample', recipient: 'test', workspaceDir: dir, assetPath: srcMp4,
      assetDigest: await sha256File(srcMp4), maxImageCalls: 4,
      allowImages: true, expiresAt: Date.now() + 60000,
    });
    inspectionTask.bindClient('test');
    const access = { taskId: 'sample', clientCapabilities: { vision: true }, authScope: { allowed: true, allowImages: true } };
    const overviewReply = await handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'inspect_media',
        arguments: {
          workspaceDir: dir,
          action: 'overview',
          assetPath: srcMp4, ...access,
        },
      },
    }, { inspectionTask });
    assert.equal(overviewReply.result.isError, undefined);
    assert.equal(overviewReply.result.structuredContent.ok, true);
    const overviewImages = overviewReply.result.content.filter((c) => c.type === 'image');
    assert.ok(overviewImages.length >= 1, 'MCP inspect_media overview should return native image content blocks');
    assert.equal(overviewImages[0].mimeType, 'image/png');
    assert.ok(overviewImages[0].data.length > 100);

    const detailReply = await handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'inspect_media',
        arguments: {
          workspaceDir: dir,
          action: 'detail',
          assetPath: srcMp4,
          timeMs: 1500, ...access,
        },
      },
    }, { inspectionTask });
    assert.equal(detailReply.result.structuredContent.ok, true);
    const detailImages = detailReply.result.content.filter((c) => c.type === 'image');
    assert.equal(detailImages.length, 1);

    const outMp4 = join(dir, 'mcp-cut.mp4');
    const cutReply = await handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'edit_media',
        arguments: {
          workspaceDir: dir,
          action: 'cut',
          assetPath: srcMp4,
          outputPath: outMp4,
          clips: [{ startMs: 1000, endMs: 2200, reason: 'green-box' }],
        },
      },
    });
    assert.equal(cutReply.result.structuredContent.ok, true);
    assert.equal(cutReply.result.structuredContent.render.sourceUnchanged, true);
    assert.ok(existsSync(outMp4));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
