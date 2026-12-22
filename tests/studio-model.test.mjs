import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {startStageHost} from '../apps/motion-engine/src/render/stage-host.mjs';
import {launchBrowser} from '../apps/motion-engine/src/render/browser.mjs';
import {inspectGlb,importGlb,verifyModels} from '../apps/motion-engine/src/studio/model-file.mjs';
import {modelProps,viewAt,setView,selectMaterial} from '../apps/motion-engine/src/studio/model.js';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {readObjects,reviewChanges} from '../apps/motion-engine/src/studio/proposals.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';

const enabled=fs.existsSync(new URL('../apps/motion-engine/node_modules/three/build/three.module.js',import.meta.url));
const camera=async()=>(await import('../apps/motion-engine/scripts/camera.mjs')).cameraGlb();
function temp(t){
  const dir=fs.mkdtempSync(join(os.tmpdir(),'model-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function example(model){
  const t=project(),o=layer('model',modelProps(model,'镜头'));
  t.shots[0].objects.push(o);
  return {t,o};
}
function variant(data,change){
  const end=20+data.readUInt32LE(12);
  const gltf=JSON.parse(data.toString('utf8',20,end));
  change(gltf);
  const json=Buffer.from(JSON.stringify(gltf));
  const padded=Buffer.alloc(Math.ceil(json.length/4)*4,32);
  json.copy(padded);
  const result=Buffer.concat([data.subarray(0,20),padded,data.subarray(end)]);
  result.writeUInt32LE(result.length,8);
  result.writeUInt32LE(padded.length,12);
  return result;
}
test('GLB import is local, bounded and tied to the source bytes and exact material inventory',{skip:!enabled},async t=>{
  const data=await camera(),dir=temp(t);
  for(const change of [
    g=>g.images=[{uri:'https://example.invalid/a.png'}],g=>g.buffers[0].uri='file:///missing',
    g=>g.nodes[0].children=[0],g=>g.meshes[0].primitives[0].material=999,
    g=>g.extensionsRequired=['KHR_draco_mesh_compression'],g=>g.accessors[0].count=100000000
  ])await assert.rejects(importGlb(dir,[variant(data,change)]),/模型/);
  assert.deepEqual(fs.readdirSync(dir),[]);
  const m=await importGlb(dir,[data]);
  const {t:scene,o}=example(m);
  assert.equal(m.materials.length,8);
  assert.equal(m.animations.length,1);
  assert.deepEqual(await importGlb(dir,[data]),m);
  const [file]=Object.values(verifyModels(dir,scene));
  o.model.materials[0].name='changed';
  assert.throws(()=>verifyModels(dir,scene),/清单/);
  fs.appendFileSync(file,'x');
  assert.throws(()=>verifyModels(dir,scene),/更换/);
  fs.unlinkSync(file);
  assert.throws(()=>verifyModels(dir,scene),/找不到/);
});

test('Orbit, material isolation and AI edits survive history without disclosing asset data',()=>{
  const finish={metalness:22,roughness:31,color:'#123456'};
  const {t,o}=example({digest:'e'.repeat(64),materials:[{...finish,name:'A',slot:0},{...finish,name:'B',slot:1}],animations:[]});
  Object.assign(o,setView(o,0));
  Object.assign(o,setView(o,100,{yaw:80,zoom:200}));
  assert.deepEqual(viewAt(o,50),{yaw:52,pitch:12,zoom:150});
  const studio=openProject(t),ask=patch=>({projectId:t.id,baseRevision:1,changes:[{objectId:o.id,patch}]});
  const read=readObjects(t,{objectId:o.id});
  assert.equal(read.objects[0].material,'A');
  assert.ok(!JSON.stringify(read).includes(o.model.digest));
  assert.equal(reviewChanges(studio,ask({zoom:110})).conflicts[0].reason,'ANIMATED');
  assert.throws(()=>reviewChanges(studio,ask({model:'forbidden'})),/EXPOSED/);
  assert.throws(()=>reviewChanges(studio,ask({power:301})),/模型/);
  assert.ok(reviewChanges(studio,ask({color:'#ffffff',light:90}),true).diff.length===2);
  const get=s=>s.getState().timeline.shots[0].objects[0];
  studio.editObject('main',o.id,selectMaterial(get(studio),1));
  assert.equal(get(studio).color,finish.color);
  const later=openProject(studio.serialize());
  assert.equal(reviewChanges(later,{...ask({roughness:44}),baseRevision:2}).conflicts[0].reason,'MODIFIED');
  later.undo();
  assert.equal(get(later).color,'#ffffff');
  later.redo();
  assert.equal(selectMaterial(get(later),0).color,'#ffffff');
  later.editObject('main',o.id,{locked:true});
  assert.equal(reviewChanges(later,ask({light:30})).conflicts[0].reason,'LOCKED');
  const id=()=>crypto.randomUUID();
  const asset={id:id(),name:'A',source:id()+'.mp4',media:id()+'.mp4',ref:{schema:'clickvideo.media-proxy/1',
    assetDigest:'d'.repeat(64),proxyDigest:'f'.repeat(64),videoStream:0,audioStream:'mute',fps:30,startFrame:0,frameCount:180}};
  appendAsset(t,asset,0,10);appendAsset(t,asset,0,150);
  o.follow=t.sequence.focus;o.span={at:10,count:150};o.orbit[0].frame=10;
  const cut=openProject(t);
  cut.change(next=>next.sequence.clips[0].count+=5);
  assert.deepEqual(get(cut).orbit.map(k=>k.frame),[15,105]);
});

test('Frame host keeps 2D lightweight and GLB animation, reverse seek and recoloring deterministic',{skip:!enabled},async t=>{
  const dir=temp(t);
  const {t:scene,o}=example(await importGlb(dir,[await camera()]));
  const host=await startStageHost({assetMounts:verifyModels(dir,scene)});
  t.after(()=>host.close());
  const browser=await launchBrowser({headlessShell:true}).catch(()=>launchBrowser());
  t.after(()=>browser.close());
  const page=await browser.newPage(),urls=[];
  page.on('request',r=>urls.push(r.url()));
  await page.goto(host.baseUrl+'/apps/motion-engine/src/studio/frame.html');
  const frame=(t,i)=>page.evaluate(([t,i])=>window.renderFrame(t,i),[t,i]);
  await frame(project(),0);
  assert.ok(!urls.some(v=>/three\/|model-stage/.test(v)));
  await page.evaluate(t=>window.prepareModels(t),scene);
  o.animation=0;
  const first=await frame(scene,0);
  assert.ok(first!==await frame(scene,48));
  assert.ok(first===await frame(scene,0));
  o.color='#00ccff';
  assert.ok(first!==await frame(scene,0));
  assert.ok(urls.every(v=>v.startsWith(host.baseUrl)));
});
