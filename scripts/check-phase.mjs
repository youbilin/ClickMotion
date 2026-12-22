import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {probeMedia} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {installMotion,instances,valueOf,definition} from '../apps/motion-engine/src/studio/motion.js';
import {verifySequence} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {studioTool} from '../apps/motion-engine/src/studio/studio-tools.mjs';

const base=path.resolve(process.argv[2]),assetPath=base+'.motion.json';
const doc=JSON.parse(fs.readFileSync(assetPath)),studio=openProject(doc);
const t=studio.getState().timeline;
await verifySequence(path.dirname(base),t.sequence);
const proposal=JSON.parse(fs.readFileSync(base+'-pulse.json'));
const objectId=proposal.changes[0].objectId;
const brief=studioTool({action:'studio-read',assetPath,objectId},assetPath);
assert.ok(brief.ok&&!/parts|\.mp4/.test(JSON.stringify(brief)));
const reply=studioTool({action:'studio-propose',assetPath,proposal},assetPath);
assert.ok(reply.ok&&!reply.applied&&!reply.conflicts.length);
assert.deepEqual(reply.diff.map(d=>d.field),['$title','$accent']);
const bytes=v=>Buffer.byteLength(JSON.stringify(v));
console.log({project:bytes(doc),query:bytes(brief),proposal:bytes(proposal)});
const update=JSON.parse(fs.readFileSync(base+'-v2.component.json'));
studio.change(s=>installMotion(s,update));
const upgraded=openProject(JSON.parse(JSON.stringify(studio.serialize())));
const palette=s=>instances(s,'liner').map(o=>valueOf(definition(s,o),o,'accent'));
assert.deepEqual(palette(upgraded.getState().timeline),['#93ffe5','#a0dcff']);
assert.deepEqual(palette(upgraded.undo().timeline),['#f5ff98','#a0dcff']);
assert.deepEqual(palette(upgraded.redo().timeline),['#93ffe5','#a0dcff']);

const ff=(file,args)=>execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,...args,'-'],
  {windowsHide:true,maxBuffer:16e6});
const raw=file=>ff(file,['-vf','scale=128:72','-pix_fmt','rgb24','-f','rawvideo']);
const audio=file=>ff(file,['-map','0:a:0','-ac','2','-ar','48000','-f','s16le']);
const [first,second]=['phase','pulse'].map(k=>base+'-'+k+'.mp4');
for(const file of [first,second]){
  const m=await probeMedia(file);
  assert.deepEqual([m.nbFrames,m.durationMs,m.width,m.height,m.fps],[360,12000,1280,720,30]);
}
const track=audio(first);
assert.ok(track.some(x=>x!==0)&&audio(second).equals(track));
const a=raw(first),b=raw(second),n=128*72*3;
assert.equal(a.length,n*360);
assert.equal(a.length,b.length);
const amended=[],preserved=[],outside=[];
for(let f=0;f<360;f++){
  let title=0,rest=0;
  for(let i=0;i<n;i++){
    const x=Math.floor(i/3)%128,y=Math.floor(i/384);
    const delta=Math.abs(a[f*n+i]-b[f*n+i]);
    if(x<60&&y>=16&&y<48)title+=delta;
    else rest+=delta;
  }
  const mean=title/(60*32*3);
  if(f<180)amended.push(mean);
  else preserved.push(mean);
  outside.push(rest/(n-60*32*3));
}
console.log({pcmBytes:track.length,changedMin:Math.min(...amended),secondMax:Math.max(...preserved),outsideMax:Math.max(...outside)});
assert.ok(Math.min(...amended)>1);
assert.ok(Math.max(...preserved)<1&&Math.max(...outside)<1);
