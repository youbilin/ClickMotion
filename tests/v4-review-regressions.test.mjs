import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import { createInspectionTask } from '../apps/motion-engine/src/media/inspection-task.mjs';
import { inspectMedia, overviewCandidates, sha256File } from '../apps/motion-engine/src/media/inspect-media.mjs';
import { createMediaEditSession } from '../apps/motion-engine/src/media/edit-media.mjs';
import { CvcapWriter } from '../packages/cvcap/index.js';

function project(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'cv-regression-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

function movie(file, short = false) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
    short ? 'color=blue:s=160x90:d=1:r=10' : 'color=red:s=160x90:d=4:r=10',
    '-f', 'lavfi', '-i', 'sine=duration=4', '-c:v', 'libx264', '-c:a', 'aac', file]);
}

test('stdio inspection needs a host grant, counts concurrent calls, and remembers revocation', async t => {
  const changes = [1200, 2600, 3000, 7400, 9400, 9800].map(timeMs => ({ timeMs }));
  assert.deepEqual(overviewCandidates(changes, 4).map(c => c.timeMs), [1200, 2600, 7400, 9400]);
  const workspaceDir = project(t);
  const assetPath = path.join(workspaceDir, 'clip.mp4');
  movie(assetPath);
  const grant = { taskId: 'test', recipient: 'local-test', assetPath, workspaceDir, allowImages: true,
    assetDigest: await sha256File(assetPath), maxImageCalls: 1, expiresAt: Date.now() + 60000 };
  const request = { action: 'detail', taskId: grant.taskId, workspaceDir, assetPath, timeMs: 3000,
    clientCapabilities: { vision: true }, authScope: { allowed: true, allowImages: true },
    budget: { maxImageCalls: 100, usedImageCalls: 0 } };
  const denied = await handleToolCall('inspect_media', request);
  assert.equal(denied.structuredContent.error, 'AUTH_DENIED');
  const child = spawn(process.execPath, ['mcp/server.mjs'], {
    env: { ...process.env, CLICKMOTION_INSPECTION_GRANT: JSON.stringify(grant) },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value).result;
  function send(id, args) {
    const method = id === 0 ? 'initialize' : 'tools/call';
    const params = id === 0 ? { clientInfo: { name: grant.recipient } } : { name: 'inspect_media', arguments: args };
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  }
  try {
    send(0);
    await read();
    send(1, { action: 'overview', assetPath, workspaceDir });
    assert.equal((await read()).structuredContent.error, 'AUTH_DENIED');
    send(2, { ...request, workspaceDir: path.join(workspaceDir, 'other') });
    assert.equal((await read()).structuredContent.error, 'AUTH_DENIED');
    send(3, request);
    send(4, request);
    const both = [await read(), await read()];
    assert.equal(both.flatMap(r => r.content).filter(c => c.type === 'image').length, 1);
    assert.ok(both.some(r => r.structuredContent.error === 'BUDGET_EXHAUSTED'));
    send(5, { ...request, authScope: { revoked: true } });
    await read();
    send(6, request);
    assert.equal((await read()).structuredContent.error, 'AUTH_DENIED');
  } finally {
    child.stdin.end();
    if (child.exitCode == null) await new Promise(resolve => child.once('close', resolve));
  }
  const other = path.join(workspaceDir, 'sound-tail.mp4');
  movie(other, true);
  const result = await inspectMedia({ ...request, outDir: path.join(workspaceDir, 'media-frames'), assetPath: other });
  assert.equal(result.error, 'FRAME_EXTRACTION_FAILED');
  const restarted = createInspectionTask(grant);
  restarted.bindClient(grant.recipient);
  assert.equal((await restarted.inspect(request, workspaceDir)).error, 'AUTH_DENIED');
  const task = createInspectionTask({ ...grant, taskId: 'new' });
  task.bindClient(grant.recipient);
  fs.copyFileSync(other, assetPath);
  assert.equal((await task.inspect({ ...request, taskId: 'new' }, workspaceDir)).error, 'SOURCE_CHANGED');
});

test('MP4 revisions and undo reopen only for the same workspace and source digest', async t => {
  const workspaceDir = project(t);
  const assetPath = path.join(workspaceDir, 'clip.mp4');
  movie(assetPath);
  const call = async (action, args = {}) => (await handleToolCall('edit_media',
    { action, workspaceDir, assetPath, ...args })).structuredContent;
  const clips = [{ startMs: 500, endMs: 1200 }];
  const { draft } = await call('propose', { clips });
  assert.equal((await call('apply', { draftId: draft.draftId })).revision, 1);
  const state = await call('state', { workspaceDir: path.join(workspaceDir, 'other') });
  assert.equal(state.revision, 0);
  assert.deepEqual(state.draftIds, []);
  assert.equal((await call('state')).activeClips[0].startMs, 500);
  assert.equal((await call('undo', { expectedRevision: 0 })).error, 'REVISION_CONFLICT');
  assert.equal((await call('undo')).activeClips[0].startMs, 0);
  const session = await createMediaEditSession({ assetPath });
  const live = session.propose({ clips, baseRevision: 0 }).draft;
  const outputPath = path.join(workspaceDir, 'output.mp4');
  fs.writeFileSync(outputPath, 'previous');
  assert.equal((await session.renderDraft(live.draftId, assetPath)).error, 'OUTPUT_IS_SOURCE');
  movie(assetPath, true);
  assert.equal(session.apply(live.draftId).error, 'SOURCE_CHANGED');
  assert.equal((await session.renderDraft(live.draftId, outputPath)).error, 'SOURCE_CHANGED');
  assert.equal((await call('render', { draftId: draft.draftId, outputPath })).ok, false);
  assert.equal(fs.readFileSync(outputPath, 'utf8'), 'previous');
});

test('five actual segments retain bindings with a selective task, then preview, apply, reopen and undo', async t => {
  const workspaceDir = project(t);
  const script = { projectId: 'dayboard', title: 'Five shots', segments: [8, 8, 20, 12, 12].map((d, i) => ({
    id: 'seg-' + (i + 1), durationMs: d * 1000, primitive: 'cvcap-stage',
    sourceKind: 'desktop-capture', desktopShot: { title: 'Shot ' + i }, props: {},
  })) };
  const call = async (name, args) => (await handleToolCall(name, { workspaceDir, ...args })).structuredContent;
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const { shotlistPath, shotlist } = await call('export_shotlist', { script });
  async function record(shot, duration, name) {
    const dir = path.join(workspaceDir, name + '.cvcap');
    const writer = new CvcapWriter(dir, { width: 64, height: 36, nominalFps: 1, shotId: shot.shotId,
      encoding: 'cvf-tile-qoi' });
    for (let i = 0; i < duration; i++) await writer.writeFrame(i * 1000, new Uint8Array(64 * 36 * 4).fill(180));
    await writer.finish({ durationMs: duration * 1000, autoZoom: false });
    Object.assign(shot, { status: 'recorded', cvcapPath: './' + name + '.cvcap' });
  }
  for (const shot of shotlist.shots) await record(shot, shot.durationTargetSec, shot.shotId);
  fs.writeFileSync(shotlistPath, JSON.stringify(shotlist));
  const shotId = 'shot_03';
  const task = await call('export_shotlist', { script, selectedShotIds: [shotId] });
  assert.equal(task.shotlist.shots.length, 1);
  assert.equal(task.shotlist.shots[0].shotId, shotId);
  assert.deepEqual(read(shotlistPath), shotlist);
  const composition = { script, skipGeometryAudit: true,
    voiceResult: { captions: [{ id: 'cap4', sceneId: 'seg-4', startMs: 38000, endMs: 39200, manualOffsetY: -36 }] } };
  const { timelinePath } = await call('compose_scenes', composition);
  assert.equal(Object.keys(read(timelinePath).cvcapMounts).length, 5);
  // Discard the first preview without altering the original, then supply a second take.
  await record(task.shotlist.shots[0], 19, 'discarded');
  fs.writeFileSync(task.shotlistPath, JSON.stringify(task.shotlist));
  const rejected = await call('compose_scenes', { action:'preview_take', shotId, compact:true,
    takeShotlistPath:task.shotlistPath });
  assert.equal(rejected.totalDurationMs,59000);
  assert.equal(read(timelinePath).totalDurationMs,60000);
  await record(task.shotlist.shots[0], 22, 'replacement');
  fs.writeFileSync(task.shotlistPath, JSON.stringify(task.shotlist));
  const params = { shotId, takeShotlistPath: task.shotlistPath };
  const preview = await call('compose_scenes', { ...params, action: 'preview_take' });
  assert.equal(preview.totalDurationMs, 62000);
  assert.equal(read(timelinePath).totalDurationMs, 60000);
  const apply = { ...params, action: 'apply_take', baseRevision: preview.baseRevision, assetDigest: preview.assetDigest };
  assert.equal((await call('compose_scenes', { ...apply, assetDigest: rejected.assetDigest })).error, 'SOURCE_CHANGED');
  assert.equal((await call('compose_scenes', apply)).totalDurationMs, 62000);
  assert.equal((await call('compose_scenes', apply)).error, 'REVISION_CONFLICT');
  assert.equal((await call('compose_scenes', composition)).totalDurationMs, 62000);
  const changed = read(timelinePath);
  assert.equal(changed.captions[0].startMs, 40000);
  assert.equal(changed.captions[0].manualOffsetY, -36);
  assert.equal(path.basename(changed.cvcapMounts['seg-3']), 'replacement.cvcap');
  assert.equal((await call('compose_scenes', { action: 'revert_take', shotId,
    baseRevision: changed.revision })).totalDurationMs, 60000);
  assert.equal(read(timelinePath).captions[0].startMs, 38000);
  assert.equal(path.basename(read(timelinePath).cvcapMounts['seg-3']), 'shot_03.cvcap');
  const reopened = await call('compose_scenes', composition);
  const redo = { action:'redo_take', shotId, baseRevision:reopened.revision };
  assert.equal((await call('compose_scenes', redo)).totalDurationMs,62000);
  assert.equal(read(timelinePath).captions[0].manualOffsetY,-36);
  assert.equal((await call('compose_scenes', redo)).error,'REVISION_CONFLICT');
  const undo = await call('compose_scenes', {action:'revert_take',shotId,baseRevision:read(timelinePath).revision});
  const candidate = await call('compose_scenes', { ...params, action:'preview_take', compact:true });
  assert.equal(candidate.timeline,undefined);
  assert.equal(candidate.change.deltaMs,2000);
  const locked = read(timelinePath);
  locked.captions[0].locked = true;
  fs.writeFileSync(timelinePath,JSON.stringify(locked));
  assert.equal((await call('compose_scenes', { ...redo,baseRevision:undo.revision })).error,'LOCKED_TIMING_CONFLICT');
  assert.equal((await call('compose_scenes', { ...params, action:'preview_take' })).error,'LOCKED_TIMING_CONFLICT');
  assert.deepEqual(read(timelinePath),locked);
  fs.appendFileSync(path.join(workspaceDir,'replacement.cvcap','manifest.json'),' ');
  assert.equal((await call('compose_scenes', { ...redo,baseRevision:undo.revision })).error,'SOURCE_CHANGED');
  fs.writeFileSync(shotlistPath, '{');
  await assert.rejects(() => call('export_shotlist', { script, selectedShotIds: [shotId] }));
  assert.equal(fs.readFileSync(shotlistPath, 'utf8'), '{');
});
