// Read only the generated coast example. Compare delivered video to the
// selected originals, and independently reconstruct both overlapping edits.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {verifySequence} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sourcesAt} from '../apps/motion-engine/src/studio/sequence.js';
import {probeMedia} from '../apps/motion-engine/src/media/inspect-media.mjs';

const base=path.resolve(process.argv[2]),dir=path.dirname(base);
const scene=openProject(JSON.parse(fs.readFileSync(base+'.motion.json'))).getState().timeline;
const s=scene.sequence;
assert.equal(scene.name,'沿海慢车 · 三十秒旅行');
const lookup=await verifySequence(dir,s);
const ff=args=>execFileSync('ffmpeg',['-nostdin','-v','error',...args],{maxBuffer:16e6,windowsHide:true});
const pcm=file=>ff(['-i',file,'-map','0:a:0','-ar','48000','-ac','2','-f','f32le','-']);
const raw=(file,f,transform='')=>ff(['-ss',String(f/30),'-i',file,'-frames:v','1','-vf',transform+'scale=96:54',
  '-pix_fmt','rgb24','-f','rawvideo','-']);
const signal=s.assets.map(a=>pcm(lookup(a).filePath));
assert.deepEqual(s.clips.map(c=>[c.from,c.count]),[[30,300],[30,300],[30,300]]);
assert.deepEqual(s.sounds.map(c=>[c.at,c.from,c.count,c.gain]),[[0,30,315,80],[300,30,300,80],[585,15,315,80]]);
let previous;
for(const [suffix,w,h] of [['landscape',1280,720],['portrait',720,1280]]){
  const file=base+'-'+suffix+'.mp4';
  const m=await probeMedia(file);
  assert.deepEqual([m.width,m.height,m.nbFrames,m.durationMs,m.videoEndMs,m.fps],[w,h,900,30000,30000,30]);
  const track=m.inventory.streams.find(v=>v.kind==='audio');
  assert.equal(track.sampleRate,48000);
  assert.equal(Number(track.durationPts)*Number(track.timeBase[0])/Number(track.timeBase[1]),30);
  const audio=pcm(file);
  if(previous)assert.ok(previous.equals(audio),'The two picture formats changed the audio');
  previous=audio;
  const correlation=[];
  for(const [a,b,active] of [[0,300,[0]],[300,315,[0,1]],[315,585,[1]],[585,600,[1,2]],[600,900,[2]]]){
    let xy=0,xx=0,yy=0;
    for(let i=a*1600;i<b*1600;i++){
      let x=0;
      for(const k of active)x+=.8*signal[k].readFloatLE((i+(30-300*k)*1600)*8);
      const y=audio.readFloatLE(i*8);
      xx+=x*x;yy+=y*y;xy+=x*y;
    }
    const score=xy/Math.sqrt(xx*yy);
    correlation.push(+score.toFixed(5));
    assert.ok(score>.99,'Audio mismatch at '+a+' score '+score);
  }
  const pictureError=[];
  for(const frame of [0,299,300,585,599,600,899]){
    const [source]=sourcesAt(s,frame),k=Math.floor(frame/300);
    assert.equal(source.asset.id,s.assets[k].id);
    const x=2*Math.round((2276-720)*[.58,.5,.55][k]/2);
    const expected=raw(lookup(s.assets[k]).filePath,frame%300+30,w>h?'':'scale=2276:1280,crop=720:1280:'+x+':0,');
    const actual=raw(file,frame);
    const err=actual.reduce((sum,n,i)=>sum+Math.abs(n-expected[i]),0)/expected.length;
    pictureError.push(+err.toFixed(2));
    assert.ok(err<4,'Frame '+frame+' mean error '+err);
  }
  console.log({suffix,frames:m.nbFrames,durationMs:m.durationMs,hash:m.digest,correlation,pictureError});
}
