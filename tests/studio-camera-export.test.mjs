import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {project} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {areasAt} from '../apps/motion-engine/src/studio/regions.js';
import {prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {ff} from './phone-fixture.mjs';

test('Subpixel camera export uses the same frame as preview after an in-point, repeated trim and cut',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'view-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const source=crypto.randomUUID()+'.mp4',file=join(dir,source);
  const input=Buffer.alloc(110*320*180);
  for(let i=0;i<110;i++)for(let y=66;y<102;y++){
    const start=(180*i+y)*320+32+2*i;
    input.fill(255,start,start+32);
  }
  ff(['-f','rawvideo','-pixel_format','gray','-video_size','320x180','-framerate','30','-i','-',
    '-pix_fmt','yuv420p','-c:v','libx264',file],input);
  const a=await prepareWindow(dir,{source,assetDigest:await sha256File(file),name:'bar',startFrame:4,frameCount:100,audioStream:'mute'});
  const scene=project();
  for(const [from,count] of [[7,85],[20,24]]){
    appendAsset(scene,a,from,count);
    scene.sequence.clips.at(-1).protect={size:a.size,regions:[{kind:'subject',from:0,count:100,
      keys:[0,99].map(frame=>({frame,x:Math.round((40+frame*2)*10000/320),y:3667,w:1000,h:2000}))}]};
    scene.sequence.clips.at(-1).camera={portrait:{region:1,zoom:135,smooth:9}};
  }
  scene.sequence.aspect='portrait';
  const out=join(dir,'out.mp4');
  await exportMovie(scene,out);
  const frames=ff(['-i',out,'-vf','scale=360:640','-f','rawvideo','-pix_fmt','gray','-']);
  assert.equal(frames.length,360*640*109);
  for(let f=0;f<109;f++){
    const {box}=areasAt(scene,f)[0];
    let l=360,t=640,r=0,b=0;
    for(let i=0;i<360*640;i++)if(frames[f*360*640+i]>127){
      const x=i%360,y=Math.floor(i/360);
      l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x+1);b=Math.max(b,y+1);
    }
    for(const [k,v] of Object.entries({left:l,top:t,right:r,bottom:b})){
      assert.ok(Math.abs(v*2-box[k])<5,`frame ${f} ${k} decoded ${v*2}, expected ${box[k]}`);
    }
  }
});
