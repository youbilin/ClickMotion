import fs from 'node:fs';
import {dirname,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {areasAt,dimensions,regionAt} from '../apps/motion-engine/src/studio/regions.js';
import {asFormat,formats} from '../apps/motion-engine/src/studio/layout.js';
import {readCuts} from '../apps/motion-engine/src/studio/cut-edit.mjs';
import {readLayout} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {mark,pose,frames,decode,passes} from './relay-track.mjs';

const base=process.argv[2]?.replace(/\.motion\.json$/,'');
if(!base)throw new Error('请传入 RELAY 工程路径前缀');
const json=fs.readFileSync(base+'.motion.json');
const studio=openProject(JSON.parse(json)),scene=studio.getState().timeline;
const stopped=studio.undo().timeline,initial=studio.undo().timeline;
const c=scene.sequence.clips[0],a=scene.sequence.assets[0];
const region=t=>t.sequence.clips[0].protect.regions[0];
const {first,anchor,fixed,ms}=passes(join(dirname(base),a.media));
assert.deepEqual(first.region,region(initial));
assert.deepEqual(fixed.region,region(stopped));
assert.equal(first.region.stop,20);
assert.equal(fixed.region.stop,20);
assert.deepEqual([fixed.back,fixed.forward],[4,12]);
assert.deepEqual(fixed.region.keys.filter(k=>!fixed.region.auto.includes(k.frame)),[mark(0),mark(60)]);
assert.deepEqual(region(scene).gaps,[{from:21,count:19,reason:'lost'}]);
assert.equal(region(scene).stop,undefined);
const report=await readLayout(scene,{objectId:c.id});
assert.deepEqual(report.issues.map(i=>[i.code,i.at,i.count,i.reason]),formats.map(()=>['track',21,19,'lost']));
const detail=readCuts(scene,{clipId:c.id});
assert.deepEqual(detail.clips[0].tracking,[{region:1,manual:2,auto:20,review:19}]);

// Do not use interpolation behind the column as proof of a correct match.
// Score only frames where the entire nominal jersey box clears the pillar.
const visible=f=>pose(f).x+9<=85||pose(f).x-5>=113;
function score(r){
  let tested=0,bad=0;
  for(let f=0;f<frames;f++){
    if(!visible(f))continue;
    const a=mark(f),b=regionAt(r,f);
    const area=(p,q,k,d)=>Math.max(0,Math.min(p[k]+p[d],q[k]+q[d])-Math.max(p[k],q[k]));
    const shared=area(a,b,'x','w')*area(a,b,'y','h');
    if(shared/(a.w*a.h+b.w*b.h-shared)<.5)bad++;
    tested++;
  }
  return {tested,bad};
}
const before=score(first.region),one=score(anchor),after=score(fixed.region);
assert.ok(before.bad>one.bad&&one.bad>40&&after.bad===0);
console.log({projectBytes:json.length,detailBytes:Buffer.byteLength(JSON.stringify(detail)),before,one,after,
  repairMsExcludingDecode:+ms.toFixed(2),...detail.clips[0].tracking[0]});
let sound;
for(const mode of formats){
  const t=asFormat(scene,mode),[w,h]=dimensions(t).map(n=>n/4);
  const file=base+'-'+mode+'.mp4',options={windowsHide:true};
  const [v,a]=JSON.parse(execFileSync('ffprobe',['-v','error','-of','json','-show_streams',file],options)).streams;
  assert.deepEqual([v.width,v.height,+v.nb_frames,v.avg_frame_rate,+v.duration,a.codec_name],[w*4,h*4,frames,'30/1',4,'aac']);
  const pcm=execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,'-map','0:a:0','-f','s16le','-'],options);
  assert.ok(pcm.some(b=>b>10));
  if(sound)assert.ok(sound.equals(pcm));
  sound=pcm;
  const pixels=decode(file,w,h);
  assert.equal(pixels.length,frames*w*h*4);
  let minRed=Infinity,checked=0;
  for(let f=0;f<frames;f++){
    if(!visible(f))continue;
    const {box}=areasAt(t,f)[0];
    let red=0;
    for(let j=0;j<w*h;j++){
      const x=(j%w+.5)*4,y=(Math.floor(j/w)+.5)*4;
      if(x<box.left||x>box.right||y<box.top||y>box.bottom)continue;
      const k=4*(f*w*h+j);
      if(pixels[k]>160&&pixels[k]-pixels[k+1]>110&&pixels[k]-pixels[k+2]>110)red++;
    }
    assert.ok(red>12,mode+' · missing red jersey at '+f);
    minRed=Math.min(minRed,red);checked++;
  }
  const stats=detail.clips[0].camera[mode];
  assert.equal(stats.lost,0);
  console.log({mode,frames,checked,minRed,...stats});
}
