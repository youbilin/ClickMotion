import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {probeMedia} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {definition,instances,sampleMotion,setInput} from '../apps/motion-engine/src/studio/motion.js';
import {reviewChanges} from '../apps/motion-engine/src/studio/proposals.js';
import {studioTool} from '../apps/motion-engine/src/studio/studio-tools.mjs';

const base=path.resolve(process.argv[2]),assetPath=base+'.motion.json';
const doc=JSON.parse(fs.readFileSync(assetPath)),studio=openProject(doc);
const proposal=JSON.parse(fs.readFileSync(base+'-dawn.json'));
const objectId=proposal.changes[0].objectId;
const brief=studioTool({action:'studio-read',view:'parts',assetPath,objectId},assetPath);
assert.ok(brief.ok&&brief.nextOffset===null&&brief.parts.length===5);
assert.equal(brief.fields.$color3.uses,3);
const reply=studioTool({action:'studio-propose',assetPath,proposal},assetPath);
assert.ok(reply.ok&&!reply.applied&&!reply.conflicts.length);
assert.deepEqual(reply.diff.map(d=>d.field),['$text1','$color3']);
const bytes=v=>Buffer.byteLength(JSON.stringify(v));
console.log({project:bytes(doc),query:bytes(brief),proposal:bytes(proposal)});
const t=studio.getState().timeline;
const original=t.shots[0].objects.find(o=>o.id===objectId);
const d=definition(t,original),second=instances(t,d.id)[1];
const review=reviewChanges(studio,proposal,true);
const [a,b]=instances(review.preview,d.id);
assert.deepEqual(b,second);
for(let frame=90;frame<180;frame++)assert.deepEqual(sampleMotion(d,second,frame),sampleMotion(definition(review.preview,b),b,frame));
assert.equal(sampleMotion(d,a,38)[0].text,'Dawn');
assert.deepEqual(studio.undo().timeline.shots,t.shots);
// Undo protects both restored values from replay of the same stale request.
assert.equal(reviewChanges(studio,proposal).conflicts.length,2);
const manual=openProject(doc);
manual.change(next=>setInput(next,instances(next,d.id)[0],'text1','Manual'));
const merged=reviewChanges(manual,proposal,true);
assert.deepEqual(merged.conflicts.map(c=>c.field),['$text1']);
assert.equal(merged.diff[0].field,'$color3');
assert.equal(instances(merged.preview,d.id)[0].params.text1,'Manual');

const files=['sol','dawn'].map(k=>base+'-'+k+'.mp4');
for(const file of files){
  const m=await probeMedia(file);
  assert.deepEqual([m.nbFrames,m.durationMs,m.width,m.height,m.fps],[180,6000,1280,720,30]);
}
const frames=files.map(file=>execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,
  '-vf','scale=128:72','-pix_fmt','rgb24','-f','rawvideo','-'],{windowsHide:true,maxBuffer:8e6}));
const n=128*72*3;
assert.ok(frames.every(data=>data.length===180*n));
const title=[],outside=[],later=[];
for(let f=0;f<180;f++){
  let left=0,right=0;
  for(let i=0;i<n;i++){
    const index=f*n+i,x=Math.floor(i/3)%128,y=Math.floor(i/384);
    const delta=Math.abs(frames[0][index]-frames[1][index]);
    if(x<62&&y>=12&&y<56)left+=delta;
    else right+=delta;
  }
  if(f>=90)later.push((left+right)/n);
  else{
    title.push(left/(62*44*3));
    outside.push(right/(n-62*44*3));
  }
}
console.log({firstPeak:Math.max(...title),firstHoldMin:Math.min(...title.slice(25,70)),
  outsideMax:Math.max(...outside),secondMax:Math.max(...later)});
assert.ok(Math.min(...title.slice(25,70))>2);
assert.ok(Math.max(...outside)<1&&Math.max(...later)<1);
