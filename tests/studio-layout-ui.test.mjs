import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {startStudio} from '../apps/motion-engine/src/studio/server.mjs';
import {launchBrowser} from '../apps/motion-engine/src/render/browser.mjs';

async function setup(t){
  const dir=fs.mkdtempSync(join(os.tmpdir(),'studio-layout-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const host=await startStudio(dir);t.after(()=>host.close());
  const browser=await launchBrowser({headlessShell:true}).catch(()=>launchBrowser());
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:840,height:650}});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  p.setDefaultTimeout(6000);
  await p.goto(host.url);
  const click=s=>p.locator('#'+s).click();
  const fill=async(s,v)=>{const e=p.locator('#'+s);await e.fill(String(v));await e.blur();};
  const save=async()=>{
    await click('save');await p.waitForFunction(()=>document.querySelector('#state').textContent==='已保存');
    return JSON.parse(fs.readFileSync(join(dir,fs.readdirSync(dir).find(f=>f.endsWith('.motion.json'))))).timeline;
  };
  const scan=async action=>{
    await click(action);
    await p.waitForFunction(()=>document.querySelector('#layoutProgress').textContent.includes('× 2'));
  };
  return {p,click,fill,save,scan};
}

test('Both proofs are live, reverting the preview does not write, apply is one edit and drag is scoped',async t=>{
  const {p,click,fill,save,scan}=await setup(t);
  const title='每次从这里出发，都会在路上遇见不一样的夏天。';
  await click('text');await fill('copy',title);
  await click('text');await fill('copy','短标题');
  await fill('frame',56);
  const original=await save();
  assert.ok(original.shots[0].objects[0].layout.portrait);
  assert.ok(await p.isVisible('#layoutCount'));
  await scan('layoutOpen');
  assert.equal(await p.locator('#layoutList button').count(),2);
  await p.locator('#layoutList button').first().click();
  assert.match(await p.innerText('#layoutFrame'),/第 0 帧/);
  await scan('layoutAfter');
  assert.equal(await p.locator('#layoutList button').count(),0);
  assert.ok(await p.evaluate(()=>['layoutLab','layoutList','wideProof','tallProof'].every(id=>{
    const r=document.getElementById(id).getBoundingClientRect();
    return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
  })));
  await click('layoutCancel');
  await p.waitForFunction(()=>document.querySelector('#frame').value==='56');
  assert.deepEqual(await save(),original);
  await scan('layoutOpen');await scan('layoutAfter');await click('layoutApply');
  const updated=await save();
  assert.equal(updated.revision,original.revision+1);
  await click('undo');
  assert.ok(await p.isVisible('#layoutCount'));
  await click('redo');
  assert.ok(await p.isHidden('#layoutCount'));
  await click('portrait');
  const proof=await p.locator('article canvas').boundingBox();
  assert.ok(Math.abs(proof.width/proof.height-9/16)<.01);
  const [x,y]=await Promise.all(['x','y'].map(id=>p.inputValue('#'+id).then(Number)));
  await p.mouse.move(proof.x+x*proof.width/1280,proof.y+y*proof.height/720);
  await p.mouse.down();await p.mouse.move(proof.x+proof.width*.4,proof.y+proof.height*.18);await p.mouse.up();
  const moved=await save();
  assert.equal(moved.aspect,'portrait');
  const o=moved.shots[0].objects[1];
  assert.ok(o.layout.portrait.manual);
  assert.deepEqual(o.layout.landscape,updated.shots[0].objects[1].layout.landscape);
  assert.equal(o.x,640);assert.equal(o.y,360);
  await p.reload();await click('open');await click('files button');
  await p.waitForSelector('#portrait[aria-pressed=true]');
  await click('layers button:first-child');await click('formatReset');
  await click('landscape');
  assert.equal(await p.inputValue('#formatRole'),'title');
});

test('Subtitle controls, issue navigation, hard line breaks and locked layouts',async t=>{
  const {p,click,fill,save,scan}=await setup(t);
  await click('text');await fill('copy','飞行 🚀\n第二天');
  await p.selectOption('#formatRole','subtitle');
  await fill('formatWidth',75);await fill('formatLines',2);
  await fill('y',696);
  await click('lock');
  assert.ok(await p.isDisabled('#formatPin'));
  const before=await save();
  await scan('layoutOpen');
  await p.locator('#layoutList button').first().click();
  await click('layoutLocate');
  assert.equal(await p.inputValue('#copy'),'飞行 🚀\n第二天');
  assert.equal(await p.inputValue('#frame'),'0');
  await scan('layoutOpen');await scan('layoutAfter');
  assert.ok(await p.isDisabled('#layoutApply'));
  await click('layoutCancel');
  assert.deepEqual(await save(),before);
});

test('Longer subtitle reflows at the safe bottom and shared position keys remain editable',async t=>{
  const {p,click,fill,save}=await setup(t);
  await click('portrait');await click('text');
  await fill('copy','暮色');await fill('size',40);
  await p.selectOption('#formatRole','subtitle');
  const start=Number(await p.inputValue('#y'));
  await fill('copy','天色暗下来时，灯火一盏一盏越过山谷。');
  assert.ok(Number(await p.inputValue('#y'))<start);
  assert.ok(await p.isHidden('#layoutCount'));
  const before=(await save()).shots[0].objects[0];
  assert.ok(await p.isDisabled('#key'));
  await click('editPath');await click('key');await fill('frame',90);await fill('x',655);
  const after=(await save()).shots[0].objects[0];
  assert.deepEqual(after.layout,before.layout);
  assert.deepEqual(after.keys.map(k=>[k.frame,k.x]),[[0,640],[90,655]]);
  await click('landscape');await click('portrait');
  assert.ok(!await p.isChecked('#editPath'));
});
