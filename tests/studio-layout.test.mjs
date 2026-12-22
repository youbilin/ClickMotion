import test from 'node:test';
import assert from 'node:assert/strict';
import {layer,motionLayer,project,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {layoutProposal,asFormat,placement,safeArea} from '../apps/motion-engine/src/studio/layout.js';
import {inspectLayout,checkFrame} from '../apps/motion-engine/src/studio/layout-check.js';
import {typeset} from '../apps/motion-engine/src/studio/typography.js';
import {reviewChanges} from '../apps/motion-engine/src/studio/proposals.js';
import {appendAsset,dimensions} from '../apps/motion-engine/src/studio/sequence.js';

const ctx={save(){},restore(){},measureText(s){return {width:[...s].length*parseFloat(this.font.split(' ')[1])};}};
const style={dx:0,dy:0,scale:100,role:'title'};
const layers=t=>t.shots[0].objects;

test('Break CJK and Latin without splitting combining marks or emoji, honour hard breaks and flag impossible limits',()=>{
  const wrap=(s,width=60,lines=6)=>typeset(ctx,s,10,{width,height:100,lines});
  assert.deepEqual(wrap('晴天，阵雨。',40).lines.map(l=>l.text),['晴天，','阵雨。']);
  assert.deepEqual(wrap('ab cd ef',50).lines.map(l=>l.text).join(' '),'ab cd ef');
  assert.deepEqual(wrap('一\r\n二\n\n三').lines.map(l=>l.text),['一','二','','三']);
  for(const cluster of ['👩‍🚀','🇨🇳','e\u0301']){
    const r=wrap(cluster.repeat(3),32);
    assert.equal(r.lines.map(l=>l.text).join(''),cluster.repeat(3));
    assert.ok(r.lines.every(l=>l.text.replaceAll(cluster,'')===''));
  }
  const impossible=wrap('一\n二\n三',70,2);
  assert.equal(impossible.overflow,true);
  assert.equal(impossible.lines.length,3);
});

test('Plan both formats in one undoable change, avoid locked titles and retain paths and manual pins',()=>{
  const t=project(),a=layer('text',{text:'ORBIT',locked:true,size:58}),b=layer('text',{
    text:'带着风去看海，在夏天结束之前',size:88,keys:[{x:630,y:360,frame:0},{x:650,y:360,frame:160}],
    layout:{portrait:{...style,dy:230,manual:true}}});
  layers(t).push(a,b);
  const original=structuredClone(t),next=layoutProposal(ctx,t);
  assert.deepEqual(t,original);
  assert.deepEqual(layers(next)[0],a);
  const copy=layers(next)[1];
  assert.deepEqual(copy.keys,b.keys);
  assert.deepEqual(copy.layout.portrait,b.layout.portrait);
  assert.notEqual(copy.layout.landscape.dy,0);
  assert.deepEqual(inspectLayout(ctx,next).intervals,[]);
  assert.deepEqual(layoutProposal(ctx,next),next);
  assert.deepEqual(dimensions(asFormat(next,'portrait')),[720,1280]);
  const studio=openProject(t);
  studio.change(v=>Object.assign(v,next));
  assert.equal(reviewChanges(studio,{projectId:t.id,baseRevision:1,changes:[{objectId:b.id,patch:{size:66}}]}).conflicts[0].reason,'MODIFIED');
  const reopened=openProject(studio.serialize());
  assert.deepEqual(layers(reopened.undo().timeline),layers(t));
  assert.deepEqual(layers(reopened.redo().timeline),layers(next));
  for(const patch of [{scale:0},{dx:NaN},{role:'code'},{lines:9},{width:12},{manual:'true'},{html:'x'}]){
    assert.throws(()=>studio.editObject('main',b.id,{layout:{portrait:{...style,...patch}}}),/排版/);
  }
});

test('Scan every frame, distinguish two one-frame collisions and exclude hidden or adjacent spans',()=>{
  const t=project();
  const a=layer('text',{text:'A',size:32});
  const b=layer('text',{text:'B',size:32,keys:[0,1,2,3,4].map(frame=>({frame,x:frame%2?640:900,y:360}))});
  layers(t).push(a,b);
  assert.deepEqual(inspectLayout(ctx,t).intervals.map(r=>[r.code,r.at,r.count]),[['overlap',1,1],['overlap',3,1]]);
  b.entrance=4;
  assert.equal(checkFrame(ctx,t,0).boxes.length,1);
  appendAsset(t,{id:'stub',ref:{audioStream:'mute'}},0,180);
  a.span={at:0,count:1};b.span={at:1,count:179};
  assert.deepEqual(inspectLayout(ctx,t).intervals,[]);
});

test('Subtitles use a higher portrait bottom inset, preserve text and keep multi-clip crops',()=>{
  const t=project();
  appendAsset(t,{id:'stub',ref:{audioStream:'mute'}},0,60);
  t.sequence.clips[0].crop.portrait=[5,45];
  const o=layer('text',{y:640,size:60,text:'南风吹过了很远的海岸',layout:{portrait:{...style,role:'subtitle'}}});
  layers(t).push(o);
  assert.equal(inspectLayout(ctx,asFormat(t,'portrait')).intervals[0].code,'subtitle');
  const view=asFormat(layoutProposal(ctx,t),'portrait'),copy=layers(view)[0];
  assert.deepEqual(view.sequence.clips,t.sequence.clips);
  assert.deepEqual(inspectLayout(ctx,view).intervals,[]);
  const {type,y}=placement(ctx,view,copy,0);
  assert.equal(y+type.h/2,safeArea(view,true).bottom);
  assert.equal(type.lines.map(l=>l.text).join(''),o.text);
});

test('Detect component compression and clipping using evaluated input, span, opacity and rotation',()=>{
  const t=project();
  const p={id:'title',kind:'text',x:0,y:0,size:40,width:140,text:'$label',color:'#ffffff',
    angle:[[0,0],[1,90],[2,0]],opacity:[[0,0],[1,1]]};
  t.motions=[{schema:'clickmotion.component/1',id:'demo',version:1,name:'Test',width:150,height:80,
    inputs:{label:{label:'T',type:'text',default:'ABC'}},parts:[p]}];
  layers(t).push(motionLayer(t,'demo',{span:{at:65,count:5},params:{label:'ABCDE'}}));
  openProject(t);
  const before=inspectLayout(ctx,t);
  assert.deepEqual(before.intervals.map(i=>[i.code,i.part,i.at,i.count]),[['clip','title',66,1],['squeeze','title',66,4]]);
  const after=inspectLayout(ctx,layoutProposal(ctx,t));
  assert.deepEqual(after.intervals.map(i=>i.code),['clip']);
});

test('Allow for travel in portrait without shrinking the original animation path',()=>{
  const t=project(),o=layer('text',{text:'ORBIT',size:124,keys:[{x:530,y:360,frame:0},{x:750,y:360,frame:179}]});
  layers(t).push(o);
  const result=asFormat(layoutProposal(ctx,t),'portrait');
  assert.ok(layers(result)[0].layout.portrait.scale<100);
  assert.deepEqual(inspectLayout(ctx,result).intervals,[]);
  assert.deepEqual(layers(result)[0].keys,o.keys);
});
