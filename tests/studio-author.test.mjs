import test from 'node:test';
import assert from 'node:assert/strict';
import {project,layer,at,motionLayer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset,projectPoint} from '../apps/motion-engine/src/studio/sequence.js';
import {sampleMotion,definition,defineMotion,installMotion,setInput} from '../apps/motion-engine/src/studio/motion.js';
import {identifyParts,extractMotion,expose,toggleKey,moveKey,setPartField,publishDraft} from '../apps/motion-engine/src/studio/motion-author.js';
import {readParts} from '../apps/motion-engine/src/studio/part-brief.mjs';
import {titleCard} from '../apps/motion-engine/src/studio/motion-presets.js';
import {reviewChanges} from '../apps/motion-engine/src/studio/proposals.js';

const objects=t=>t.shots[0].objects;
const all=t=>objects(t).map(o=>o.id);
const measure=o=>({width:o.text.length*o.size});
const group=t=>extractMotion(t,all(t),measure);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6);

test('Group across a portrait move preserves paths, depth, timing, entrance and linked edits',()=>{
  const t=project();
  appendAsset(t,{id:crypto.randomUUID(),name:'Plate',source:crypto.randomUUID()+'.mp4',media:crypto.randomUUID()+'.mp4',
    ref:{schema:'clickvideo.media-proxy/1',fps:30,assetDigest:'a'.repeat(64),proxyDigest:'b'.repeat(64),
      startFrame:0,frameCount:150,videoStream:0,audioStream:'mute'}},0,90,false);
  t.sequence.aspect='portrait';
  const props={span:{at:10,count:60},entrance:12,follow:t.sequence.focus};
  const a=layer('circle',{...props,keys:[{frame:12,x:180,y:120},{frame:58,x:1100,y:600}]}),
    b=layer('text',{...props,text:'$100'});
  objects(t).push(layer('circle'),a,b,layer('circle'));
  const studio=openProject(t);
  studio.change(s=>extractMotion(s,[b.id,a.id],measure));
  const s=studio.getState().timeline,o=objects(s)[1],d=definition(s,o);
  assert.deepEqual(all(s),[all(t)[0],o.id,all(t)[3]]);
  assert.equal(s.sequence.focus,o.id);
  assert.equal(o.follow,props.follow);
  assert.equal(o.entrance,12);
  assert.deepEqual(o.span,props.span);
  for(let frame=10;frame<70;frame++){
    const [x,y]=projectPoint(t,o.x,o.y);
    const [p,q]=sampleMotion(d,o,frame);
    const pos=at(a,frame),[px,py]=projectPoint(t,pos.x,pos.y);
    near(x+p.x,px);near(y+p.y,py);
    near(x+q.x,360);near(y+q.y,640);
    assert.equal(q.text,'$100');
    assert.equal(q.shadow,true);
  }
  const reopened=openProject(JSON.parse(JSON.stringify(studio.serialize())));
  assert.deepEqual(objects(reopened.undo().timeline),objects(t));
  assert.deepEqual(objects(reopened.redo().timeline),objects(s));
});

test('Unsafe conversions and malformed parts leave the original timeline intact',()=>{
  for(const [change,msg] of [
    [o=>o.locked=true,/解锁/],[o=>o.entrance=8,/统一/],
    [o=>o.size=700,/选区/],[o=>o.keys=Array.from({length:33},(_,frame)=>({frame,x:0,y:0})),/32/],
    [o=>Object.assign(o,{kind:'text',text:' '}),/标题/]
  ]){
    const t=project(true);change(objects(t)[0]);
    const before=structuredClone(t);
    assert.throws(()=>group(t),msg);
    assert.deepEqual(t,before);
  }
  const t=project(true);
  assert.throws(()=>extractMotion(t,[all(t)[0],all(t)[2]],measure),/连续/);
  const d=titleCard();
  d.parts[0].id='p2';
  const next=identifyParts(d);
  assert.equal(next.parts[0].id,'p2');
  assert.notEqual(next.parts[1].id,'p2');
  assert.deepEqual(identifyParts(next),next);
  assert.equal(d.parts[1].id,undefined);
  next.parts[1].id='p2';
  assert.throws(()=>defineMotion(next),/标识/);
  d.parts[2].shadow='file';
  assert.throws(()=>defineMotion(d),/阴影/);
});

test('Local animated edits preserve bindings and interpolation, reject clashes and collapse to a scalar',()=>{
  const d=identifyParts(titleCard()),p=d.parts[1];
  toggleKey(d,p,'opacity',0,59);
  setPartField(p,'opacity',59,0);
  p.opacity[1][2]='smooth';
  toggleKey(d,p,'opacity',25,59);
  assert.equal(p.opacity[1][2],'smooth');
  assert.throws(()=>moveKey(p.opacity,25,59),/已有/);
  moveKey(p.opacity,25,33);
  setPartField(p,'opacity',33,.75);
  assert.equal(sampleMotion(d,{span:{at:20},params:{}},53)[1].opacity,.75);
  toggleKey(d,p,'opacity',33,59);
  toggleKey(d,p,'opacity',59,59);
  assert.equal(p.opacity,1);
  expose(d,p,'radius','圆角');
  assert.throws(()=>setPartField(p,'radius',15,5),/参数/);
  assert.equal(defineMotion(d).inputs.radius1.max,1024);
  assert.throws(()=>setPartField(p,'x',0,'$size'),/参数/);
});

test('Forking leaves a locked sibling intact, shared publication preserves overrides, old proposals conflict',()=>{
  const t=project(true),id=group(t),a=objects(t)[0],b=motionLayer(t,a.motion,{locked:true});
  objects(t).push(b);
  const d=structuredClone(definition(t,a));
  setInput(t,a,'text1','Manual');
  d.inputs.text1.default='Shared';
  d.parts.reverse();
  const studio=openProject(t),publish=scope=>studio.change(s=>publishDraft(s,id,d,scope));
  assert.throws(()=>publish('shared'),/解锁/);
  publish('single');
  const s=studio.getState().timeline;
  assert.equal(s.motions.length,2);
  assert.equal(objects(s)[0].params.text1,'Manual');
  assert.equal(definition(s,b).inputs.text1.default,'Orbit');
  assert.equal(definition(s,objects(s)[0]).parts[0].id,'p4');
  const proposal={projectId:t.id,baseRevision:1,changes:[{objectId:id,patch:{$text1:'AI'}}]};
  assert.equal(reviewChanges(studio,proposal).conflicts[0].reason,'MODIFIED');
  studio.undo();
  studio.editObject('main',b.id,{locked:false});
  publish('shared');
  assert.equal(studio.getState().timeline.motions[0].version,2);
  assert.equal(objects(studio.getState().timeline)[0].params.text1,'Manual');
  assert.throws(()=>publish('shared'),/版本/);
  assert.equal(reviewChanges(studio,proposal).conflicts.length,1);
});

test('Parts query pages expose bound targets and fan-out without disclosing private curve contents',()=>{
  const t=project(),d=titleCard();
  installMotion(t,d);
  const o=motionLayer(t,d.id,{params:{title:'New'}});
  objects(t).push(o);
  const read=offset=>readParts(t,{objectId:o.id,offset});
  assert.equal(read(0).nextOffset,6);
  assert.equal(read(0).fields.$accent.uses,13);
  assert.equal(read(12).parts[1].bindings.text,'$title');
  assert.equal(read(12).parts[1].keys.y,2);
  assert.deepEqual(read(12).fields.$title,{value:'New',uses:1,override:true});
  assert.equal(read(12).nextOffset,null);
  assert.ok(!JSON.stringify(read(12)).includes('out"'));
  assert.throws(()=>read(-1),/OFFSET/);
  assert.throws(()=>readParts(t,{}),/NOT_FOUND/);
});
