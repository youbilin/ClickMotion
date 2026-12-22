import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {layer,project} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {asFormat,formats} from '../apps/motion-engine/src/studio/layout.js';
import {withLayoutPage} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {fixture} from './cut-fixture.mjs';
import {ff,streams} from './phone-fixture.mjs';

test('Two mixed MP4 layouts reflow across a cut, retain decoded audio and invalidate the right cached overlay',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'layout-sequence-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {data}=await fixture(dir),p=project();
  for(const a of data.timeline.sequence.assets)appendAsset(p,a,0,6);
  p.shots[0].objects.push(layer('text',{text:'山间的最后一班列车',size:92,span:{at:2,count:8}}));
  const next=await withLayoutPage(page=>page.evaluate(async t=>{
    const {layoutProposal}=await import('./layout.js');
    return layoutProposal(document.createElement('canvas').getContext('2d'),t);
  },p));
  assert.deepEqual(next.sequence,p.sequence);
  const tracks=[];
  for(const mode of formats){
    const doc=asFormat(next,mode),out=join(dir,mode+'.mp4'),stats={};
    await exportMovie(doc,out,undefined,stats);
    assert.deepEqual(stats,{painted:2,linked:10,reused:0});
    const {width:w,height:h,nb_frames}=streams(out)[0],portrait=mode==='portrait';
    assert.deepEqual([w,h,Number(nb_frames)],portrait?[720,1280,12]:[1280,720,12]);
    tracks.push(ff(['-i',out,'-map','0:a:0','-f','s16le','-']));
    const bytes=ff(['-i',out,'-vf','scale='+w/4+':'+h/4,'-pix_fmt','rgb24','-f','rawvideo','-']);
    const n=w*h*3/16;
    for(let f=0;f<12;f++){
      let top=h,bottom=-1;
      for(let i=0;i<n;i+=3)if(bytes[f*n+i+1]>175){
        const y=Math.floor(i/(3*w/4));
        top=Math.min(y,top);bottom=Math.max(y,bottom);
      }
      if(f<2||f>=10)assert.equal(bottom,-1);
      else assert.ok(portrait?bottom-top>38:bottom-top>=15&&bottom-top<30);
    }
  }
  assert.ok(tracks[0].length&&tracks[0].equals(tracks[1]));
  next.shots[0].objects[0].layout.portrait.dy=80;
  const stats={};
  await exportMovie(asFormat(next,'portrait'),join(dir,'shift.mp4'),undefined,stats);
  assert.deepEqual(stats,{painted:1,linked:10,reused:1});
  await exportMovie(asFormat(next,'landscape'),join(dir,'wide-again.mp4'),undefined,stats);
  assert.deepEqual(stats,{painted:0,linked:10,reused:2});
});
