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
import {fixture} from './cut-fixture.mjs';
import {ff} from './phone-fixture.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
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
function variant(data,change,extra=Buffer.alloc(0)){
  const end=20+data.readUInt32LE(12);
  const gltf=JSON.parse(data.toString('utf8',20,end));
  change(gltf);
  const json=Buffer.from(JSON.stringify(gltf));
  const padded=Buffer.alloc(Math.ceil(json.length/4)*4,32);
  json.copy(padded);
  const result=Buffer.concat([data.subarray(0,20),padded,data.subarray(end),extra,Buffer.alloc((4-extra.length%4)%4)]);
  result.writeUInt32LE(result.length-padded.length-28,20+padded.length);
  result.writeUInt32LE(result.length,8);
  result.writeUInt32LE(padded.length,12);
  return result;
}
test('GLB import is local, bounded and tied to the source bytes and exact material inventory',{skip:!enabled},async t=>{
  const data=await camera(),dir=temp(t);
  for(const change of [
    g=>g.images=[{uri:'https://example.invalid/a.png'}],g=>g.buffers[0].uri='file:///missing',
    g=>g.animations[0].channels[0].target.node=99999,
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
  assert.equal(read.objects[0].fields.yaw,undefined);
  assert.equal(reviewChanges(studio,ask({yaw:o.yaw})).conflicts[0].reason,'ANIMATED');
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
  const data=await camera();
  const {t:scene,o}=example(await importGlb(dir,[data]));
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
  const image=Buffer.from(await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=4;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#94006e';ctx.fillRect(0,0,4,4);
    return canvas.toDataURL().split(',')[1];
  }),'base64');
  const textured=img=>variant(data,g=>{
    const start=data.length-28-data.readUInt32LE(12);
    g.buffers[0].byteLength=start+img.length;
    g.images=[{bufferView:g.bufferViews.length,mimeType:'image/png'}];
    g.bufferViews.push({buffer:0,byteOffset:start,byteLength:img.length});
    g.textures=[{source:0}];
    g.materials[0].pbrMetallicRoughness.baseColorTexture={index:0};
  },img);
  const huge=Buffer.from(image);
  huge.writeUInt32BE(99999,16);
  assert.throws(()=>inspectGlb(textured(huge)),/4096/);
  const next=example(await importGlb(dir,[textured(image)])).t;
  const textures=await startStageHost({assetMounts:verifyModels(dir,next)});
  t.after(()=>textures.close());
  await page.goto(textures.baseUrl+'/apps/motion-engine/src/studio/frame.html');
  await page.evaluate(t=>window.prepareModels(t),next);
  assert.ok(first!==await frame(next,0));
  assert.ok(urls.every(v=>v.startsWith(host.baseUrl)||v.startsWith(textures.baseUrl)||v.startsWith('blob:')));
});

test('A timed camera move invalidates each active overlay, leaving audio and surrounding cache intact',{skip:!enabled},async t=>{
  const dir=temp(t);
  const {data}=await fixture(dir);
  const {t:scene,o}=example(await importGlb(dir,[await camera()]));
  appendAsset(scene,data.timeline.sequence.assets[0],0,12);
  o.span={at:2,count:8};
  o.orbit=[{frame:2,yaw:0,pitch:12,zoom:100},{frame:9,yaw:50,pitch:9,zoom:160}];
  const films=['first','second'].map(s=>join(dir,s+'.mp4'));
  const stats={};
  await exportMovie(scene,films[0],undefined,stats);
  assert.deepEqual(stats,{painted:9,linked:3,reused:0});
  o.color='#45ccff';
  await exportMovie(scene,films[1],undefined,stats);
  assert.deepEqual(stats,{painted:8,linked:3,reused:1});
  const [a,b]=films.map(f=>ff(['-i',f,'-vf','scale=96:54','-pix_fmt','rgb24','-f','rawvideo','-']));
  const size=96*54*3;
  assert.equal(a.length,size*12);
  const diff=(a,i,b,j)=>{
    let sum=0;
    for(let p=0;p<size;p++)sum+=Math.abs(a[i*size+p]-b[j*size+p]);
    return sum/size;
  };
  assert.ok(diff(a,2,a,9)>4);
  for(let i=0;i<12;i++){
    const error=diff(a,i,b,i);
    assert.ok(i<2||i>=10?error<1:error>2,'frame '+i+' delta '+error);
  }
  const [x,y]=films.map(f=>ff(['-i',f,'-map','0:a:0','-f','s16le','-']));
  assert.ok(x.length&&x.equals(y));
});
