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

test('Recover on both sides of a new mark in Edge, cancel, undo, review the residual span and resume separately',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'repair-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const source=crypto.randomUUID()+'.mp4',file=join(dir,source),scene=project();
  const bytes=Buffer.alloc(320*180*90,20);
  for(let f=0;f<90;f++){
    if(f>=30&&f<=40)continue;
    for(let y=0;y<36;y++)for(let x=0;x<48;x++)
      bytes[(f*180+y+54)*320+24+x+2*f]=40+(x*7+Math.floor(y/7)*38)%200;
  }
  ff(['-f','rawvideo','-pixel_format','gray','-video_size','320x180','-framerate','30','-i','-',
    '-c:v','libx264','-pix_fmt','yuv420p',file],bytes);
  const asset=await prepareWindow(dir,{source,assetDigest:await sha256File(file),name:'target',startFrame:0,frameCount:90,audioStream:'mute'});
  appendAsset(scene,asset,0,90);
  const mark=frame=>({frame,x:750+Math.round(2*frame/320*10000),y:3000,w:1500,h:2000});
  const c=scene.sequence.clips[0];
  c.protect={size:asset.size,regions:[{kind:'subject',from:0,count:90,keys:[mark(0),mark(89)]}]};
  scene.sequence.aspect='portrait';
  c.camera={portrait:{region:1,zoom:110,smooth:10}};
  const path=join(dir,scene.id+'.motion.json');
  fs.writeFileSync(path,JSON.stringify(openProject(scene).serialize()));
  const host=await startStudio(dir);t.after(()=>host.close());
  const browser=await launchBrowser();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:840,height:650}});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));p.setDefaultTimeout(8000);
  const click=id=>p.click('#'+id);
  const save=async()=>{
    await click('save');
    await p.waitForFunction(()=>document.querySelector('#state').textContent==='已保存');
    return JSON.parse(fs.readFileSync(path,'utf8')).timeline.sequence.clips[0].protect.regions[0];
  };
  await p.goto(host.url);
  for(const id of ['open','files button','cameraOpen','regionTrack'])await click(id);
  await p.waitForSelector('#cameraResume:visible');
  assert.match(await p.innerText('#regionIssue'),/26–88/);
  await p.locator('#regionTime').evaluate(e=>{e.value=55;e.dispatchEvent(new Event('input'));});
  await p.waitForSelector('#cameraPlay:enabled');
  await p.fill('#regionX','40');await p.press('#regionX','Tab');
  await p.fill('#regionX',String(mark(55).x/100));await p.press('#regionX','Tab');
  await p.waitForSelector('#regionRepair:enabled');
  assert.equal(await p.locator('#regionGaps button').count(),2);
  await p.evaluate(()=>{
    document.querySelector('#regionRepair').click();
    document.querySelector('#regionTrack').click();
  });
  assert.equal(await p.locator('#regionDots button').count(),8);
  await click('regionRepair');await click('regionRevert');
  assert.equal(await p.inputValue('#regionTime'),'55');
  assert.equal(await p.locator('#regionDots button').count(),8);
  await click('regionRepair');await p.waitForSelector('#regionRevert:visible');
  assert.match(await p.innerText('#regionHelp'),/向前 2，向后 7/);
  await click('regionIssue');
  assert.equal(await p.inputValue('#regionTime'),'26');
  assert.match(await p.innerText('#regionIssue'),/26–44/);
  assert.equal(await p.locator('#regionDots [data-auto=true]').count(),14);
  assert.ok(await p.evaluate(()=>['regionIssue','regionAccept','cameraResume','regionFrame','regionRepair','regionCanvas'].every(id=>{
    const n=document.getElementById(id),r=n.getBoundingClientRect();
    return n.scrollWidth<=n.clientWidth+1&&r.left>0&&r.top>0&&r.right<innerWidth&&r.bottom<innerHeight;
  })));
  await click('regionSave');
  const fixed=await save();
  assert.equal(fixed.stop,25);
  assert.deepEqual(fixed.gaps,[{from:26,count:19,reason:'lost'}]);
  assert.deepEqual(fixed.keys.filter(k=>!fixed.auto.includes(k.frame)),[mark(0),mark(55),mark(89)]);
  await p.reload();await click('open');await click('files button');await click('cameraOpen');
  await click('regionGaps button');await click('regionAccept');
  await p.waitForSelector('#cameraResume:visible');await click('regionSave');
  const reviewed=await save();
  assert.equal(reviewed.gaps,undefined);assert.equal(reviewed.stop,25);
  await click('cameraOpen');await click('cameraResume');await click('regionSave');
  const resumed=await save();assert.equal(resumed.stop,undefined);
  const twice=id=>p.evaluate(id=>{
    const button=document.getElementById(id);
    button.click();button.click();
  },id);
  await twice('undo');
  assert.deepEqual(await save(),fixed);
  await twice('redo');
  assert.deepEqual(await save(),resumed);
});
