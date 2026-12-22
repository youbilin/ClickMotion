import test from 'node:test';
import assert from 'node:assert/strict';
import {project,openProject,motionLayer} from '../apps/motion-engine/src/studio/scene.js';
import {defineMotion,installMotion,instances,setInput,sampleMotion} from '../apps/motion-engine/src/studio/motion.js';
import {readObjects,reviewChanges} from '../apps/motion-engine/src/studio/proposals.js';

const badge=(version=1)=>({
  schema:'clickmotion.component/1',id:'badge',name:'Badge',version,width:250,height:100,
  inputs:{name:{type:'text',default:'OSAKA',label:'Name'},
    tint:{type:'color',default:version===1?'#ffaaaa':'#ffee00',label:'Tint'},
    turn:{type:'number',default:30,min:-90,max:90,label:'Angle'}},
  parts:[
    {kind:'rect',width:100,height:40,color:'$tint',angle:[[0,0],[10,'$turn','out']]},
    {kind:'text',width:200,size:32,text:'$name',color:'#ffffff',x:[[2,20],[9,0,'hold']]}
  ]
});
function fixture(){
  const p=project();
  installMotion(p,badge());
  const a=motionLayer(p,'badge',{x:340,params:{tint:'#11ffaa'},span:{at:12,count:80}});
  const b=motionLayer(p,'badge',{x:940,span:{at:100,count:80}});
  p.shots[0].objects.push(a,b);
  const proposal=patch=>({projectId:p.id,baseRevision:1,changes:[{objectId:a.id,patch}]});
  return {p,a,b,proposal,s:openProject(p)};
}

test('Local time curves, overrides and bounds are portable and seek-independent',()=>{
  const {p,a,b}=fixture();
  const [d]=p.motions;
  const frame=f=>sampleMotion(d,a,f);
  assert.equal(frame(12)[0].angle,0);
  assert.equal(frame(17)[0].angle,26.25);
  assert.equal(frame(20)[1].x,20);
  assert.equal(frame(21)[1].x,0);
  assert.equal(frame(60)[0].angle,30);
  assert.equal(frame(17)[0].angle,sampleMotion(d,b,105)[0].angle);
  assert.equal(frame(12)[0].color,'#11ffaa');
  assert.equal(sampleMotion(d,b,100)[0].color,'#ffaaaa');
  setInput(p,a,'turn',-60);
  assert.equal(frame(17)[0].angle,-52.5);
  assert.throws(()=>setInput(p,a,'turn',100));
  setInput(p,a,'turn',undefined);
  assert.equal(frame(17)[0].angle,26.25);
});

test('Replacing a shared definition validates every instance before commit and persists as one undo',()=>{
  const {a,b,s,proposal}=fixture();
  const draft=badge(2);
  const upgrade=()=>s.change(t=>installMotion(t,draft));
  s.editObject('main',b.id,{locked:true});
  assert.throws(upgrade,/解锁/);
  s.undo();
  s.editObject('main',a.id,{x:380});
  s.change(t=>setInput(t,instances(t,'badge')[1],'turn',-30));
  const before=s.serialize();
  const changedType=badge(2);
  changedType.inputs.tint={label:'Name',type:'text',default:'OK'};
  changedType.parts[0].color='#aaaaff';
  changedType.parts.push({...changedType.parts[1],text:'$tint'});
  assert.throws(()=>s.change(t=>installMotion(t,changedType)),/类型变化/);
  draft.inputs.turn.min=0;
  assert.throws(upgrade,/turn/);
  assert.deepEqual(s.serialize(),before);
  draft.inputs.turn.min=-90;
  upgrade();
  assert.throws(upgrade,/版本号/);
  draft.inputs.tint.default='#ffffff';
  const restored=openProject(JSON.parse(JSON.stringify(s.serialize())));
  const t=restored.getState().timeline;
  const [one,two]=instances(t,'badge');
  assert.equal(one.x,380);
  assert.equal(two.id,b.id);
  assert.equal(sampleMotion(t.motions[0],one,20)[0].color,'#11ffaa');
  assert.equal(sampleMotion(t.motions[0],two,120)[0].color,'#ffee00');
  assert.equal(reviewChanges(restored,proposal({$name:'Tokyo'})).conflicts[0].reason,'MODIFIED');
  assert.equal(restored.undo().timeline.motions[0].version,1);
  assert.equal(restored.redo().timeline.motions[0].version,2);
});

test('Compact queries and proposals address public inputs only, with field-level conflicts and lock checks',()=>{
  const {p,a,s,proposal}=fixture();
  const summary=readObjects(p).objects[0];
  assert.deepEqual(summary.fields,{x:340,y:360,size:100});
  const one=readObjects(p,{objectId:a.id}).objects[0];
  assert.equal(one.fields.$tint,'#11ffaa');
  assert.deepEqual(one.inputs.$turn,['Angle','number',-90,90]);
  assert.deepEqual(one.overrides,['$tint']);
  assert.ok(!JSON.stringify(one).includes('parts'));
  s.change(t=>setInput(t,instances(t,'badge')[0],'name','KYOTO'));
  const patch=proposal({$name:'KOBE',$tint:'#ffffff',y:350});
  const r=reviewChanges(s,patch);
  assert.equal(r.diff.length,2);
  assert.equal(r.conflicts[0].field,'$name');
  assert.equal(s.getState().revision,2);
  for(const bad of [{$turn:91},{$x:0},{color:'#aaaaaa'},{motion:'other'},{$name:' '},{params:'bad'}])
    assert.throws(()=>reviewChanges(s,{...proposal(bad),baseRevision:2},true));
  reviewChanges(s,patch,true);
  assert.deepEqual(instances(s.getState().timeline,'badge')[0].params,{name:'KYOTO',tint:'#ffffff'});
  assert.equal(instances(s.undo().timeline,'badge')[0].y,360);
  s.editObject('main',a.id,{locked:true});
  assert.equal(reviewChanges(s,patch,true).conflicts[0].reason,'LOCKED');
});

test('Reject unknown instructions, malformed curves, missing definitions and invalid bindings',()=>{
  for(const breakIt of [
    d=>d.script='alert(1)',d=>d.parts[1].src='file:///unknown',d=>d.parts[0].color='$name',
    d=>d.parts[0].angle[1][0]=0,d=>d.parts[0].opacity=NaN,d=>d.parts[0].angle[0][2]='constructor',
    d=>d.parts[0].angle[0][1]='$tint',d=>d.parts[1].text='$constructor',
    d=>d.inputs.turn.min=-4000,d=>d.parts=Array(97).fill(d.parts[0]),
    d=>d.inputs.constructor=d.inputs.name,d=>d.width=4096,d=>d.parts[0].kind='image',
    d=>d.parts[0].color=null,d=>d.parts[0].angle=[0,10]
  ]){
    const d=badge();breakIt(d);
    assert.throws(()=>defineMotion(d),/动效组件/);
  }
  const {p,a}=fixture();
  a.span.count=180;
  assert.throws(()=>openProject(p),/时间/);
  a.span.count=80;
  p.motions=[];
  assert.throws(()=>openProject(p),/定义/);
});
