import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {dirname,join} from 'node:path';
import {dimensions,framing} from '../apps/motion-engine/src/studio/sequence.js';
import {areasAt} from '../apps/motion-engine/src/studio/regions.js';
import {asFormat,formats} from '../apps/motion-engine/src/studio/layout.js';
import {readLayout} from '../apps/motion-engine/src/studio/layout-brief.mjs';

const base=process.argv[2]?.replace(/\.motion\.json$/,'');
if(!base)throw new Error('请传入 PELAGIA 工程路径前缀');
const json=fs.readFileSync(base+'.motion.json');
const studio=openProject(JSON.parse(json)),scene=studio.getState().timeline,original=studio.undo().timeline;
const before=await readLayout(original),after=await readLayout(scene);
assert.equal(before.total,4);assert.equal(after.total,0);assert.equal(after.truncated,false);
console.log({projectBytes:json.length,reportBytes:Buffer.byteLength(JSON.stringify(after)),before:before.total,after:after.total});
let audio;
for(const format of formats){
  const t=asFormat(scene,format),[w,h]=dimensions(t).map(v=>v/4);
  const file=base+'-'+format+'.mp4';
  const opts={windowsHide:true,maxBuffer:48*1024*1024};
  const ff=args=>execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,...args,'-'],opts);
  const streams=JSON.parse(execFileSync('ffprobe',['-v','error','-of','json','-show_streams',file],opts)).streams;
  const [v,a]=streams;
  assert.deepEqual([v.width,v.height,+v.nb_frames,v.avg_frame_rate,+v.duration,a.codec_name],[w*4,h*4,180,'30/1',6,'aac']);
  const sound=ff(['-map','0:a:0','-f','s16le']);
  assert.ok(sound.some(n=>n>10));
  if(audio)assert.ok(audio.equals(sound));
  audio=sound;
  const pixels=ff(['-vf','scale='+w+':'+h,'-pix_fmt','rgb24','-f','rawvideo']);
  assert.equal(pixels.length,w*h*3*180);
  // Compare with the same decoded picture without graphics. The bell and
  // particles also have white highlights, so color alone cannot isolate text.
  const raw=t.sequence.assets[0];
  const background=Buffer.concat(t.sequence.clips.map(clip=>{
    const {sw,sh,x,y}=framing(...raw.size,4*w,4*h,clip.crop[format]);
    const filter='trim=start_frame='+clip.from+':end_frame='+(clip.from+clip.count)+
      ',scale='+sw+':'+sh+',crop='+4*w+':'+4*h+':'+x+':'+y+',scale='+w+':'+h;
    return execFileSync('ffmpeg',['-nostdin','-v','error','-i',join(dirname(base),raw.source),'-vf',filter,
      '-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-'],opts);
  }));
  assert.equal(background.length,pixels.length);
  const heights=[new Set(),new Set(),new Set()];
  let minOrange=Infinity,worst=0;
  for(let f=0;f<180;f++){
    const {box}=areasAt(t,f)[0];
    let hits=0,count=0,letters=0;
    for(let j=0;j<w*h;j++){
      const offset=(f*w*h+j)*3,r=pixels[offset],g=pixels[offset+1],b=pixels[offset+2];
      const x=j%w,y=Math.floor(j/w);
      if(r>207&&r-b>75&&g>84){
        count++;
        if(x*4>=box.left-4&&x*4<=box.right&&y*4>=box.top-4&&y*4<=box.bottom)hits++;
      }
      if(y>h*.3&&Math.min(r,g,b)>172&&b-background[offset+2]>68){
        letters++;
        if(x*4>=box.left&&x*4<=box.right&&y*4>=box.top&&y*4<=box.bottom)
          throw new Error(format+' frame '+f+' · 字幕进入标记区');
        heights[Math.floor(f/60)].add(y);
      }
    }
    assert.ok(letters>20&&count>450,format+' frame '+f+' · missing subject or subtitle');
    minOrange=Math.min(minOrange,hits);
    worst=Math.max(worst,1-hits/count);
  }
  const bands=heights.map(rows=>[Math.min(...rows)*4,Math.max(...rows)*4]);
  assert.ok(worst<.04);
  assert.ok(bands[0][0]>h*4*.74&&bands[1][1]<h*4*.55&&bands[2][0]>h*4*.74);
  console.log({format,frames:180,minOrange,worstOutsidePercent:+(worst*100).toFixed(2),bands});
}
console.log('两版解码音频一致。');
