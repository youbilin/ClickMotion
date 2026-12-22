import test from 'node:test';
import assert from 'node:assert/strict';
import {project,openProject,layer,validateScene} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {regionAt,areasAt,pinned} from '../apps/motion-engine/src/studio/regions.js';
import {layoutProposal,asFormat,placement} from '../apps/motion-engine/src/studio/layout.js';
import {inspectLayout} from '../apps/motion-engine/src/studio/layout-check.js';
import {readObjects} from '../apps/motion-engine/src/studio/proposals.js';
import {reviewCut} from '../apps/motion-engine/src/studio/cut-edit.mjs';

const ctx={save(){},restore(){},measureText(s){return {width:[...s].length*parseFloat(this.font.split(' ')[1])};}};
const asset=n=>({id:crypto.randomUUID(),name:n,size:[1280,720],source:crypto.randomUUID()+'.mp4',media:crypto.randomUUID()+'.mp4',
  ref:{schema:'clickvideo.media-proxy/1',assetDigest:n.repeat(64),proxyDigest:'c'.repeat(64),
    videoStream:0,audioStream:'mute',startFrame:40,frameCount:180,fps:30}});
const key=(frame,x,y=7300)=>({frame,x,y,w:1500,h:1600});
const style={role:'subtitle',dx:0,dy:0,scale:100};
const wide=t=>t.shots[0].objects[0].layout.landscape;
const tall=t=>asFormat(t,'portrait');
function sample(){
  const p=project(),a=asset('a');
  appendAsset(p,a,20,20);
  appendAsset(p,a,20,20);
  appendAsset(p,asset('b'),10,20);
  const [c,d]=p.sequence.clips;
  c.protect={size:a.size,regions:[{kind:'face',from:20,count:20,keys:[key(20,7550),key(38,8200)]}]};
  d.protect={size:a.size,regions:[{kind:'action',from:22,count:16,keys:[key(22,3400),key(37,5600)]}]};
  p.shots[0].objects.push(layer('text',{text:'穿越山谷',size:38,layout:{landscape:{...style},portrait:{...style}}}));
  return p;
}

test('Source frame interpolation, crop suggestions, separate clip offsets and compact intervals survive undo',()=>{
  const p=sample(),[a,b]=p.sequence.clips;
  const track=a.protect.regions[0];
  assert.equal(regionAt(track,29).x,7875);
  assert.equal(regionAt(track,39).x,8200);
  assert.equal(regionAt(track,40),undefined);
  assert.equal(areasAt(p,20).length,0);
  assert.equal(areasAt(p,22)[0].id,b.id);
  const orig=inspectLayout(ctx,tall(p)).intervals;
  assert.deepEqual(orig[0],{id:a.id,code:'crop',region:1,kind:'face',at:0,count:20});
  // The second subject moves farther than one portrait viewport.
  const next=layoutProposal(ctx,p);
  validateScene(next);
  const [c,d]=next.sequence.clips;
  assert.deepEqual(a.crop.portrait,[50,50]);
  assert.ok(c.crop.portrait[0]>85&&!pinned(c,'portrait'));
  assert.ok(!inspectLayout(ctx,tall(next)).intervals.some(i=>i.id===a.id));
  assert.ok(inspectLayout(ctx,tall(next)).intervals.some(i=>i.id===d.id&&i.code==='crop'));
  assert.deepEqual(inspectLayout(ctx,next).intervals,[]);
  assert.deepEqual(Object.keys(wide(next).cuts),[b.id]);
  const brief=readObjects(next).objects[0];
  assert.equal(brief.layout.cutCount,1);
  assert.equal(brief.layout.cuts,undefined);
  assert.deepEqual(readObjects(next,{objectId:brief.id}).objects[0].layout,wide(next));
  const y=f=>placement(ctx,next,next.shots[0].objects[0],f).y;
  assert.equal(y(0),y(40));assert.ok(y(20)<y(19));assert.equal(y(20),y(39));
  assert.deepEqual(layoutProposal(ctx,next),next);
  const ctl=openProject(p);
  ctl.change(t=>Object.assign(t,next));
  const saved=openProject(JSON.parse(JSON.stringify(ctl.serialize())));
  assert.deepEqual(saved.undo().timeline.sequence,p.sequence);
  assert.deepEqual(wide(saved.redo().timeline),wide(next));
});

test('Locked shots and manual overrides remain visible as unresolved issues. Impossible fits stay flagged.',()=>{
  const p=sample(),[c,d]=p.sequence.clips;
  c.locked=true;d.crop.portrait=[20,50];
  Object.assign(wide(p),{manual:true,dy:230});
  const next=layoutProposal(ctx,p);
  assert.deepEqual(next.sequence.clips[0],c);
  assert.deepEqual(next.sequence.clips[1].crop,d.crop);
  assert.deepEqual(wide(next),wide(p));
  const result=inspectLayout(ctx,next).intervals;
  // At frame 37 the left edge reaches 716.8, just beyond the text's right edge (716).
  assert.deepEqual(result,[{code:'occlusion',id:p.shots[0].objects[0].id,other:d.id,region:1,kind:'action',at:22,count:15}]);
  c.locked=false;
  c.protect.regions.push({kind:'subject',from:20,count:20,keys:[key(21,0)]});
  assert.ok(inspectLayout(ctx,tall(layoutProposal(ctx,p))).intervals.filter(i=>i.id===c.id).length>=2);
});

test('Reusing a source, reordering, trimming and replacing one occurrence preserve the correct mark and manual crop',()=>{
  const p=layoutProposal(ctx,sample()),[a,b,last]=p.sequence.clips;
  a.crop.landscape=[10,50];
  const s=openProject(p);
  s.change(t=>t.sequence.clips.reverse());
  assert.equal(areasAt(s.getState().timeline,40)[0].id,a.id);
  s.change(t=>t.sequence.clips[2].from=29);
  assert.equal(areasAt(s.getState().timeline,40)[0].box.left,1280*.7875);
  assert.equal(areasAt(s.getState().timeline,51).length,0);
  const replace=(clip,from=20)=>reviewCut(s,{projectId:p.id,baseRevision:s.getState().revision,
    cut:{clipId:clip.id,assetId:last.asset,from,count:20}},true);
  const {preview,report}=replace(a);
  assert.deepEqual(report.regions,{action:'remove',count:1});
  assert.deepEqual(preview.sequence.clips[2].crop,{landscape:[10,50],portrait:[50,50]});
  assert.equal(preview.sequence.clips[2].protect,undefined);
  assert.deepEqual(preview.sequence.clips[1].protect,b.protect);
  const changed=replace(b);
  assert.equal(wide(changed.preview).cuts,undefined);
  assert.deepEqual(changed.report.affected.layers,[p.shots[0].objects[0].id]);
  assert.deepEqual(s.undo().timeline.sequence.clips[1].protect,b.protect);
});

test('Reject malformed or oversized tracks, orphan cut offsets and stale geometry',()=>{
  for(const update of [
    c=>c.protect.size=[500,500],c=>c.protect.regions[0].keys.reverse(),c=>c.protect.regions[0].count=0,
    c=>c.protect.regions[0].keys[0].w=9000,c=>c.protect.regions[0].kind='private',
    c=>c.protect.regions=Array(9).fill(c.protect.regions[0]),c=>c.cropPinned={landscape:'true'}
  ]){
    const t=sample();update(t.sequence.clips[0]);assert.throws(()=>validateScene(t),/标记/);
  }
  const t=sample();wide(t).cuts={bad:{dx:0,dy:0}};
  assert.throws(()=>validateScene(t),/排版/);
});
