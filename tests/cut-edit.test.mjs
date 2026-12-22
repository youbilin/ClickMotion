import test from 'node:test';
import assert from 'node:assert/strict';
import {readCuts,reviewCut} from '../apps/motion-engine/src/studio/cut-edit.mjs';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';

function setup(){
  const scene=project();
  const asset=n=>({id:crypto.randomUUID(),name:n,source:crypto.randomUUID()+'.mp4',media:crypto.randomUUID()+'.mp4',
    ref:{schema:'clickvideo.media-proxy/1',assetDigest:n.repeat(64),proxyDigest:'b'.repeat(64),
      videoStream:0,audioStream:1,startFrame:10,frameCount:180,fps:30}});
  const a=asset('a'),b=asset('b');
  for(const source of [a,b,a,b])appendAsset(scene,source,0,60);
  const s=scene.sequence;
  s.sounds[3].at=189;s.sounds[3].count=51;s.sounds[3].locked=true;
  scene.shots[0].objects.push(layer('text',{span:{at:189,count:25},locked:true}),
    layer('circle',{span:{at:191,count:30},follow:s.clips[3].id,keys:[{x:10,y:40,frame:195}]}));
  const request={projectId:scene.id,baseRevision:1,cut:{clipId:s.clips[2].id,assetId:b.id,from:5,count:60}};
  return {scene,s,request,studio:openProject(scene)};
}
test('Replacing only the second use preserves crop, sound, first use and all other frames',()=>{
  const {scene,s,request,studio}=setup();
  const brief=readCuts(scene);
  assert.deepEqual(brief.clips.map(c=>c.occurrence),[1,1,2,2]);
  assert.ok(!JSON.stringify(brief).includes('.mp4'));
  assert.deepEqual(readCuts(scene,{clipId:request.cut.clipId}).clips,[brief.clips[2]]);
  assert.throws(()=>readCuts(scene,{clipId:s.assets[0].id}),/CLIP_NOT_FOUND/);
  const original=studio.serialize();
  const {preview,report}=reviewCut(studio,request);
  assert.deepEqual(report.affected,{picture:[[120,180]],layers:[],audio:[]});
  assert.deepEqual(preview.sequence.sounds,s.sounds);
  assert.deepEqual(preview.sequence.clips[0],s.clips[0]);
  assert.deepEqual(preview.sequence.clips[2],{...s.clips[2],asset:s.assets[1].id,from:5});
  assert.deepEqual(studio.serialize(),original);
  assert.ok(reviewCut(studio,request,true).report.applied);
  assert.throws(()=>reviewCut(studio,request,true),/STALE_REVISION/);
  const reopened=openProject(JSON.parse(JSON.stringify(studio.serialize())));
  assert.deepEqual(reopened.undo().timeline.sequence,s);
  reopened.change(t=>t.name='branch');
  assert.equal(reopened.redo().ok,false);
});
test('An extra second would cross two locked cues by 21 frames. Only a new nine-frame proposal can pass',()=>{
  const {request,studio,s}=setup();
  request.cut.count=90;
  const old=studio.serialize();
  const {report}=reviewCut(studio,request,true);
  assert.equal(report.applied,false);
  assert.deepEqual(report.conflicts.map(c=>[c.reason,c.shortBy]),[['TIME_LOCKED',21],['TIME_LOCKED',21]]);
  assert.equal(report.suggestedCount,69);
  assert.deepEqual(studio.serialize(),old);
  request.cut.count=report.suggestedCount;
  const {preview,report:r}=reviewCut(studio,request,true);
  assert.deepEqual(r.affected.picture,[[120,249]]);
  assert.deepEqual(r.affected.audio,[[240,249]]);
  assert.deepEqual(preview.sequence.sounds,s.sounds);
  const [caption,marker]=preview.shots[0].objects;
  assert.equal(caption.span.at,189);
  assert.equal(marker.span.at,200);
  assert.equal(marker.keys[0].frame,204);
  assert.deepEqual(studio.undo().timeline.shots,old.timeline.shots);
  assert.deepEqual(studio.redo().timeline.shots,preview.shots);
});
test('Lock, trim and identity failures are atomic and unrelated proposals cannot be mixed',()=>{
  const {studio,request}=setup();
  for(const [key,value,reason] of [['clipId','unknown','CLIP_NOT_FOUND'],['assetId','missing','ASSET_NOT_FOUND'],
    ['from',-1,'INVALID_CUT'],['sound',true,'INVALID_CUT']]){
    assert.throws(()=>reviewCut(studio,{...request,cut:{...request.cut,[key]:value}},true),new RegExp(reason));
  }
  assert.throws(()=>reviewCut(studio,{...request,changes:[]}),/INVALID_PROPOSAL/);
  assert.throws(()=>reviewCut(studio,{...request,projectId:'other'}),/PROJECT_MISMATCH/);
  assert.throws(()=>studio.change(t=>t.sequence.sounds.pop()),/锁定/);
  assert.throws(()=>studio.change(t=>t.sequence.clips.pop()),/跟随/);
  request.cut.count=35;
  assert.ok(reviewCut(studio,request,true).report.conflicts.some(i=>i.reason==='OUT_OF_BOUNDS'));
  request.cut.from=170;
  assert.ok(reviewCut(studio,request,true).report.conflicts.some(i=>i.reason==='SOURCE_LIMIT'));
  request.baseRevision=studio.change(t=>t.sequence.clips[2].locked=true);
  const original=studio.serialize();
  assert.equal(reviewCut(studio,request,true).report.conflicts[0].reason,'CLIP_LOCKED');
  assert.throws(()=>studio.change(t=>t.sequence.clips.reverse()),/锁定/);
  assert.deepEqual(studio.serialize(),original);
});
