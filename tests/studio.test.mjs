import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {launchBrowser} from '../apps/motion-engine/src/render/browser.mjs';
import {openProject,project,layer,at} from '../apps/motion-engine/src/studio/scene.js';
import {startStudio} from '../apps/motion-engine/src/studio/server.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';

function folder(t){
  const dest=process.env.STUDIO_RESULTS||os.tmpdir();
  fs.mkdirSync(dest,{recursive:true});
  const root=fs.mkdtempSync(path.join(dest,'study-'));
  if(!process.env.STUDIO_RESULTS)t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}
test('Reopen, merge an old proposal, preserve locks, render actual glyphs and sample decoded centers',async t=>{
  const root=folder(t);
  const p=project(), title=layer('text',{text:'OLD',size:82});
  const ball=layer('circle',{color:'#ff3434',size:52,keys:[{frame:0,x:240,y:360},{frame:150,x:1040,y:360}]});
  p.shots[0].objects.push(ball,title);
  const s=openProject(p);
  s.editObject('main',title.id,{x:375,y:152});
  const file=path.join(root,p.id+'.motion.json');
  fs.writeFileSync(file,JSON.stringify(s.serialize()));
  const live=openProject(JSON.parse(fs.readFileSync(file)));
  const proposal=live.proposePatch({shotId:'main',objectId:title.id,baseRevision:1,patch:{x:800,text:'Motion'}});
  assert.deepEqual(live.applyProposal(proposal.proposalId,{mode:'force-all'}).appliedFields,['text']);
  live.editObject('main',title.id,{color:'#c8feff'});
  fs.writeFileSync(file,JSON.stringify(live.serialize()));
  const reopened=openProject(JSON.parse(fs.readFileSync(file))), scene=reopened.getState().timeline;
  assert.deepEqual(scene.shots[0].objects,[ball,{...title,x:375,y:152,text:'Motion',color:'#c8feff'}]);
  for(const f of [0,90,150,179,90,0,90])assert.equal(at(ball,f).x,Math.min(1040,240+800*f/150));
  reopened.editObject('main',title.id,{locked:true});
  const locked=reopened.proposePatch({shotId:'main',objectId:title.id,baseRevision:4,patch:{locked:false,text:'lost'}});
  assert.deepEqual(reopened.applyProposal(locked.proposalId,{mode:'force-all'}).appliedFields,[]);
  const out=await exportMovie(scene,path.join(root,'motion.mp4'));
  const raw=execFileSync('ffmpeg',['-v','error','-i',out,'-vf',"select='eq(n,0)+eq(n,90)+eq(n,150)+eq(n,179)'",
    '-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','-'],{maxBuffer:16e6});
  const size=1280*720*3;
  assert.equal(raw.length,4*size);
  for(const [i,expected] of [240,720,1040,1040].entries()){
    let count=0,x=0,y=0;
    for(let k=0;k<size;k+=3){
      const a=k+i*size;
      if(raw[a]>200&&raw[a+1]<120){count++;x+=k/3%1280+.5;y+=Math.floor(k/3840)+.5;}
    }
    assert.ok(count>8000 && Math.abs(x/count-expected)<=1 && Math.abs(y/count-360)<=1);
  }
  // Compare the decoded title mask with an independently typeset reference at the manual position.
  const browser=await launchBrowser();
  try{
    const page=await browser.newPage();
    const mask=await page.evaluate(()=>{
      const c=document.createElement('canvas'); c.width=1280;c.height=265;
      const g=c.getContext('2d');g.textAlign='center';g.textBaseline='middle';
      g.font='bold 82px "Segoe UI","Microsoft YaHei",sans-serif';
      g.fillStyle='#252731';g.fillRect(0,0,1280,265);
      g.fillStyle='#c8feff';g.fillText('Motion',375,152);
      const pixels=g.getImageData(0,0,1280,265).data, indices=[];
      for(let i=0;i<pixels.length;i+=4) if(pixels[i+1]>150)indices.push(i/4);
      return indices;
    });
    const expected=new Set(mask);
    let wrong=0;
    for(let i=0;i<1280*265;i++) if(expected.has(i)!==(raw[i*3+1]>150))wrong++;
    assert.ok(expected.size>2000&&wrong<expected.size*.05,'title mismatch '+wrong);
  }finally{await browser.close();}
});

test('Local Studio works from a blank canvas with no remote requests and persists drag, keys and undo',async t=>{
  const root=folder(t), server=await startStudio(root);
  const browser=await launchBrowser();
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(!r.url().startsWith(server.url))errors.push(r.url());});
    await page.goto(server.url);
    const click=id=>page.locator('#'+id).click({timeout:4000});
    const fill=async(id,v)=>{const el=page.locator('#'+id);await el.fill(String(v));await el.blur();};
    await click('text');await fill('copy','Studio');
    const box=await page.locator('article canvas').boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.25,box.y+box.height*.2);
    await page.mouse.up();
    assert.ok(Math.abs(Number(await page.inputValue('#x'))-320)<=1);
    await click('circle');await fill('layerName','光点');await fill('x',1040);await click('key');
    await fill('frame',150);await fill('x',240);await fill('frame',90);
    assert.equal(await page.inputValue('#x'),'560');
    await click('undo');assert.equal(await page.inputValue('#x'),'1040');await click('redo');
    await click('save');
    await page.waitForFunction(()=>document.querySelector('#state').textContent==='已保存');
    await page.reload();await click('open');await page.locator('#files button').first().click();
    await page.locator('#layers button').last().click();
    assert.equal(await page.locator('#layers button').first().textContent(),'光点');
    assert.equal(await page.inputValue('#copy'),'Studio');
    await fill('copy','Studio II');
    if(process.env.STUDIO_RESULTS){
      await click('export');
      await page.locator('#result').waitFor({timeout:60000});
      await click('example');
      await page.locator('#layers button').nth(3).click();
      await page.screenshot({path:path.join(root,'studio.png')});
    }
    assert.deepEqual(errors,[]);
    assert.equal((await fetch(server.url+'save',{method:'POST'})).status,403);
  }finally{await browser.close();await server.close();}
});
