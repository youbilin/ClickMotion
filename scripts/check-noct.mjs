// Compare the generated films without reading browser caches or loading WebGL.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {probeMedia} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {verifyModels} from '../apps/motion-engine/src/studio/model-file.mjs';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {verifySequence} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {studioTool} from '../apps/motion-engine/src/studio/studio-tools.mjs';

const base=path.resolve(process.argv[2]),assetPath=base+'.motion.json',dir=path.dirname(base);
const data=JSON.parse(fs.readFileSync(assetPath)),scene=openProject(data).getState().timeline;
const mounts=verifyModels(dir,scene);
await verifySequence(dir,scene.sequence);
const proposal=JSON.parse(fs.readFileSync(base+'-mint.json'));
const objectId=proposal.changes[0].objectId;
const brief=studioTool({action:'studio-read',assetPath,objectId},assetPath);
assert.ok(brief.ok&&!JSON.stringify(brief).includes(scene.shots[0].objects[0].model.digest));
const review=studioTool({action:'studio-propose',assetPath,proposal},assetPath);
assert.ok(review.ok&&!review.applied&&!review.conflicts.length);
assert.deepEqual(review.diff.map(d=>d.field),['color','metalness','roughness']);
const bytes=v=>Buffer.byteLength(JSON.stringify(v));
console.log({modelBytes:fs.statSync(Object.values(mounts)[0]).size,projectBytes:bytes(data),
  queryBytes:bytes(brief),proposalBytes:bytes(proposal)});
const ff=(file,args)=>execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,...args,'-'],
  {windowsHide:true,maxBuffer:16e6});
const raw=file=>ff(file,['-vf','scale=96:54','-pix_fmt','rgb24','-f','rawvideo']);
const audio=file=>ff(file,['-map','0:a:0','-ac','2','-ar','48000','-f','s16le']);
const [original,mint,portrait]=['sunset','mint','portrait'].map(k=>base+'-'+k+'.mp4');
const track=audio(original);
assert.ok(track.some(x=>x!==0));
for(const file of [original,mint,portrait]){
  const m=await probeMedia(file);
  const [w,h]=file===portrait?[720,1280]:[1280,720];
  assert.deepEqual([m.nbFrames,m.durationMs,m.width,m.height,m.fps],[450,15000,w,h,30]);
  assert.ok(audio(file).equals(track),'Audio mismatch');
}
const a=raw(original),b=raw(mint),frameSize=96*54*3;
assert.equal(a.length,450*frameSize);
assert.equal(a.length,b.length);
const changes=[];
for(let f=0;f<450;f++){
  let changed=0;
  for(let p=f*frameSize;p<(f+1)*frameSize;p+=3){
    // Count distinct warm-to-cool shifts, ignoring compression noise.
    if(a[p]-a[p+1]>30 && b[p+1]-b[p]>15)changed++;
  }
  changes.push(changed);
}
console.log({frames:changes.length,minimumRecoloredPixels:Math.min(...changes),pcmBytes:track.length});
assert.ok(Math.min(...changes)>30,'Missing recolor');
