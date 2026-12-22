import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {launchBrowser} from '../apps/motion-engine/src/render/browser.mjs';
import {startStudio} from '../apps/motion-engine/src/studio/server.mjs';
import {fixture} from './cut-fixture.mjs';

test('Studio compares the right instance, rejects a collision, imports a proposal and reopens history',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'cut-ui-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {assetPath,proposal,data}=await fixture(dir);
  const server=await startStudio(dir);
  const browser=await launchBrowser();
  const p=await browser.newPage({viewport:{width:960,height:680}});
  const click=id=>p.locator('#'+id).click();
  const wait=s=>p.locator(s).waitFor();
  const read=()=>JSON.parse(fs.readFileSync(assetPath));
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  const open=async()=>{await p.goto(server.url);await click('open');await p.locator('#files button').first().click();await wait('#revise');};
  try{
    await open();
    await click('revise');
    assert.match(await p.innerText('#cutUsage'),/第 2 处/);
    await click('oneSecond');
    await wait('#useRoom');
    await wait('#afterCut:visible');
    assert.match(await p.innerText('#cutEffects'),/21 帧（0.70 s）/);
    assert.ok(await p.isDisabled('#applyCut'));
    await click('useRoom');
    await wait('#applyCut:enabled');
    assert.equal(await p.inputValue('#newCount'),'39');
    assert.ok(await p.locator('#cutReview').evaluate(d=>d.scrollHeight<=d.clientHeight));
    await click('rejectCut');
    assert.deepEqual(read(),data);
    await click('propose');
    await p.fill('#request',JSON.stringify(proposal));
    await click('inspect');
    await wait('#applyCut:enabled');
    await wait('#beforeCut:visible');await wait('#afterCut:visible');
    const colors=await p.evaluate(()=>['beforeCut','afterCut'].map(id=>
      Array.from(document.getElementById(id).getContext('2d').getImageData(5,5,1,1).data)));
    assert.ok(colors[0][0]>200&&colors[1][2]>200,JSON.stringify(colors));
    assert.equal(await p.locator('#cutReview').evaluate(d=>d.scrollWidth-d.clientWidth),0);
    await click('applyCut');
    await p.locator('#cutReview').waitFor({state:'hidden'});
    assert.equal(read().timeline.sequence.clips[2].asset,proposal.cut.assetId);
    await open();
    await click('undo');
    await p.waitForFunction(()=>document.querySelector('#cut h3').textContent.includes('red'));
    await click('redo');
    await p.waitForFunction(()=>document.querySelector('#cut h3').textContent.includes('blue'));
    await p.locator('.sound').last().click();
    assert.equal(await p.innerText('#lockClip'),'解除锁定');
    assert.ok(await p.isHidden('#gain'));
    await click('lockClip');
    await wait('#gain');
    assert.deepEqual(errors,[]);
  }catch(e){
    console.error(errors,await p.innerText('#notice'),await p.innerText('#cutStatus'),await p.innerText('#status'));
    throw e;
  }finally{await browser.close();await server.close();}
});
