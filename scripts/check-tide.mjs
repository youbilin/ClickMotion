import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {studioTool} from '../apps/motion-engine/src/studio/studio-tools.mjs';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {assetFor,framing,pictures} from '../apps/motion-engine/src/studio/sequence.js';
import {cameraPath} from '../apps/motion-engine/src/studio/regions.js';
import {verifySequence} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {scanSelects} from '../apps/motion-engine/src/studio/select-media.mjs';
import {candidates,suggest} from '../apps/motion-engine/src/studio/selects.js';
import {probeMedia} from '../apps/motion-engine/src/media/inspect-media.mjs';

const base=resolve(process.argv[2]),assetPath=base+'.motion.json',dir=dirname(base);
const doc=JSON.parse(fs.readFileSync(assetPath)),t=doc.timeline,s=t.sequence;
const studio=openProject(doc),original=studio.undo().timeline;
const groups=await scanSelects(dir,original.sequence);
assert.deepEqual(groups,s.selects.groups);
assert.ok(groups.every(g=>g.items[0].motion>0));
const selected=suggest(candidates(original.sequence,groups));
const clips=pictures(s),meta=await verifySequence(dir,s);
assert.equal(clips.length,3);
assert.equal(s.sounds.length,3);
const starts=clips.map(c=>c.from+assetFor(s,c).ref.startFrame);
const references=[30,75,120]; // fixed before running selection
const hits=starts.filter((f,i)=>f===references[i]).length;
const adjusted=s.selects.order.filter((id,i)=>id!==selected[i]).length;
assert.equal(hits,3);
assert.equal(adjusted,0);
const read=offset=>studioTool({assetPath,action:'studio-read',view:'selects',offset},assetPath);
const first=read(0),second=read(first.nextOffset);
assert.equal(first.items.length+second.items.length,9);
const proposal=JSON.parse(fs.readFileSync(base+'-proposal.json'));
const result=studioTool({assetPath,action:'studio-propose',proposal},assetPath);
assert.equal(result.applied,false);assert.equal(result.frames,450);
console.log({starts,hits,adjusted,projectBytes:fs.statSync(assetPath).size,
  queryBytes:[first,second].map(p=>Buffer.byteLength(JSON.stringify(p)))});

const decode=(file,args)=>execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,...args,'-'],
  {windowsHide:true,maxBuffer:32*1024*1024});
const pcm=file=>decode(file,['-map','0:a:0','-ar','48000','-ac','1','-f','s16le']);
const gray=(file,filter)=>decode(file,['-vf',filter,'-pix_fmt','gray','-f','rawvideo']);
let previous;
for(const [aspect,w,h] of [['landscape',1280,720],['portrait',720,1280]]){
  const file=base+'-'+aspect+'.mp4',movie=await probeMedia(file);
  assert.deepEqual([movie.width,movie.height,movie.nbFrames,movie.fps,movie.videoEndMs],[w,h,450,30,15000]);
  const audio=pcm(file);
  if(previous)assert.ok(previous.equals(audio));
  previous=audio;
  const scale='scale='+w/10+':'+h/10,frame=w*h/100;
  const output=gray(file,scale);
  assert.equal(output.length,frame*450);
  let maxError=0,minCorrelation=1;
  for(const [i,c] of clips.entries()){
    const a=assetFor(s,c),m=meta(a),start=starts[i];
    const {x,y,sw,sh}=framing(m.width,m.height,w,h,c.crop[aspect]);
    const path=cameraPath(c,aspect);
    const video=gray(m.filePath,path?'scale=320:180':'scale='+sw+':'+sh+',crop='+w+':'+h+':'+x+':'+y+','+scale);
    // Compare the lower half of every frame outside the editable title.
    for(let f=0;f<c.count;f++){
      let diff=0;
      if(path){
        const {x,y,sw,sh}=path[f];
        const mast=(114+f*.6)*sw/320-x;
        assert.ok(mast-42*sw/320>=0&&mast+47*sw/320<=w,'sail outside portrait crop');
        for(let p=frame/2;p<frame;p++){
          const u=Math.floor(((p%(w/10))*10+5+x)*320/sw);
          const v=Math.floor((Math.floor(p/(w/10))*10+5+y)*180/sh);
          diff+=Math.abs(output[(f+c.at)*frame+p]-video[(f+start)*320*180+v*320+u]);
        }
      }else for(let p=frame/2;p<frame;p++)diff+=Math.abs(output[(f+c.at)*frame+p]-video[(f+start)*frame+p]);
      maxError=Math.max(maxError,2*diff/frame);
    }
    const source=pcm(join(dir,a.source));
    let ab=0,aa=0,bb=0;
    for(let j=0;j<c.count*1600;j++){
      const a=source.readInt16LE(2*(start*1600+j)),b=audio.readInt16LE(2*(c.at*1600+j));
      aa+=a*a;bb+=b*b;ab+=a*b;
    }
    minCorrelation=Math.min(minCorrelation,ab/Math.sqrt(aa*bb));
  }
  console.log({aspect,maxError,minCorrelation});
  assert.ok(maxError<5&&minCorrelation>.98);
}
