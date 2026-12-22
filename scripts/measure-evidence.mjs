// Local synthetic fixtures only. stdout is a stream of compact JSON payloads.
// Pipe to scripts/count-evidence.py when an optional tokenizer is available.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {handleToolCall} from '../apps/motion-engine/mcp/server.mjs';
import {createInspectionTask} from '../apps/motion-engine/src/media/inspection-task.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';

const workspaceDir=fs.mkdtempSync(path.join(os.tmpdir(),'motion-measure-'));
const print=(label,payload)=>console.log(JSON.stringify([label,payload]));
try{
  print('tools',JSON.parse(execFileSync(process.execPath,['apps/motion-engine/src/cli.mjs','tools','--compact'])));
  for(const [name,seconds,interval] of [['sparse',30,15],['tone',30,5],['long',610,10]]){
    const assetPath=path.join(workspaceDir,name+'.mp4');
    execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',
      `color=white:s=160x90:r=5:d=${seconds},negate=enable='mod(floor(n/${interval}),2)'`,
      ...(name==='tone'?['-f','lavfi','-i','sine=frequency=440:duration=30']:[]),'-c:v','libx264',assetPath]);
    const grant={workspaceDir,assetPath,taskId:name,recipient:'bench',assetDigest:await sha256File(assetPath),
      expiresAt:Date.now()+60000,maxImageCalls:0};
    const inspectionTask=createInspectionTask(grant);
    inspectionTask.bindClient(grant.recipient);
    const read=async(action,extra={})=>{
      const time=performance.now();
      const result=await handleToolCall('inspect_media',{action,workspaceDir,taskId:name,authScope:{allowed:true},...extra},{inspectionTask});
      if(!extra.startMs||extra.endMs===seconds*1000) console.error(name,action,Math.round(performance.now()-time)+'ms');
      assert.equal(result.structuredContent.ok,true);
      return result.structuredContent;
    };
    const baseline=await read('overview');
    print(name+'/full',baseline);
    const first=await read('evidence');
    print(name+'/first',first);
    assert.equal(first.total,seconds*5/interval-1);
    const times=[];
    let page=first;
    while(true){
      times.push(...page.candidates.map(c=>c.reviewMs[0]));
      if(page.nextOffset===null)break;
      page=await read('evidence',{offset:page.nextOffset,version:first.version});
    }
    assert.deepEqual(times,baseline.observations.map(o=>o.timeMs));
    for(let i=0;i<10;i++){
      const startMs=i*(seconds*1000-3000)/9|0, endMs=startMs+3000;
      const res=await read('evidence',{startMs,endMs});
      const expected=times.filter(ms=>ms<endMs&&ms+200>startMs);
      assert.deepEqual(res.candidates.map(c=>c.reviewMs[0]),expected);
      assert.equal(res.cacheHit,true);
      assert.equal(res.result,'needs-review');
      assert.ok(!JSON.stringify(res).includes(workspaceDir));
      print(name+'/window',res);
    }
  }
}finally{fs.rmSync(workspaceDir,{recursive:true,force:true});}
