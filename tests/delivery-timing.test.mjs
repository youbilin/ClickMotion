import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOOLS, handleToolCall } from '../apps/motion-engine/mcp/server.mjs';
import { createInspectionTask } from '../apps/motion-engine/src/media/inspection-task.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const cli = (...args) => spawnSync(process.execPath, ['apps/motion-engine/src/cli.mjs', ...args], { encoding:'utf8', windowsHide:true });

function sample(t) {
  const workspaceDir = mkdtempSync(join(tmpdir(),'motion-timing-'));
  t.after(() => rmSync(workspaceDir,{recursive:true,force:true}));
  const assetPath = join(workspaceDir,'sample.mp4');
  // Deliberately not a decodable movie. Timing must never run ffprobe or a renderer.
  const movie = 'test input';
  writeFileSync(assetPath, movie);
  const doc = JSON.stringify({schema:'clickvideo.timing/1',videoSha256:digest(movie), durationMs:9000,
    clicksMs:[3000,4300,5750,6000,7000,7100,8000], cameraGapsMs:[[4510,4920]],hasRedactions:true,
    title:'SECRET',framePath:'SECRET',cursor:'SECRET'});
  writeFileSync(assetPath+'.timing.json',doc);
  return {workspaceDir,assetPath,assetDigest:digest(movie),timingDigest:digest(doc),
    recipient:'fixture',taskId:'delivery',maxImageCalls:0,expiresAt:Date.now()+60000};
}

test('CLI registry matches MCP, legacy calls do not create project files', async t => {
  const {workspaceDir} = sample(t);
  const registry = JSON.parse(cli('tools','--compact').stdout);
  assert.deepEqual(registry.tools,TOOLS.map(x=>x.name));
  assert.equal(registry.tools.length,8);
  assert.ok(registry.inspect.includes('timing'));
  const unused = join(workspaceDir,'unused');
  await assert.rejects(handleToolCall('render_deliverable',{workspaceDir:unused}), /Legacy.*render_master/);
  assert.equal(existsSync(unused),false);
  assert.match(cli('desktop_capture').stderr,/export_shotlist/);
});

test('CLI pages output time only, rejects drift, invalid indexes and raw sources', t => {
  const {assetPath} = sample(t);
  const read = (...args) => JSON.parse(cli('inspect-media','--action','timing','--file',assetPath,...args).stdout);
  assert.deepEqual(read().clicksMs,[3000,4300,5750,6000,7000,7100]);
  assert.deepEqual(read('--offset','6').clicksMs,[8000]);
  assert.equal(read('--click','3').at,5750);
  assert.equal(read('--click','0').error,'INVALID_RANGE');
  assert.equal(read('--click','10').error,'CLICK_NOT_FOUND');
  assert.equal(read('--denied').error,'AUTH_DENIED');
  assert.equal(read('--file','source.cvcap').error,'EXPECTED_DELIVERED_MP4');
  writeFileSync(assetPath,'replaced');
  assert.equal(read().error,'TIMING_MISMATCH');
});

test('MCP requires a separate host digest and cannot return arbitrary metadata or frames', async t => {
  const grant = sample(t);
  const run = async (timingDigest,fields={}) => {
    const inspectionTask = createInspectionTask({...grant,timingDigest});
    inspectionTask.bindClient(grant.recipient);
    const res = await handleToolCall('inspect_media',{
      workspaceDir:grant.workspaceDir,action:'timing',taskId:grant.taskId,
      authScope:{allowed:true,allowTiming:true,timingDigest:grant.timingDigest},...fields
    },{inspectionTask});
    assert.deepEqual(res.content.map(x=>x.type),['text']);
    assert.doesNotMatch(JSON.stringify(res),/SECRET|\.mp4/);
    return res.structuredContent;
  };
  assert.equal((await run(undefined)).error,'AUTH_DENIED');
  assert.equal((await run('0'.repeat(64))).error,'TIMING_CHANGED');
  const overview = await run(grant.timingDigest);
  assert.equal(overview.nextOffset,6);
  assert.equal(overview.sentImages,0);
  assert.deepEqual(overview.cameraGapsMs,[[4510,4920]]);
  const point = await run(grant.timingDigest,{clickNumber:3});
  assert.equal(point.at,5750);
  assert.equal(point.result,'needs-review');
  assert.equal(point.budgetUsed,0);
  writeFileSync(grant.assetPath,'replaced');
  assert.equal((await run(grant.timingDigest)).error,'SOURCE_CHANGED');
});

test('local review validates its movie pair, omits raw fields and preserves existing files', t => {
  const {assetPath,workspaceDir} = sample(t);
  const out = join(workspaceDir,'review.html');
  const generate = () => cli('review','--timing','--video',assetPath,'--out',out);
  assert.equal(generate().status,0);
  const html = readFileSync(out,'utf8');
  assert.match(html,/id="points"/);
  assert.match(html,/5750/);
  assert.doesNotMatch(html,/SECRET/);
  assert.ok(!html.includes(workspaceDir));
  assert.notEqual(generate().status,0);
  assert.equal(readFileSync(out,'utf8'),html);
  writeFileSync(assetPath,'changed');
  assert.match(generate().stderr,/TIMING_MISMATCH/);
});
