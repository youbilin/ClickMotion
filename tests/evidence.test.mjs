import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {handleToolCall} from '../apps/motion-engine/mcp/server.mjs';
import {createInspectionTask} from '../apps/motion-engine/src/media/inspection-task.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {ff} from './phone-fixture.mjs';

test('Evidence is version and host scoped, pages without disclosing images, denies revoked access',async t=>{
  const workspaceDir=fs.mkdtempSync(path.join(os.tmpdir(),'evidence-'));
  t.after(()=>fs.rmSync(workspaceDir,{recursive:true,force:true}));
  const assetPath=path.join(workspaceDir,'secret.mp4');
  ff(['-f','lavfi','-i',"color=white:s=160x90:r=5:d=4,negate=enable='mod(n,2)'",'-c:v','libx264',assetPath]);
  const grant={workspaceDir,assetPath,taskId:'one',recipient:'tester',assetDigest:await sha256File(assetPath),
    expiresAt:Date.now()+60000,maxImageCalls:1,allowImages:true};
  const task=createInspectionTask(grant);
  task.bindClient(grant.recipient);
  const run=async (extra={},inspectionTask=task)=>{
    const result=await handleToolCall('inspect_media',{action:'evidence',workspaceDir,taskId:grant.taskId,
      authScope:{allowed:true,allowImages:true},clientCapabilities:{vision:true},...extra},{inspectionTask});
    assert.equal(result.content.length,1);
    assert.doesNotMatch(result.content[0].text,/secret|framePath|filePath/);
    return result.structuredContent;
  };
  const first=await run(), {version}=first;
  assert.equal(first.cacheHit,false);
  assert.equal(first.sentImages,0);
  assert.equal(first.candidates.length,6);
  assert.equal(first.total,19);
  assert.equal(first.remainingImageCalls,1);
  assert.equal((await run({offset:6})).error,'EVIDENCE_VERSION_REQUIRED');
  const second=await run({offset:first.nextOffset,version});
  assert.equal(second.cacheHit,true);
  assert.equal(second.candidates[0].id,'obs-07');
  assert.equal((await run({observationId:'obs-08',version})).candidates[0].region.x,0);
  assert.equal((await run({startMs:3800})).total,1);
  assert.equal((await run({startMs:3800,endMs:3800})).error,'INVALID_RANGE');
  assert.equal((await run({authScope:{allowed:false}})).error,'AUTH_DENIED');
  const other=createInspectionTask({...grant,taskId:'two'});
  other.bindClient(grant.recipient);
  assert.equal((await run({taskId:'two',version},other)).error,'EVIDENCE_VERSION_REQUIRED');
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,['apps/motion-engine/src/cli.mjs','inspect-media',
    '--action','evidence','--file',assetPath,...args]));
  const page=cli();
  assert.equal(cli('--version',page.version,'--offset','6').candidates[0].id,'obs-07');
  assert.equal(page.version===version,false);
  fs.appendFileSync(assetPath,'changed');
  assert.equal((await run()).error,'SOURCE_CHANGED');
  task.revoke();
  assert.equal((await run()).error,'AUTH_DENIED');
  const restart=createInspectionTask(grant);
  restart.bindClient(grant.recipient);
  assert.equal((await run({},restart)).error,'AUTH_DENIED');
});
