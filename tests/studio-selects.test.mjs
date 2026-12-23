import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {project,openProject,layer} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset,duration,sourcesAt} from '../apps/motion-engine/src/studio/sequence.js';
import {scanSelects} from '../apps/motion-engine/src/studio/select-media.mjs';
import {candidates,suggest,readSelects,proposedOrder} from '../apps/motion-engine/src/studio/selects.js';
import {assemble} from '../apps/motion-engine/src/studio/rough-cut.js';
import {handleToolCall} from '../apps/motion-engine/mcp/server.mjs';
import {selectionFixture} from './select-fixture.mjs';

test('MP4 proxy scans, authorized paged reads, order preview, source seams and stale file refusal',async ctx=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'selects-'));
  ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const t=await selectionFixture(dir),s=t.sequence;
  const groups=await scanSelects(dir,s),list=candidates(s,groups);
  const order=suggest(list);
  assert.deepEqual(order,['A0','B45','C90']);
  assert.equal(list.length,9);
  assert.equal(list[0].item.audio,100);
  assert.equal(list[6].item.audio,null);
  assert.ok(list[6].item.motion>0);
  s.selects={groups,order,share:false};
  assert.throws(()=>readSelects(t),/NOT_SHARED/);
  groups[0].items[0].mark='star';
  groups[1].items[1].mark='skip';
  s.selects.share=true;
  assert.deepEqual(await scanSelects(dir,s),groups);
  const assetPath=join(dir,t.id+'.motion.json'),studio=openProject(t);
  const before=JSON.stringify(studio.serialize());
  fs.writeFileSync(assetPath,before);
  const prev=process.env.CLICKMOTION_STUDIO_PROJECT;
  ctx.after(()=>{if(prev===undefined)delete process.env.CLICKMOTION_STUDIO_PROJECT;else process.env.CLICKMOTION_STUDIO_PROJECT=prev;});
  process.env.CLICKMOTION_STUDIO_PROJECT=assetPath;
  const call=async args=>(await handleToolCall('edit_media',{assetPath,...args})).structuredContent;
  const page=await call({action:'studio-read',view:'selects'});
  assert.deepEqual(page,JSON.parse(execFileSync(process.execPath,['apps/motion-engine/src/cli.mjs',
    'studio-edit','--file',assetPath,'--view','selects'])));
  assert.equal(page.items[0].start,30);
  assert.equal(page.nextOffset,6);
  assert.equal(page.items[0].mark,'star');
  assert.equal(page.items[4].mark,'skip');
  assert.doesNotMatch(JSON.stringify(page),/mp4|source |proxy|digest/);
  assert.equal(readSelects(t,{offset:6}).items.length,3);
  const proposal={projectId:t.id,baseRevision:1,assembly:[...order].reverse()};
  assert.equal((await call({action:'studio-propose',proposal})).frames,450);
  for(const patch of [{projectId:'other'},{baseRevision:2},{changes:[]},{assembly:[]},
    {assembly:['A0','A45']},{assembly:[list[4].id]},{assembly:['C0','Z7']}]){
    assert.equal((await call({action:'studio-propose',proposal:{...proposal,...patch}})).ok,false);
  }
  assert.equal(fs.readFileSync(assetPath,'utf8'),before);
  studio.change(next=>assemble(next,{...s.selects,order:proposedOrder(t,proposal)}));
  const next=studio.getState().timeline;
  assert.equal(duration(next),450);
  for(const f of [0,149,150,299,300,449]){
    const hits=sourcesAt(next.sequence,f);
    assert.equal(hits.length,f<150?1:2);
    for(const hit of hits)assert.equal(hit.sourceFrame,[120,75,30][Math.floor(f/150)]+f%150);
  }
  const saved=openProject(studio.serialize());
  assert.deepEqual(saved.undo().timeline.sequence,s);
  assert.deepEqual(saved.redo().timeline.sequence,next.sequence);
  fs.appendFileSync(join(dir,s.assets[0].media),'changed');
  await assert.rejects(scanSelects(dir,s),/更换/);
});

function example(){
  const t=project(),groups=[];
  for(let i=0;i<2;i++){
    const a={id:crypto.randomUUID(),source:crypto.randomUUID()+'.mp4',media:crypto.randomUUID()+'.mp4',
      name:'test',ref:{schema:'clickvideo.media-proxy/1',fps:30,videoStream:0,audioStream:1,
        assetDigest:'f'.repeat(64),proxyDigest:String(i).repeat(64),startFrame:0,frameCount:240}};
    appendAsset(t,a,0,150);
    groups.push({asset:a.id,proxy:a.ref.proxyDigest,items:[0,90].map(from=>({from,motion:32,audio:0}))});
  }
  t.sequence.selects={groups,order:['B0','A0'],share:false};
  return t;
}
test('rough cut preserves hand keys, framing, gain, followed layers and refuses destructive trims or independent audio',()=>{
  const t=example(),s=t.sequence,c=s.clips[0];
  c.protect={size:[96,54],regions:[{kind:'subject',from:0,count:150,keys:[{frame:20,x:0,y:0,w:500,h:500}]}]};
  c.crop.portrait=[38,50];
  s.sounds[0].gain=33;
  t.shots[0].objects.push(layer('text',{span:{at:10,count:12},follow:c.id}));
  const studio=openProject(t);
  studio.change(next=>assemble(next,s.selects));
  const {timeline:v}=studio.getState();
  assert.deepEqual(v.sequence.clips[1],c);
  assert.equal(v.sequence.sounds[1].gain,33);
  assert.equal(v.shots[0].objects[0].span.at,160);
  for(const mutate of [x=>x.clips[0].locked=true,x=>x.sounds[0].locked=true,
    x=>x.sounds[1].from++,x=>x.selects.order=['B0'],x=>x.selects.order=['A90']]){
    const copy=structuredClone(t);mutate(copy.sequence);
    const edit=openProject(copy);
    assert.throws(()=>edit.change(next=>assemble(next,next.sequence.selects)),/锁定|声音|标记|手工/);
    assert.deepEqual(edit.getState().timeline,copy);
  }
  s.sounds.shift();
  studio.undo();
  const muted=openProject(t);
  muted.change(next=>assemble(next,s.selects));
  assert.equal(muted.getState().timeline.sequence.sounds.length,1);
});
test('untrusted saved summaries are bounded, scoped and cannot bind to a different proxy',()=>{
  for(const mutate of [g=>g.proxy='f'.repeat(64),g=>g.items[0].from=91,g=>g.items[1].audio=null,
    g=>g.items[0].motion=101,g=>g.items[0].mark='skip',g=>g.items[1].from=0]){
    const t=example();mutate(t.sequence.selects.groups[0]);
    assert.throws(()=>openProject(t),/粗剪/);
  }
})
