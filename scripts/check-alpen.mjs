import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {dimensions} from '../apps/motion-engine/src/studio/sequence.js';
import {areasAt,cameraSummary} from '../apps/motion-engine/src/studio/regions.js';
import {asFormat,formats} from '../apps/motion-engine/src/studio/layout.js';
import {readLayout} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {readCuts} from '../apps/motion-engine/src/studio/cut-edit.mjs';

const base=process.argv[2]?.replace(/\.motion\.json$/,'');
if(!base)throw new Error('请传入 ALPEN 工程路径前缀');
const json=fs.readFileSync(base+'.motion.json');
const studio=openProject(JSON.parse(json)),scene=studio.getState().timeline,original=studio.undo().timeline;
const before=await readLayout(original),after=await readLayout(scene);
const c=scene.sequence.clips[0],detail=readCuts(scene,{clipId:c.id});
const fixed=before.issues.filter(i=>i.aspect==='portrait'&&i.code==='crop').reduce((n,i)=>n+i.count,0);
assert.ok(fixed>120&&!before.truncated&&!before.nextOffset);
assert.equal(after.total,0);assert.equal(after.truncated,false);
console.log({projectBytes:json.length,detailBytes:Buffer.byteLength(JSON.stringify(detail)),fixed,issues:after.total});
let audio;
for(const format of formats){
  const t=asFormat(scene,format),[w,h]=dimensions(t).map(v=>v/4);
  const file=base+'-'+format+'.mp4';
  const opts={windowsHide:true,maxBuffer:48*1024*1024};
  const ff=args=>execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,...args,'-'],opts);
  const streams=JSON.parse(execFileSync('ffprobe',['-v','error','-of','json','-show_streams',file],opts)).streams;
  const [v,a]=streams;
  assert.deepEqual([v.width,v.height,+v.nb_frames,v.avg_frame_rate,+v.duration,a.codec_name],[w*4,h*4,210,'30/1',7,'aac']);
  const sound=ff(['-map','0:a:0','-f','s16le']);
  assert.ok(sound.some(n=>n>10));
  if(audio)assert.ok(audio.equals(sound));
  audio=sound;
  const pixels=ff(['-vf','scale='+w+':'+h,'-pix_fmt','rgb24','-f','rawvideo']);
  assert.equal(pixels.length,w*h*3*210);
  // The only saturated red in this illustration is the cabin. Check its
  // actual decoded pixels against the projected mark in every frame.
  let worst=0,minRed=Infinity,drift=0;
  for(let f=0;f<210;f++){
    const {box}=areasAt(t,f)[0];
    let hits=0,count=0,sx=0;
    for(let j=0;j<w*h;j++){
      const offset=(f*w*h+j)*3,r=pixels[offset],g=pixels[offset+1],b=pixels[offset+2];
      if(r<160||r-g<100||r-b<100)continue;
      const x=(j%w+.5)*4,y=(Math.floor(j/w)+.5)*4;
      count++;sx+=x;
      if(x>=box.left&&x<=box.right&&y>=box.top&&y<=box.bottom)hits++;
    }
    assert.ok(count>95,format+' frame '+f+' · missing cabin');
    const centre=(box.left+box.right)/2;
    drift=Math.max(drift,Math.abs(centre-sx/count)/(box.right-box.left));
    minRed=Math.min(minRed,count);worst=Math.max(worst,1-hits/count);
  }
  assert.ok(worst<.01&&drift<.12);
  const stats=cameraSummary(c,format);
  const raw=cameraSummary({...c,camera:{[format]:{...c.camera[format],smooth:4}}},format);
  assert.ok(stats.lost===0&&stats.accelPx<raw.accelPx);
  console.log({format,frames:210,minRed,worstOutsidePercent:+(worst*100).toFixed(2),...stats,shortFilterAccel:raw.accelPx});
}
