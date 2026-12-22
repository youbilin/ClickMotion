import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {importGlb} from '../apps/motion-engine/src/studio/model-file.mjs';
import {modelProps} from '../apps/motion-engine/src/studio/model.js';
import {titleCard} from '../apps/motion-engine/src/studio/motion-presets.js';
import {project,layer,motionLayer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {installMotion,sampleMotion} from '../apps/motion-engine/src/studio/motion.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {fixture} from './cut-fixture.mjs';
import {ff} from './phone-fixture.mjs';

test('Mixed sequence moves a linked graphic with the cut and invalidates only the changed sampled overlays',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'motion-mix-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {data}=await fixture(dir);
  const p=project(),asset=data.timeline.sequence.assets[0];
  appendAsset(p,asset,0,2);
  appendAsset(p,asset,2,10);
  const definition={
    schema:'clickmotion.component/1',id:'signal',name:'Signal',version:1,width:600,height:300,
    inputs:{color:{type:'color',label:'Color',default:'#ffffff'}},
    parts:[{kind:'rect',color:'$color',width:[[0,100],[3,600]],height:250}]
  };
  installMotion(p,definition);
  const item=motionLayer(p,'signal',{span:{at:2,count:8},follow:p.sequence.clips[1].id});
  p.shots[0].objects.push(item);
  const studio=openProject(p);
  studio.change(next=>next.sequence.clips[0].count++);
  const moved=studio.getState().timeline.shots[0].objects[0];
  assert.equal(moved.span.at,3);
  assert.deepEqual(sampleMotion(definition,moved,4),sampleMotion(definition,item,3));
  const stats={};
  const films=['first','second'].map(s=>join(dir,s+'.mp4'));
  await exportMovie(p,films[0],undefined,stats);
  assert.deepEqual(stats,{painted:5,linked:7,reused:0});
  definition.inputs.color.default='#00ff00';
  definition.version++;
  installMotion(p,definition);
  await exportMovie(p,films[1],undefined,stats);
  assert.deepEqual(stats,{painted:4,linked:7,reused:1});
  const [a,b]=films.map(f=>ff(['-i',f,'-vf','scale=96:54','-pix_fmt','rgb24','-f','rawvideo','-']));
  const n=96*54*3;
  assert.equal(a.length,n*12);
  const diff=frame=>{
    let sum=0;
    for(let i=n*frame;i<n*(frame+1);i++)sum+=Math.abs(a[i]-b[i]);
    return sum/n;
  };
  for(let i=0;i<12;i++)assert.ok(i<2||i>=10?diff(i)<1:diff(i)>2,'frame '+i+' delta '+diff(i));
  for(let i=3;i<=5;i++)assert.ok(diff(i)>diff(i-1)+4,'frame '+i+' should advance');
  assert.ok(diff(5)>diff(2)*4);
  const [x,y]=films.map(f=>ff(['-i',f,'-map','0:a:0','-f','s16le','-']));
  assert.ok(x.length&&x.equals(y));
});

const enabled=fs.existsSync(new URL('../apps/motion-engine/node_modules/three/build/three.module.js',import.meta.url));
test('Animated GLB and title share an MP4 timeline and a title override keeps other frames reusable',{skip:!enabled},async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'motion-product-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {cameraGlb}=await import('../apps/motion-engine/scripts/camera.mjs');
  const {data}=await fixture(dir);
  const p=project();
  appendAsset(p,data.timeline.sequence.assets[1],0,9);
  const model=await importGlb(dir,[await cameraGlb()]);
  installMotion(p,titleCard());
  const card=motionLayer(p,'liner',{x:318,span:{at:2,count:5}});
  p.shots[0].objects.push(layer('model',{...modelProps(model,'NOCT'),x:920,animation:0}),card);
  const stats={};
  await exportMovie(p,join(dir,'first.mp4'),undefined,stats);
  assert.deepEqual(stats,{painted:9,linked:0,reused:0});
  card.params.title='Noct';
  await exportMovie(p,join(dir,'second.mp4'),undefined,stats);
  assert.deepEqual(stats,{painted:5,linked:0,reused:4});
});
