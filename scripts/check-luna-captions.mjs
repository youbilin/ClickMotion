import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {captionRows,captionSrt} from '../apps/motion-engine/src/studio/captions.js';
import {studioTool} from '../apps/motion-engine/src/studio/studio-tools.mjs';
import {readLayout} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {dimensions,pictures} from '../apps/motion-engine/src/studio/sequence.js';
import {probeMedia} from '../apps/motion-engine/src/media/inspect-media.mjs';

const base=resolve(process.argv[2]),file=base+'.motion.json';
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const studio=openProject(read(file)),t=studio.getState().timeline,s=t.sequence;
const tool=args=>studioTool({assetPath:file,...args},file);
const query=tool({action:'studio-read',view:'captions'});
assert.deepEqual(query.items.map(i=>i.id),[1,2]);
assert.equal(tool({action:'studio-read',view:'dialogue'}).error,'DIALOGUE_NOT_SHARED');
const review=tool({action:'studio-propose',proposal:read(base+'-proposal.json')});
assert.equal(review.applied,false);
assert.equal(review.diff.length,2);
const layout=await readLayout(t);
assert.equal(layout.ok,true);
assert.equal(layout.total,0);
assert.equal(studio.undo().timeline.sequence.captions,undefined);
assert.deepEqual(studio.redo().timeline.sequence,s);
const rows=captionRows(s);
assert.equal(fs.readFileSync(base+'.srt','utf8'),captionSrt(s));
assert.equal(rows.length,8);
assert.equal(rows.filter(r=>r.cutIn||r.cutOut).length,0);
assert.equal(rows.filter(r=>r.text!==r.original).length,1);
assert.equal(rows.at(-1).text,'让月光送我回家。');
const cuts=pictures(s);
for(const [i,row] of rows.entries()){
  const c=cuts[Math.floor(i/2)],line=s.dialogue.lines[i];
  const delta=(c.at-c.from)*1000/30;
  assert.deepEqual(row.ms,[line.startMs,line.endMs].map(v=>Math.round(v+delta)));
}
console.log({bytes:Buffer.byteLength(JSON.stringify(query)),issues:layout.total,lines:rows.length});
const decode=(f,args)=>execFileSync('ffmpeg',['-nostdin','-v','error','-i',f,...args,'-'],
  {windowsHide:true,maxBuffer:32*1024*1024});
let audio;
for(const mode of ['landscape','portrait']){
  const movie=base+'-'+mode+'.mp4',data=await probeMedia(movie);
  const [w,h]=dimensions({aspect:mode});
  assert.deepEqual([data.width,data.height,data.nbFrames,data.videoEndMs],[w,h,600,20000]);
  const pcm=decode(movie,['-map','0:a','-f','s16le']);
  assert.ok(pcm.length>=600*1600*2);
  if(audio)assert.ok(audio.equals(pcm));
  audio=pcm;
  // The LUNA lake is dark. Count bright strokes in the center of the
  // caption band in every decoded frame, independently of the renderer.
  const area=420*52,y=mode==='landscape'?564:980;
  const pixels=decode(movie,['-vf','crop=420:52:(iw-420)/2:'+y,'-pix_fmt','gray','-f','rawvideo']);
  assert.equal(pixels.length,600*area);
  let visible=0,maxBlank=0,minInk=Infinity;
  for(let f=0;f<600;f++){
    let n=0;
    for(let p=f*area;p<(f+1)*area;p++)if(pixels[p]>235)n++;
    const ms=(f+.5)*1000/30,expected=rows.some(r=>ms>=r.ms[0]&&ms<r.ms[1]);
    assert.equal(n>250,expected,mode+' @ '+f+' pixels='+n);
    if(expected){visible++;minInk=Math.min(minInk,n);}
    else maxBlank=Math.max(maxBlank,n);
  }
  console.log({mode,visible,maxBlank,minInk});
}
