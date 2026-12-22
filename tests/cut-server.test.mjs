import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {startStudio} from '../apps/motion-engine/src/studio/server.mjs';
import {fixture} from './cut-fixture.mjs';
import {ff,pcm} from './phone-fixture.mjs';
import {handleToolCall} from '../apps/motion-engine/mcp/server.mjs';

test('Server validates assets twice, refuses failed writes and concurrent adopts, and saves one recoverable change',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'cut-server-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {assetPath,data,proposal}=await fixture(dir);
  const server=await startStudio(dir);
  t.after(()=>server.close());
  const call=async(name,extra={})=>{
    const r=await fetch(server.url+name,{method:'POST',headers:{'content-type':'application/json',origin:new URL(server.url).origin},
      body:JSON.stringify({data,expected:1,proposal,...extra})});
    return r.json();
  };
  const saved=()=>fs.readFileSync(assetPath,'utf8');
  const initial=saved(),s=data.timeline.sequence;
  const previous=process.env.CLICKMOTION_STUDIO_PROJECT;
  t.after(()=>{if(previous===undefined)delete process.env.CLICKMOTION_STUDIO_PROJECT;else process.env.CLICKMOTION_STUDIO_PROJECT=previous;});
  process.env.CLICKMOTION_STUDIO_PROJECT=assetPath;
  const mcp=async args=>(await handleToolCall('edit_media',{assetPath,...args})).structuredContent;
  const read=await mcp({action:'studio-read',view:'clips'});
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,['apps/motion-engine/src/cli.mjs','studio-edit','--file',assetPath,...args]));
  assert.deepEqual(read,cli('--view','clips'));
  assert.equal(read.clips[2].occurrence,2);
  const draft=await mcp({action:'studio-propose',proposal});
  assert.equal(draft.mediaVerified,false);
  assert.deepEqual(draft.affected.picture,[[60,90]]);
  assert.ok(!JSON.stringify(draft).includes('.mp4'));
  const before=await call('export');
  assert.ok(before.stats.painted>0);
  const preview=await call('review-cut');
  assert.deepEqual(preview.report.affected,draft.affected);
  assert.equal(saved(),initial);
  const source=join(dir,s.assets[1].source),bytes=fs.readFileSync(source);
  fs.appendFileSync(source,'changed');
  assert.match((await call('accept-cut')).error,/原片已更换/);
  fs.unlinkSync(source);
  assert.match((await call('review-cut')).error,/原片缺失/);
  fs.writeFileSync(source,bytes);
  fs.writeFileSync(assetPath+'.lock','busy');
  assert.match((await call('accept-cut')).error,/EEXIST/);
  fs.unlinkSync(assetPath+'.lock');
  assert.equal(saved(),initial);
  const both=await Promise.all([call('accept-cut'),call('accept-cut')]);
  assert.equal(both.filter(r=>r.report?.applied).length,1);
  assert.match(both.find(r=>r.error).error,/冲突|REVISION_CONFLICT/);
  assert.match((await call('review-cut')).error,/冲突/);
  const accepted=JSON.parse(saved());
  assert.equal(accepted.undo.length,1);
  assert.equal(accepted.revision,2);
  assert.equal(cli('--view','clips','--clip',s.focus).clips[0].assetId,s.assets[1].id);
  const after=await call('export',{data:accepted});
  assert.equal(after.stats.painted,0);
  assert.equal(after.stats.reused,before.stats.painted);
  const colors=key=>{
    const raw=ff(['-i',join(dir,key),'-vf',"select='eq(n,0)+eq(n,59)+eq(n,60)+eq(n,89)+eq(n,90)',crop=2:2:10:10",
      '-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-']);
    return Array.from({length:5},(_,i)=>raw[i*12]>200?'R':raw[i*12+2]>200?'B':'?').join('');
  };
  assert.equal(colors(before.key),'RBRRB');
  assert.equal(colors(after.key),'RBBBB');
  assert.ok(pcm(join(dir,before.key)).equals(pcm(join(dir,after.key))));
  const recovery=execFileSync(process.execPath,['--input-type=module','-e',`
    import fs from 'node:fs';
    import {openProject} from './apps/motion-engine/src/studio/scene.js';
    const studio=openProject(JSON.parse(fs.readFileSync(process.argv[1])));
    console.log(JSON.stringify([studio.undo().timeline.sequence,studio.redo().timeline.sequence]));`,assetPath]);
  assert.deepEqual(JSON.parse(recovery),[s,accepted.timeline.sequence]);
});
