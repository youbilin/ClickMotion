import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {asFormat} from '../apps/motion-engine/src/studio/layout.js';
import {withLayoutPage} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {studioTool} from '../apps/motion-engine/src/studio/studio-tools.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {fixture} from './cut-fixture.mjs';
import {ff} from './phone-fixture.mjs';

test('Compact clip-specific layout read, decoded subtitles and render reuse respect independent cut offsets',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'regions-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {data}=await fixture(dir),scene=project(),a=data.timeline.sequence.assets[0];
  for(let i=0;i<3;i++)appendAsset(scene,a,0,5);
  const style={role:'subtitle',scale:100,dx:0,dy:230};
  const o=layer('text',{text:'PRIVATE TITLE',size:42,layout:{landscape:style,portrait:style}});
  scene.shots[0].objects.push(o);
  const c=scene.sequence.clips[1];
  c.protect={size:a.size,regions:[{kind:'action',from:0,count:5,keys:[{frame:0,x:4000,y:7100,w:2000,h:2000}]}]};
  const assetPath=join(dir,scene.id+'.motion.json');
  fs.writeFileSync(assetPath,JSON.stringify(openProject(scene).serialize()));
  const args={action:'studio-read',assetPath,view:'layout',aspect:'landscape',objectId:c.id};
  const raw=await studioTool(args,assetPath);
  assert.deepEqual(raw.issues,[{aspect:'landscape',id:o.id,other:c.id,region:1,kind:'action',code:'occlusion',at:5,count:5}]);
  assert.doesNotMatch(JSON.stringify(raw),/PRIVATE|mp4|keys|4000/);
  const next=await withLayoutPage(page=>page.evaluate(async t=>{
    const {layoutProposal}=await import('./layout.js');
    return layoutProposal(document.createElement('canvas').getContext('2d'),t);
  },scene));
  const stats={};
  for(const mode of ['portrait','landscape']){
    const out=join(dir,mode+'.mp4');
    await exportMovie(asFormat(next,mode),out,undefined,stats);
    assert.deepEqual(stats,{painted:2,linked:13,reused:0});
    const buf=ff(['-i',out,'-vf','scale=320:180','-f','rawvideo','-pix_fmt','rgb24','-']);
    const y=[];
    for(let f=0;f<15;f++){
      let bottom=-1;
      for(let i=0;i<320*180;i++)if(buf[3*(f*320*180+i)+1]>145)bottom=Math.floor(i/320);
      y.push(bottom);
    }
    assert.equal(y[4],y[10]);assert.equal(y[5],y[9]);
    assert.ok(y[5]>0&&y[5]<y[4]-10);
  }
  next.shots[0].objects[0].layout.portrait.cuts[c.id].dy-=48;
  await exportMovie(asFormat(next,'portrait'),join(dir,'revised.mp4'),undefined,stats);
  assert.deepEqual(stats,{painted:1,linked:13,reused:1});
  next.sequence.clips.reverse();
  await exportMovie(asFormat(next,'landscape'),join(dir,'same.mp4'),undefined,stats);
  assert.deepEqual(stats,{painted:0,linked:13,reused:2});
});
