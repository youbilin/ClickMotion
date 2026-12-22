import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {startStudio} from '../apps/motion-engine/src/studio/server.mjs';
import {launchBrowser} from '../apps/motion-engine/src/render/browser.mjs';
import {project,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {ff} from './phone-fixture.mjs';

test('Play both framings, stop on a decoded hard cut, resume, remap and remove targets and undo in Edge',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'follow-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const source=crypto.randomUUID()+'.mp4',file=join(dir,source),scene=project();
  const bytes=Buffer.alloc(320*180*60,20);
  bytes.fill(230,15*320*180);
  for(let f=0;f<60;f++)for(let y=0;y<36;y++)for(let x=0;x<48;x++)
    bytes[(f*180+y+54)*320+24+x+2*f]=40+(x*7+Math.floor(y/7)*38)%200;
  ff(['-f','rawvideo','-pixel_format','gray','-video_size','320x180','-framerate','30','-i','-',
    '-c:v','libx264','-pix_fmt','yuv420p',file],bytes);
  const asset=await prepareWindow(dir,{source,assetDigest:await sha256File(file),name:'target',startFrame:0,frameCount:60,audioStream:'mute'});
  appendAsset(scene,asset,0,54);
  const mark=frame=>({frame,x:750+Math.round(2*frame/320*10000),y:3000,w:1500,h:2000});
  const c=scene.sequence.clips[0];
  c.protect={size:asset.size,regions:[
    {kind:'subject',from:0,count:54,keys:[mark(0),mark(53)]},
    {kind:'action',from:0,count:54,keys:[{...mark(0),x:5000}]}]};
  scene.sequence.aspect='portrait';
  const path=join(dir,scene.id+'.motion.json');
  fs.writeFileSync(path,JSON.stringify(openProject(scene).serialize()));
  const host=await startStudio(dir);t.after(()=>host.close());
  const browser=await launchBrowser();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:840,height:650}});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));p.setDefaultTimeout(6500);
  const click=id=>p.click('#'+id);
  const save=async()=>{
    await click('save');
    await p.waitForFunction(()=>document.querySelector('#state').textContent==='已保存');
    return JSON.parse(fs.readFileSync(path,'utf8')).timeline.sequence.clips[0];
  };
  await p.goto(host.url);
  for(const id of ['open','files button','cameraOpen'])await click(id);
  await p.waitForSelector('#cameraPlay:enabled');
  await p.selectOption('#cameraTarget','1');
  await p.locator('#cameraZoom').press('End');
  await p.locator('#cameraSmooth').press('Home');
  const count=()=>p.evaluate(()=>{
    const ctx=document.querySelector('#cameraFrame').getContext('2d');
    return ctx.getImageData(0,500,720,1).data.filter((x,i)=>!(i%4)&&x>90).length;
  });
  assert.ok(await count()>60);
  await click('cameraCompare');assert.equal(await count(),0);await click('cameraCompare');
  await click('regionTrack');
  await p.waitForSelector('#cameraResume:visible');
  assert.match(await p.innerText('#regionHelp'),/切换/);
  assert.match(await p.innerText('#cameraStats'),/11 帧/);
  assert.ok(await p.evaluate(()=>['cameraPanel','cameraResume','cameraFrame','regionCanvas','regionSave'].every(id=>{
    const r=document.getElementById(id).getBoundingClientRect();
    return r.left>0&&r.top>0&&r.right<innerWidth&&r.bottom<innerHeight;
  })));
  await click('regionModes [data-mode=landscape]');
  await p.selectOption('#cameraTarget','2');
  await click('cameraPlay');
  await p.waitForFunction(()=>+document.getElementById('regionTime').value>18);
  await p.waitForSelector('#cameraPlay[aria-label="播放镜头"]');
  assert.equal(await p.inputValue('#regionTime'),'53');
  await click('regionSave');
  const before=await save();
  assert.equal(before.protect.regions[0].stop,10);
  assert.deepEqual(before.camera.portrait,{region:1,zoom:150,smooth:4});
  assert.equal(before.camera.landscape.region,2);
  await click('cameraOpen');await click('cameraResume');await click('regionSave');
  assert.equal((await save()).protect.regions[0].stop,undefined);
  await click('cameraOpen');await click('regionDelete');await click('regionSave');
  assert.deepEqual((await save()).camera,{landscape:{...before.camera.landscape,region:1}});
  await click('undo');await p.waitForSelector('#redo:enabled');
  assert.deepEqual((await save()).camera,before.camera);
  await click('cameraOpen');await p.selectOption('#cameraTarget','0');await click('regionCancel');
  assert.deepEqual((await save()).camera,before.camera);
});
