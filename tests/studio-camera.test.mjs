import test from 'node:test';
import assert from 'node:assert/strict';
import {project,openProject,validateScene} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {areasAt,cameraPath,cameraSummary,frameView} from '../apps/motion-engine/src/studio/regions.js';
import {inspectLayout} from '../apps/motion-engine/src/studio/layout-check.js';
import {layoutProposal} from '../apps/motion-engine/src/studio/layout.js';
import {reviewCut,readCuts} from '../apps/motion-engine/src/studio/cut-edit.mjs';

const stamp=(frame,x,y=3600)=>({frame,x,y,w:900,h:2100});
function sample(){
  const t=project();
  const a={id:crypto.randomUUID(),name:'PRIVATE',size:[1280,720],source:crypto.randomUUID()+'.mp4',media:crypto.randomUUID()+'.mp4',
    ref:{schema:'clickvideo.media-proxy/1',assetDigest:'a'.repeat(64),proxyDigest:'b'.repeat(64),
      videoStream:0,audioStream:'mute',startFrame:55,frameCount:210,fps:30}};
  appendAsset(t,a,10,180);
  t.sequence.aspect='portrait';
  const c=t.sequence.clips[0];
  c.protect={size:a.size,regions:[{kind:'subject',from:10,count:180,
    keys:[stamp(10,900),stamp(80,5500),stamp(122,8200),stamp(189,4800)]}]};
  c.camera={portrait:{region:1,zoom:130,smooth:14}};
  validateScene(t);
  return {t,c,r:c.protect.regions[0]};
}

test('A moving target that cannot fit one static crop remains in view across a turn, without crossing the source',()=>{
  const {t,c}=sample();
  const path=cameraPath(c,'portrait');
  assert.equal(path.length,180);
  assert.ok(path.every(f=>f.x>=0&&f.y>=0&&f.x+720<=f.sw+.001&&f.y+1280<=f.sh+.001&&f.zoom<=1.3));
  const stats=cameraSummary(c,'portrait');
  assert.ok(stats.fixedLost>90);assert.equal(stats.active,180);
  assert.equal(stats.lost,0);assert.equal(stats.zoomPct,130);
  assert.ok(stats.peakPx<22&&stats.accelPx<3);
  assert.deepEqual(inspectLayout({},t).intervals,[]);
  assert.deepEqual(layoutProposal({},t).sequence.clips[0].camera,c.camera);
  assert.equal(cameraPath(c,'landscape'),undefined);
  const summary=readCuts(t).clips[0],detail=readCuts(t,{clipId:c.id}).clips[0];
  assert.deepEqual(summary.camera,{portrait:1});
  assert.deepEqual(detail.camera.portrait,stats);
  assert.doesNotMatch(JSON.stringify(detail),/PRIVATE|mp4|keys|3600|digest/);
  c.cropPinned={portrait:true};
  assert.equal(cameraPath(c,'portrait'),undefined);
  assert.ok(inspectLayout({},t).intervals.reduce((n,i)=>n+i.count,0)>90);
  c.cropPinned.portrait=false;
  assert.deepEqual(cameraPath(c,'portrait'),path);
  c.locked=true;
  assert.deepEqual(cameraPath(c,'portrait'),path);
  assert.deepEqual(layoutProposal({},t).sequence.clips[0],c);
});

test('The dead band rejects micro jitter. Untrusted spans do not pull earlier frames or interpolate after a cut.',()=>{
  const {t,c,r}=sample();
  r.keys=Array.from({length:30},(_,i)=>stamp(10+i*6,4600+(i%2)*29));
  c.camera.portrait.zoom=100;
  assert.equal(cameraSummary(c,'portrait').peakPx,0);
  r.keys=[stamp(10,1200),stamp(55,4100),stamp(56,8500),stamp(189,7500)];
  const stopped=cameraPath(c,'portrait');
  assert.equal(cameraSummary(c,'portrait').heldFrom,46);
  assert.deepEqual(stopped[46],stopped[179]);
  assert.equal(stopped[45].x,stopped[46].x);
  assert.deepEqual(inspectLayout({},t).intervals.find(i=>i.code==='hold'),
    {code:'hold',id:c.id,region:1,kind:'subject',at:46,count:134});
  r.stop=55;r.keys.splice(2,1);
  assert.deepEqual(cameraPath(c,'portrait'),stopped);
  delete r.stop;
  assert.ok(cameraPath(c,'portrait')[179].x>stopped[179].x);
  r.from=30;r.count=60;r.keys=[stamp(30,2600),stamp(89,4200)];
  const path=cameraPath(c,'portrait');
  assert.equal(cameraSummary(c,'portrait').active,60);
  assert.deepEqual(path[0],path[20]);assert.deepEqual(path[79],path[130]);
  assert.equal(areasAt(t,80).length,0);
  c.from=100;c.count=30;
  assert.equal(cameraPath(c,'portrait'),undefined);
  assert.equal(frameView(c,'portrait',0,c.protect.size).sw,2276);
});

test('A trim can affect surviving frames. Replacing one use clears the camera and undo restores the exact path.',()=>{
  const {t,c}=sample();
  const a=t.sequence.assets[0];
  const other={...a,id:crypto.randomUUID()};
  t.sequence.assets.push(other);
  const ctl=openProject(t);
  const cut=(assetId,count,apply=false)=>reviewCut(ctl,{projectId:t.id,baseRevision:ctl.getState().revision,
    cut:{clipId:c.id,assetId,from:10,count}},apply);
  const {report}=cut(a.id,140);
  assert.ok(report.affected.picture.some(([from])=>from<140));
  const next=cut(other.id,180,true);
  assert.equal(next.preview.sequence.clips[0].camera,undefined);
  assert.deepEqual(next.report.affected.picture,[[0,180]]);
  const doc=openProject(JSON.parse(JSON.stringify(ctl.serialize())));
  assert.deepEqual(cameraPath(doc.undo().timeline.sequence.clips[0],'portrait'),cameraPath(c,'portrait'));
  assert.equal(doc.redo().timeline.sequence.clips[0].camera,undefined);
});

test('Reject malformed settings, missing targets and stale stops before evaluating a path',()=>{
  for(const edit of [(c,v)=>v.region=2,(c,v)=>v.smooth=100,(c,v)=>v.zoom=150.1,
    (c,v)=>v.extra=1,c=>delete c.protect,c=>c.camera.square=c.camera.portrait,
    c=>c.protect.regions[0].stop=190]){
    const {t,c}=sample();edit(c,c.camera.portrait);
    assert.throws(()=>validateScene(t),/标记/);
  }
});
