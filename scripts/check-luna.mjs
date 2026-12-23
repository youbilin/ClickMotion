import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {studioTool} from '../apps/motion-engine/src/studio/studio-tools.mjs';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {duration,pictures,sourcesAt} from '../apps/motion-engine/src/studio/sequence.js';
import {makeDraft,quiet,splitLines,endOf} from '../apps/motion-engine/src/studio/dialogue.js';
import {dialogueMedia} from '../apps/motion-engine/src/studio/dialogue-media.mjs';
import {probeMedia} from '../apps/motion-engine/src/media/inspect-media.mjs';

const base=resolve(process.argv[2]),assetPath=base+'.motion.json',dir=dirname(base);
const read=f=>JSON.parse(fs.readFileSync(f));
const {timeline:t}=openProject(read(assetPath)).getState(),s=t.sequence;
const [a,music]=s.assets,source=join(dir,a.source);
const text=fs.readFileSync(base+'.srt','utf8');
const {lines,activity,durationMs}=await dialogueMedia(dir,s,{asset:a.id,text});
const d=makeDraft(a,lines,activity,durationMs);
const query=studioTool({assetPath,action:'studio-read',view:'dialogue'},assetPath);
assert.equal(query.items.length,2);
assert.ok(!JSON.stringify(query).includes(lines[2].text));
console.log({queryBytes:Buffer.byteLength(JSON.stringify(query)),projectBytes:fs.statSync(assetPath).size});
const decode=(file,args)=>execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,...args,'-'],
  {windowsHide:true,maxBuffer:32*1024*1024});
const samples=(file,stream)=>decode(file,['-map','0:'+stream,'-ar','48000','-ac','1','-f','s16le']);
const gray=file=>decode(file,['-vf','scale=128:72','-pix_fmt','gray','-f','rawvideo']);
const voice=samples(source,1),score=samples(source,2),frames=gray(source),pixels=128*72;
const ids=read(base+'-versions.json');
assert.equal(new Set(ids).size,2);
for(const [i,id] of ids.entries()){
  const file=join(dir,id+'.mp4'),doc=openProject(read(join(dir,id+'.motion.json')));
  const version=doc.getState().timeline,seq=version.sequence,n=300*(i+1);
  assert.equal(duration(version),n);
  assert.equal(duration(doc.undo().timeline),840);
  assert.deepEqual(doc.redo().timeline.sequence,seq);
  const movie=await probeMedia(file);
  assert.deepEqual([movie.width,movie.height,movie.nbFrames,movie.fps,movie.videoEndMs],[1280,720,n,30,1000*n/30]);
  const out=gray(file),audio=samples(file,1);
  assert.equal(out.length,n*pixels);
  assert.ok(audio.length>=n*3200);
  const adjusted=seq.clips.filter((p,iClip)=>{
    const plan=d.versions[i][iClip];
    return !plan||p.from!==plan.from||p.count!==plan.count;
  }).length;
  assert.equal(d.versions[i].length,seq.clips.length);
  assert.equal(adjusted,0);
  const split=splitLines(lines,seq.clips).length;
  assert.equal(split,0);
  assert.equal(seq.sounds.filter(c=>c.independent).length,1);
  let maxError=0;
  // The source art changes every seven seconds. Two stray frames from
  // the preceding chapter at an otherwise quiet cut would be a flash.
  for(const c of seq.clips)assert.equal(Math.floor(c.from/210),Math.floor((endOf(c)-1)/210));
  for(let f=0;f<n;f++){
    const [v,sync,bed]=sourcesAt(seq,f);
    assert.equal(v.sourceFrame,sync.sourceFrame);
    assert.equal(bed.asset.id,music.id);
    assert.equal(bed.sourceFrame,f);
    let error=0;
    for(let p=0;p<pixels;p++)error+=Math.abs(frames[v.sourceFrame*pixels+p]-out[f*pixels+p]);
    maxError=Math.max(maxError,error/pixels);
  }
  assert.ok(maxError<3);
  const sound=[];
  for(const c of pictures(seq)){
    assert.ok(quiet(activity,c.from)&&quiet(activity,endOf(c)));
    // Compare decoded AAC with the original dialogue + absolute music
    // around each predicted offset. Sweep +/- two frames at 1 ms resolution.
    let peak=-Infinity,lagMs;
    for(let ms=-66;ms<=66;ms++){
      let aa=0,bb=0,ab=0;
      for(let j=3200;j<c.count*1600-3200;j+=10){
        const k=c.at*1600+j;
        const a=.8*voice.readInt16LE(2*(c.from*1600+j))+.18*score.readInt16LE(2*k);
        const b=audio.readInt16LE(2*(k+ms*48));
        aa+=a*a;bb+=b*b;ab+=a*b;
      }
      const r=ab/Math.sqrt(aa*bb);
      if(r>peak){peak=r;lagMs=ms;}
    }
    assert.ok(peak>.98&&lagMs===0);
    sound.push({from:c.from,count:c.count,peak,lagMs});
  }
  const covered=lines.filter(l=>seq.clips.some(p=>p.from<=l.from&&endOf(p)>=endOf(l))).length;
  console.log({frames:n,covered,split,adjusted,maxError,sound});
}
