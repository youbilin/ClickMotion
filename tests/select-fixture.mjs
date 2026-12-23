import {join} from 'node:path';
import {project} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {ff} from './phone-fixture.mjs';

export async function selectionFixture(dir){
  const t=project();
  for(const [i,offset] of [30,75,120].entries()){
    const source=crypto.randomUUID()+'.mp4',file=join(dir,source);
    const data=Buffer.alloc(96*54*270,30);
    for(let f=offset;f<offset+150;f++){
      const start=96*54*f+(f%5)*96*6;
      data.fill(210,start,start+96*30);
    }
    ff(['-f','rawvideo','-pixel_format','gray','-video_size','96x54','-framerate','30','-i','-',
      '-f','lavfi','-i','sine=f='+(330+i*110)+':r=48000:d=9',
      '-af',"volume=0:enable='not(between(t,"+offset/30+","+(offset/30+5)+"))'",
      '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file],data);
    const asset=await prepareWindow(dir,{source,assetDigest:await sha256File(file),name:'source '+i,
      startFrame:30,frameCount:240,audioStream:i===2?'mute':1});
    if(i===0)appendAsset(t,asset,0,240);
    else t.sequence.assets.push(asset);
  }
  return t;
}
