// Three plain videos. The selector receives only the verified imported
// windows, never the onset table used to generate the synthetic rushes.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {coastline,music} from './tide-art.mjs';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {withLayoutPage} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {asFormat,formats} from '../apps/motion-engine/src/studio/layout.js';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {scanSelects} from '../apps/motion-engine/src/studio/select-media.mjs';
import {candidates,suggest} from '../apps/motion-engine/src/studio/selects.js';
import {assemble} from '../apps/motion-engine/src/studio/rough-cut.js';

const t=project(),dir=resolve('output/studio'),base=join(dir,t.id);
t.name='TIDE · 风从海上来';
fs.mkdirSync(dir,{recursive:true});
await withLayoutPage(async page=>{
  await page.evaluate(coastline);
  for(const [k,name] of ['岬角灯塔','白帆','日落归港'].entries()){
    const temp=fs.mkdtempSync(join(dir,'.tide-'));
    const source=crypto.randomUUID()+'.mp4',movie=join(dir,source);
    const start=[30,75,120][k];
    try{
      for(let f=0;f<270;f++){
        const jpg=await page.evaluate(args=>window.coast(args),[k,(f-start)/30]);
        fs.writeFileSync(join(temp,f+'.jpg'),Buffer.from(jpg,'base64'));
      }
      execFileSync('ffmpeg',['-nostdin','-v','error','-n','-framerate','30','-i',join(temp,'%d.jpg'),
        '-f','s16le','-ar','48000','-ac','1','-i','-','-c:v','libx264','-preset','veryfast',
        '-crf','15','-pix_fmt','yuv420p','-c:a','aac',movie],{input:music(k,start),windowsHide:true});
    }finally{fs.rmSync(temp,{recursive:true,force:true});}
    const a=await prepareWindow(dir,{source,name,assetDigest:await sha256File(movie),
      startFrame:30,frameCount:240,audioStream:1});
    if(!k)appendAsset(t,a,0,240);
    else t.sequence.assets.push(a);
  }
});
const first=t.sequence.clips[0];
first.crop.portrait=[61,50];
first.cropPinned={portrait:true};
for(const [text,y,size,entrance] of [['T I D E',104,76,16],['风 从 海 上 来',157,29,24]]){
  t.shots[0].objects.push(layer('text',{text,label:text,y,size,entrance,color:'#fff3ce',
    layout:{portrait:{role:'title',dx:-110,dy:0,scale:90,manual:true}},
    span:{at:0,count:144},follow:first.id}));
}
const doc=openProject(t);
const start=performance.now();
const groups=await scanSelects(dir,t.sequence);
const order=suggest(candidates(t.sequence,groups));
const ms=Math.round(performance.now()-start);
doc.change(next=>{
  assemble(next,{groups,order,share:true});
  // Two authored positions across the whole source window for portrait
  // delivery. Never available to the selector or used to score selection.
  const sail=next.sequence.clips[1];
  const keys=[0,239].map(frame=>({frame,x:Math.round((114+(frame-45)*.6-42)*10000/320),
    y:1700,w:2800,h:6500}));
  sail.protect={size:[1280,720],regions:[{kind:'subject',from:0,count:240,keys}]};
  sail.camera={portrait:{region:1,zoom:100,smooth:6}};
});
const timeline=doc.getState().timeline;
fs.writeFileSync(base+'.motion.json',JSON.stringify(doc.serialize()),{flag:'wx'});
fs.writeFileSync(base+'-proposal.json',JSON.stringify({projectId:t.id,baseRevision:timeline.revision,
  assembly:[order[1],order[0],order[2]]}),{flag:'wx'});
console.log(base,{order,ms});
if(process.argv.includes('--render'))for(const mode of formats)
  await exportMovie(asFormat(timeline,mode),base+'-'+mode+'.mp4');
