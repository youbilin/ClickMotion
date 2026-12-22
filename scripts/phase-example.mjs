// Make an original two-sided electronic record sleeve from three data-only
// components. No downloaded media or AI service is needed.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {project,layer,motionLayer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {installMotion} from '../apps/motion-engine/src/studio/motion.js';
import {builtins,titleCard} from '../apps/motion-engine/src/studio/motion-presets.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {reviewChanges} from '../apps/motion-engine/src/studio/proposals.js';
import {music} from './coast.mjs';

const scene=project(),dir=resolve('output/studio'),base=join(dir,scene.id);
fs.mkdirSync(dir,{recursive:true});
console.log(base);
scene.name='PHASE · 相位与回声';
scene.background='#0b0c19';
const source=crypto.randomUUID()+'.mp4',target=join(dir,source);
const plate=base+'.ppm';
function sleeve(){
  const pixels=Buffer.alloc(1280*720*3);
  let seed=435;
  for(let y=0;y<720;y++)for(let x=0;x<1280;x++){
    const dx=x-883,dy=y-360;
    const glow=Math.exp(-(dx*dx+dy*dy)/82000);
    const grid=x%32===0&&y%32===0?32:0;
    seed=seed*16807%2147483647;
    const v=grid+seed/2147483647*8;
    pixels.set([10+v+glow*42,10+v+glow*12,21+v+glow*22],3*(y*1280+x));
  }
  return Buffer.concat([Buffer.from('P6\n1280 720\n255\n'),pixels]);
}
fs.writeFileSync(plate,sleeve(),{flag:'wx'});
try{
  execFileSync('ffmpeg',['-v','error','-n','-loop','1','-framerate','30','-i',plate,
    '-f','s16le','-ar','48000','-ac','1','-i','-','-vf',"hflip=enable='gte(t,6)'",
    '-af','afade=t=out:st=11.35:d=0.65','-t','12','-c:v','libx264','-pix_fmt','yuv420p',
    '-crf','16','-preset','veryfast','-c:a','aac',target],{input:music(1),windowsHide:true});
}finally{fs.unlinkSync(plate);}
const asset=await prepareWindow(dir,{source,name:'相位 · 底片与配乐',assetDigest:await sha256File(target),
  startFrame:0,frameCount:360,audioStream:1});
for(const start of [0,180])appendAsset(scene,asset,start,180,false);
scene.sequence.sounds.push({id:crypto.randomUUID(),asset:asset.id,at:0,from:0,count:360,gain:80});
for(const d of builtins())installMotion(scene,d);
const objects=scene.shots[0].objects;
for(const [text,x,y,size,color] of [
  ['C M    /    S O U N D    S T U D I E S',220,62,16,'#c2c3d1'],
  ['33 ⅓    •    STEREO',1104,62,17,'#c2c3d1'],
  ['+',88,650,29,'#9396b0'],['+',1192,650,29,'#9396b0'],
  ['A N A L O G     S E R I E S       —       0 8',640,650,15,'#9396b0']
])objects.push(layer('text',{text,x,y,size,color}));
function place(side,id,label,x,y,size,params){
  const o=motionLayer(scene,id,{label,x,y,size,params,span:{at:side*180,count:180},follow:scene.sequence.clips[side].id});
  objects.push(o);
  return o.id;
}
place(0,'phase','A · 相位线圈',887,360,96,{});
place(0,'meter','A · 节拍标尺',318,495,60,{tone:'#ff795c'});
const first=place(0,'liner','A · 唱片题签',318,320,112,{});
place(1,'phase','B · 回声线圈',393,360,96,{tilt:-138,ink:'#61d4ff',light:'#cdfff3'});
place(1,'meter','B · 节拍标尺',962,495,60,{tone:'#78e2ef'});
place(1,'liner','B · 唱片题签',962,320,112,{title:'Echo',subtitle:'回 声    /    双 声 道',code:'B   02',accent:'#a0dcff'});
scene.sequence.focus=first;
const studio=openProject(scene);
const request={projectId:scene.id,baseRevision:1,changes:[{objectId:first,patch:{$title:'Pulse',$accent:'#ff997a'}}]};
for(const [suffix,data] of [['.motion.json',studio.serialize()],['-pulse.json',request],['-v2.component.json',titleCard(2)]])
  fs.writeFileSync(base+suffix,JSON.stringify(data),{flag:'wx'});
console.log('title',first);
if(process.argv.includes('--render')){
  for(const [variant,t] of [['phase',scene],['pulse',reviewChanges(studio,request).preview]]){
    const stats={};
    console.time(variant);
    await exportMovie(t,base+'-'+variant+'.mp4',undefined,stats);
    console.timeEnd(variant);
    console.log(stats);
  }
}
