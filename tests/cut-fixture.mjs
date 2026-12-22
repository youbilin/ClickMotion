import fs from 'node:fs';
import {join} from 'node:path';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {project,openProject,layer} from '../apps/motion-engine/src/studio/scene.js';
import {prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {ff} from './phone-fixture.mjs';

export async function fixture(dir){
  const t=project();
  for(const [i,name] of ['red','blue'].entries()){
    const source=crypto.randomUUID()+'.mp4',file=join(dir,source);
    ff(['-f','lavfi','-i','color='+name+':s=320x180:r=30:d=3','-f','lavfi','-i',
      'sine=f='+(i?440:880)+':r=48000:d=3','-c:v','libx264','-c:a','aac',file]);
    const a=await prepareWindow(dir,{source,assetDigest:await sha256File(file),name,startFrame:0,frameCount:90,audioStream:1});
    appendAsset(t,a,0,30);
  }
  const s=t.sequence;
  for(const a of s.assets)appendAsset(t,a,0,30);
  Object.assign(s.sounds[3],{at:99,count:21,locked:true});
  t.shots[0].objects.push(layer('text',{span:{at:99,count:20},locked:true}));
  s.focus=s.clips[2].id;
  const data=openProject(t).serialize();
  const assetPath=join(dir,t.id+'.motion.json');
  fs.writeFileSync(assetPath,JSON.stringify(data));
  const proposal={projectId:t.id,baseRevision:1,cut:{clipId:s.focus,assetId:s.assets[1].id,from:1,count:30}};
  return {data,assetPath,proposal};
}
