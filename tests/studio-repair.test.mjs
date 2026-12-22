import test from 'node:test';
import assert from 'node:assert/strict';
import {runTracking,trackBounds} from '../apps/motion-engine/src/studio/tracking.js';
import {markRange,syncMarks,visibleGaps} from '../apps/motion-engine/src/studio/track-marks.js';
import {validateRegions,cameraSummary} from '../apps/motion-engine/src/studio/regions.js';
import {project,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {readCuts} from '../apps/motion-engine/src/studio/cut-edit.mjs';
import {inspectLayout} from '../apps/motion-engine/src/studio/layout-check.js';

const clip={from:10,count:81};
const key=f=>({frame:f,x:(f+15)*50,y:2300,w:600,h:1800});
const region=()=>({kind:'subject',...clip,keys:[key(10),key(90)]});
function tile(f,x=f+15,light=0){
  const data=new Uint8ClampedArray(200*100*4).fill(light);
  if(x!==null)for(let j=0;j<18;j++)for(let i=0;i<12;i++)
    data.set([i*20,j*14,((i+j)%5)*62,255],((23+j)*200+x+i)*4);
  return {width:200,height:100,data};
}
function run(r,start,repair,read=f=>tile(f)){
  const it=runTracking(r,clip,start,read(start),repair);
  let step=it.next();
  while(!step.done)step=it.next(read(step.value.frame));
  return step.value;
}
const occluded=f=>tile(f,f>=40&&f<=50?null:f+15);
function repairOcclusion(){
  const r=run(region(),10,false,occluded).region;
  assert.equal(r.stop,35);
  assert.deepEqual(r.gaps,[{from:36,count:54,reason:'lost'}]);
  r.keys.splice(-1,0,key(65));syncMarks(r,65);
  const before=structuredClone(r),fixed=run(r,65,true,occluded);
  assert.deepEqual(before,r);
  assert.deepEqual([fixed.back,fixed.forward],[2,5]);
  assert.equal(fixed.region.stop,35);
  assert.deepEqual(fixed.region.gaps,[{from:36,count:19,reason:'lost'}]);
  assert.deepEqual(fixed.region.keys.filter(k=>!fixed.region.auto.includes(k.frame)),[10,65,90].map(key));
  assert.ok(fixed.region.keys.every(k=>k.x===key(k.frame).x));
  return fixed.region;
}
test('One correction bounds an occlusion. Restore motion and acknowledge the gap independently across reload and undo',()=>{
  const r=repairOcclusion(),t=project();
  const a={id:crypto.randomUUID(),name:'PRIVATE',size:[1280,720],source:crypto.randomUUID()+'.mp4',media:crypto.randomUUID()+'.mp4',
    ref:{schema:'clickvideo.media-proxy/1',assetDigest:'a'.repeat(64),proxyDigest:'b'.repeat(64),
      videoStream:0,audioStream:'mute',startFrame:55,frameCount:110,fps:30}};
  appendAsset(t,a,0,7);appendAsset(t,a,10,81);
  const c=t.sequence.clips[1];
  c.protect={size:a.size,regions:[r]};
  c.camera={portrait:{region:1,zoom:120,smooth:9}};
  t.sequence.aspect='portrait';
  assert.equal(cameraSummary(c,'portrait').heldFrom,26);
  assert.deepEqual(inspectLayout({},t).intervals.filter(i=>i.code==='track'),
    [{code:'track',id:c.id,region:1,kind:'subject',reason:'lost',at:33,count:19}]);
  assert.equal(readCuts(t).clips[1].tracking,undefined);
  const detail=readCuts(t,{clipId:c.id}).clips[0];
  assert.deepEqual(detail.tracking,[{region:1,manual:3,auto:12,review:19}]);
  assert.doesNotMatch(JSON.stringify(detail),/PRIVATE|keys|2300|gaps|mp4/);
  const state=openProject(t);
  state.change(t=>{delete t.sequence.clips[1].protect.regions[0].stop;});
  state.change(t=>markRange(t.sequence.clips[1].protect.regions[0],36,55));
  const saved=openProject(JSON.parse(JSON.stringify(state.serialize())));
  assert.equal(inspectLayout({},saved.getState().timeline).intervals.length,0);
  assert.equal(saved.undo().timeline.sequence.clips[1].protect.regions[0].stop,undefined);
  assert.deepEqual(saved.undo().timeline.sequence.clips[1].protect.regions[0],r);
});

test('Only automatic keys can be replaced. Trims, stop barriers, edits and cancellation preserve provenance',()=>{
  const r=region();
  r.keys.splice(1,0,key(18),{...key(22),x:2760},key(34),key(40),key(80));
  r.auto=[18,22,34,80];
  assert.deepEqual(trackBounds(r,clip,34,false),{lo:34,hi:39});
  assert.deepEqual(trackBounds(r,clip,34,true),{lo:11,hi:39});
  const copy=structuredClone(r),it=runTracking(r,clip,34,tile(34),true);
  it.next();it.next(tile(29));it.return();
  assert.deepEqual(copy,r);
  const out=run(r,34,true).region;
  assert.ok(out.keys.every(k=>k.x===key(k.frame).x));
  assert.ok(out.auto.includes(80));
  syncMarks(out,24);assert.ok(!out.auto.includes(24));
  assert.equal(trackBounds(out,clip,34,true).lo,25);
  out.stop=29;
  assert.equal(trackBounds(out,clip,34,true).lo,30);
  assert.equal(trackBounds(out,clip,24,true).hi,28);
  markRange(out,21,31,'similar');syncMarks(out,24);
  assert.deepEqual(visibleGaps(out,{from:23,count:4}),[{from:23,count:1,reason:'similar'},{from:25,count:2,reason:'similar'}]);
  out.from=30;out.count=61;out.keys=out.keys.filter(k=>k.frame>=30);
  syncMarks(out);
  assert.equal(out.stop,undefined);
  assert.ok(out.auto.every(f=>f>=30));
  assert.deepEqual(out.gaps,[{from:30,count:1,reason:'similar'}]);
});

test('Stop on a crossing reversal, hard cut or unreadable sample. Repair cannot jump across a known cut',()=>{
  const crossed=run(region(),10,false,f=>tile(f,15+(f<=35?f:70-f))).region;
  assert.equal(crossed.stop,35);assert.equal(crossed.gaps[0].reason,'similar');
  const cut=run(region(),10,false,f=>tile(f,f+15,f<35?0:240)).region;
  assert.equal(cut.stop,30);assert.deepEqual(cut.gaps,[{from:31,count:5,reason:'cut'}]);
  assert.equal(trackBounds(cut,clip,30,true).hi,30);
  // Coming from the second scene cannot clear a cut by landing on
  // the first frame after it, without seeing the preceding picture.
  cut.keys.splice(-1,0,key(45));
  const post=run(cut,45,true,f=>tile(f,f+15,240)).region;
  assert.equal(post.keys.find(k=>k.frame>30).frame,36);
  assert.deepEqual(post.gaps,cut.gaps);
  syncMarks(post,33);
  assert.deepEqual(trackBounds(post,clip,33,true),{lo:33,hi:33});
  assert.deepEqual(post.gaps,cut.gaps);
  const missing=run(region(),10,false,f=>f===25?null:tile(f)).region;
  assert.equal(missing.stop,20);assert.equal(missing.gaps[0].reason,'decode');
});

test('Bounded passes reserve hand edits, clip to visible frames and reject invalid metadata',()=>{
  const r=region(),asset={ref:{frameCount:350}};
  const long={from:0,count:300};
  assert.deepEqual(trackBounds({...r,...long,keys:[key(150)]},long,150,true),{lo:75,hi:225});
  const still=runTracking({...r,...long,keys:[key(10)]},long,10,tile(10));
  let stop=still.next();
  while(!stop.done)stop=still.next(tile(10));
  assert.ok(stop.value.limited&&stop.value.region.keys.length<=31);
  const ok={from:12,count:4,reason:'similar'};
  const validate=extra=>validateRegions({protect:{size:[200,100],regions:[{...r,...extra}]}},asset);
  validate({auto:[10],gaps:[ok]});
  for(const extra of [{auto:[11]},{auto:[10,10]},{auto:[90,10]},{auto:null},{gaps:[null]},
    {gaps:[ok,ok]},{gaps:[{...ok,reason:'any'}]},{gaps:[{...ok,count:0}]},{gaps:[{...ok,from:9}]},
    {gaps:[{...ok,count:100}]},{gaps:[{...ok,foo:2}]}])assert.throws(()=>validate(extra),/标记/);
});
