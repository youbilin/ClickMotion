import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {handleToolCall} from '../apps/motion-engine/mcp/server.mjs';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {cityProject,cityComponent,rows} from '../apps/motion-engine/src/studio/city.js';
import {compileSeries,visible,setParameters} from '../apps/motion-engine/src/studio/components.js';
import {recolor,reviewChanges,readObjects} from '../apps/motion-engine/src/studio/proposals.js';

test('Ten independent intros keep a dragged title through recompile, proposal, undo and reopen',()=>{
  const p=cityProject(),s=openProject(p), title=visible(p,'hangzhou').at(-1);
  const request=recolor(p,'#feb887');
  s.editObject('main',title.id,{x:455,y:181});
  assert.throws(()=>s.editObject('main',title.id,{text:'override'}));
  s.change(scene=>Object.assign(scene,compileSeries(scene,cityComponent,rows)));
  request.changes.push({objectId:title.id,patch:{x:0,size:120}});
  const result=reviewChanges(s,request);
  assert.equal(result.diff.length,11);
  assert.deepEqual(result.conflicts,[{id:title.id,field:'x',from:455,to:0,reason:'MODIFIED'}]);
  assert.equal(s.getState().timeline.series.instances[0].params.theme,rows[0].params.theme);
  reviewChanges(s,request,true);
  const next=openProject(JSON.parse(JSON.stringify(s.serialize())));
  assert.equal(reviewChanges(next,request,true).revision,4);
  for(const {id} of rows){
    const objects=visible(next.getState().timeline,id);
    const caption=objects.at(-1);
    assert.equal(caption.id,visible(p,id).at(-1).id);
    assert.equal(caption.x,id==='hangzhou'?455:244);
    assert.equal(objects[0].color,'#feb887');
  }
  assert.equal(next.undo().timeline.series.instances[0].params.theme,rows[0].params.theme);
  assert.equal(reviewChanges(next,request,true).diff.length,0);
  assert.equal(next.redo().timeline.series.instances[0].params.theme,'#feb887');
  const old=next.serialize();
  assert.throws(()=>compileSeries(old.timeline,{...cityComponent,version:2,parameters:{}},rows),/shanghai.*chengdu/);
  assert.throws(()=>reviewChanges(next,{...request,version:2}),/VERSION/);
  assert.throws(()=>reviewChanges(next,{...request,projectId:'other'}),/MISMATCH/);
  assert.deepEqual(next.serialize(),old);
});

test('Custom code compiles portable objects. Locks, animated properties and invalid proposals are respected',()=>{
  const def={type:'tag',version:1,parameters:{name:'text'},draw:()=>[
    {slot:'tag',kind:'text',bind:{text:'name'},editable:['x','color']}]};
  const p=compileSeries(project(),def,[{id:'a',params:{name:'one'}}]);
  const o=visible(p)[0];
  assert.throws(()=>compileSeries(project(),{...def,draw:()=>[{...o,slot:'constructor'}]},[{id:'a',params:{name:'one'}}]));
  assert.throws(()=>setParameters(p,'a',{name:'not applied',unexpected:1}));
  assert.equal(p.series.instances[0].params.name,'one');
  const s=openProject(p);
  s.change(t=>setParameters(t,'a',{name:'two'}));
  s.editObject('main',o.id,{locked:true});
  const r={...readObjects(s.getState().timeline),changes:[{instanceId:'a',patch:{name:'three'}}]};
  assert.equal(reviewChanges(s,r,true).conflicts[0].reason,'LOCKED');
  assert.throws(()=>reviewChanges(s,{...r,changes:[{objectId:o.id,patch:{locked:false}}]}));
  const plain=project(),text=layer('text',{keys:[{frame:2,x:30,y:0}]});
  plain.shots[0].objects.push(text);
  const c=openProject(plain);
  const req=patch=>({baseRevision:1,projectId:plain.id,changes:[{objectId:text.id,patch}]});
  for(const patch of [{text:'valid',size:-1},{label:'hidden'},{color:5},{x:Infinity}])
    assert.throws(()=>reviewChanges(c,req(patch),true));
  assert.equal(c.getState().revision,1);
  const result=reviewChanges(c,req({text:'yes',x:300}),true);
  assert.equal(result.conflicts[0].reason,'ANIMATED');
  assert.equal(visible(c.getState().timeline)[0].text,'yes');
});

test('CLI and the optional MCP host can only preview the selected saved project',async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'studio-ai-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const p=cityProject(),data=JSON.stringify(openProject(p).serialize());
  const assetPath=path.join(folder,p.id+'.motion.json');
  fs.writeFileSync(assetPath,data);
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,['apps/motion-engine/src/cli.mjs','studio-edit','--file',assetPath,...args]));
  const request=recolor(p,'#aabbee');
  const input=path.join(folder,'request.json');
  fs.writeFileSync(input,JSON.stringify(request));
  const call=async extra=>(await handleToolCall('edit_media',{action:'studio-read',assetPath,...extra})).structuredContent;
  const old=process.env.CLICKMOTION_STUDIO_PROJECT;
  t.after(()=>{if(old===undefined)delete process.env.CLICKMOTION_STUDIO_PROJECT;else process.env.CLICKMOTION_STUDIO_PROJECT=old;});
  delete process.env.CLICKMOTION_STUDIO_PROJECT;
  assert.equal((await call()).ok,false);
  process.env.CLICKMOTION_STUDIO_PROJECT=assetPath;
  assert.equal((await call({assetPath:input})).ok,false);
  assert.deepEqual(cli(),await call());
  assert.equal(cli().instances.length,10);
  const detail=cli('--instance','shanghai','--offset','6');
  assert.equal(detail.objects.at(-1).id,visible(p)[7].id);
  assert.ok(!JSON.stringify(detail).includes('paths'));
  const preview=await call({action:'studio-propose',proposal:request});
  assert.deepEqual(cli('--input',input),preview);
  assert.equal(preview.applied,false);
  assert.equal(preview.diff.length,10);
  assert.equal(fs.readFileSync(assetPath,'utf8'),data);
});
