import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {launchBrowser} from '../apps/motion-engine/src/render/browser.mjs';
import {startStudio} from '../apps/motion-engine/src/studio/server.mjs';
import {phone,db,pcm,ff,streams} from './phone-fixture.mjs';

test('Import, choose a track, place, export, refocus, reopen and restore an independent lower layer',async t=>{
  const root=fs.mkdtempSync(path.join(process.env.STUDIO_RESULTS||os.tmpdir(),'mixed-'));
  if(!process.env.STUDIO_RESULTS)t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=phone(root), server=await startStudio(root);
  const browser=await launchBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(7000);
  const click=id=>page.locator('#'+id).click();
  const fill=async(id,v)=>{const el=page.locator('#'+id);await el.fill(String(v));await el.blur();};
  const preview=async()=>{
    await click('preview');
    await page.waitForFunction(()=>!document.querySelector('#place').disabled||!document.querySelector('#preview').disabled);
    assert.equal(await page.isEnabled('#place'),true,await page.innerText('#message'));
    await click('place');
  };
  const render=async()=>{
    await click('export');
    await page.waitForFunction(()=>!document.querySelector('#export').disabled,null,{timeout:90000});
    assert.ok(await page.isVisible('#result'),await page.innerText('#notice'));
    return path.join(root,await page.getAttribute('#result','href'));
  };
  const read=()=>JSON.parse(fs.readFileSync(path.join(root,fs.readdirSync(root).find(f=>f.endsWith('motion.json'))))).timeline;
  try{
    await page.goto(server.url);
    await fill('name','光轨 · 双声轨实验');
    await click('text');await fill('copy','Orbit');await fill('x',225);await fill('y',125);
    await click('circle');await fill('size',40);await fill('x',240);await click('key');
    await fill('frame',150);await fill('x',1040);await fill('frame',60);
    await page.setInputFiles('#picker',source);
    await page.locator('#media').waitFor();
    assert.ok(await page.isDisabled('#preview'));
    await page.selectOption('#audio','2');
    await fill('start',.2);await fill('end',1.7);
    if(process.env.STUDIO_RESULTS)await page.screenshot({path:path.join(root,'import.png')});
    await preview();
    await fill('frame',84);
    // A white strip appears in the source only at 1000 ms.
    await page.waitForFunction(()=>document.querySelector('canvas').getContext('2d').getImageData(660,401,1,1).data[0]>210);
    if(process.env.STUDIO_RESULTS)await page.screenshot({path:path.join(root,'canvas.png')});
    const file=await render(),first=read();
    assert.deepEqual([first.clip.atFrame,first.clip.nbFrames,first.clip.audioStream],[60,45,2]);
    assert.equal(streams(file)[0].nb_frames,'180');
    const raw=ff(['-i',file,'-vf',"select='eq(n,59)+eq(n,60)+eq(n,83)+eq(n,84)+eq(n,104)+eq(n,105)'",
      '-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-']);
    const value=(f,x,y,c=0)=>raw[((f*720+y)*1280+x)*3+c];
    for(const f of [0,1,2,3,4,5])assert.equal(value(f,451,15,1)>210,f!==0&&f!==5);
    assert.ok(value(2,660,401)<190 && value(3,660,401)>210);
    const sound=pcm(file);
    assert.ok(db(sound,2000)>30);
    let onset=2720;
    while(onset<2870 && !Array.from({length:48},(_,n)=>Math.abs(sound.readInt16LE((48*onset+n)*2))).some(v=>v>800))onset++;
    assert.ok(Math.abs(onset-2800)<=33,'onset '+onset);
    await page.getByText('调整剪口与声音').click();
    await page.selectOption('#focus','left');
    await preview();
    await click('save');
    await page.waitForFunction(()=>document.querySelector('#state').textContent==='已保存');
    const second=read();
    assert.notEqual(second.clip.media,first.clip.media);
    assert.deepEqual(first.shots,second.shots);
    await page.reload();await click('open');await page.locator('#files button').first().click();
    await page.locator('.video').waitFor();
    await click('undo');await click('save');
    await page.waitForFunction(()=>document.querySelector('#state').textContent==='已保存');
    assert.deepEqual(read().clip,first.clip);
    await click('redo');await page.getByText('Orbit',{exact:true}).first().click();await fill('copy','Orbit II');
    const updated=await render();
    assert.equal(read().shots[0].objects[0].text,'Orbit II');
    assert.equal(streams(updated)[0].nb_frames,'180');
    if(process.env.STUDIO_RESULTS){
      fs.writeFileSync(path.join(root,'report.json'),JSON.stringify({file:path.basename(file),updated:path.basename(updated),
        markerFrame:84,audioMs:onset,db:db(sound,2000),project:first.id},null,2));
    }
    assert.deepEqual(errors,[]);
  }catch(e){console.error(errors,await page.locator('#notice').textContent(),await page.locator('#message').textContent());throw e;}
  finally{await browser.close();await server.close();}
});
