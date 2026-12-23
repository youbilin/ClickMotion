import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {selectionFixture} from './select-fixture.mjs';
import {ff} from './phone-fixture.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {captionRows,putCaption} from '../apps/motion-engine/src/studio/captions.js';
import {parseLines} from '../apps/motion-engine/src/studio/dialogue-media.mjs';

test('changing one line invalidates the correct solo and overlapping overlays, sidecar mode leaves audio intact',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'caption-render-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const scene=await selectionFixture(dir),s=scene.sequence,a=s.assets[0];
  s.clips[0].count=s.sounds[0].count=48;
  const lines=parseLines(a.ref,'00:01.200 --> 00:01.900\n甲：等一下\n\n00:01.700 --> 00:02.400\n乙：怎么了');
  s.dialogue={asset:a.id,proxy:a.ref.proxyDigest,lines,durationMs:9000,versions:[[],[]]};
  s.captions={burn:true,edits:[]};
  const render=async(name,painted,reused)=>{
    const file=join(dir,name+'.mp4'),stats={};
    await exportMovie(scene,file,undefined,stats);
    assert.deepEqual(stats,{painted,reused,linked:48-painted-reused});
    return {audio:ff(['-i',file,'-map','0:a','-f','s16le','-']),
      picture:ff(['-i',file,'-vf','select=eq(n\\,12),crop=500:64:390:556','-frames:v','1','-pix_fmt','gray','-f','rawvideo','-'])};
  };
  const before=await render('first',4,0);
  putCaption(s,captionRows(s)[0],{text:'甲：等一等，我好像听见了什么'});
  const after=await render('revised',2,2);
  assert.ok(before.audio.equals(after.audio));
  assert.ok(!before.picture.equals(after.picture));
  s.captions.burn=false;
  const clean=await render('clean',0,1);
  assert.ok(clean.audio.equals(before.audio));
  const bright=p=>p.filter(v=>v>235).length;
  assert.ok(bright(before.picture)>500&&bright(after.picture)>bright(before.picture));
  assert.ok(bright(clean.picture)<100);
});
