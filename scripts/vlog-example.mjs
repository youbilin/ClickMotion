import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {plate,music} from './coast.mjs';
import {launchBrowser} from '../apps/motion-engine/src/render/browser.mjs';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {prepareWindow,traceFrame} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';

const dir=path.resolve('output/studio');
fs.mkdirSync(dir,{recursive:true});
const scene=project(),base=path.join(dir,scene.id);
scene.name='沿海慢车 · 三十秒旅行';
const tmp=fs.mkdtempSync(path.join(dir,'.coast-'));
let browser;
try{
  browser=await launchBrowser({headlessShell:true}).catch(()=>launchBrowser());
  const page=await browser.newPage();
  for(const [shot,name] of ['海边列车','扬帆出港','灯塔日落'].entries()){
    const source=crypto.randomUUID()+'.mp4',target=path.join(dir,source);
    for(let f=0;f<360;f++){
      const data=await page.evaluate(plate,[shot,f]);
      fs.writeFileSync(path.join(tmp,f+'.jpg'),Buffer.from(data,'base64'));
    }
    execFileSync('ffmpeg',['-v','error','-n','-framerate','30','-i',path.join(tmp,'%d.jpg'),
      '-f','s16le','-ar','48000','-ac','1','-i','-','-c:v','libx264','-pix_fmt','yuv420p',
      '-crf','16','-preset','veryfast','-c:a','aac','-b:a','160k',target],{input:music(shot),windowsHide:true});
    const asset=await prepareWindow(dir,{source,name,assetDigest:await sha256File(target),startFrame:0,frameCount:360,audioStream:1});
    appendAsset(scene,asset,30,300);
    console.log(name,source);
  }
}finally{
  await browser?.close();
  fs.rmSync(tmp,{recursive:true,force:true});
}
const s=scene.sequence;
s.focus=s.clips[0].id;
s.clips[0].crop.portrait=[58,50];
s.clips[2].crop.portrait=[55,50];
const objects=scene.shots[0].objects;
for(const [i,text] of ['沿海慢车','风从海上来','灯亮以后'].entries()){
  const start=i*300;
  objects.push(
    layer('text',{label:'章节 '+(i+1),text,y:143,size:74,span:{at:start,count:135},entrance:20}),
    layer('text',{text:['向海的列车，开得很慢。','风把白帆吹向了远方。','最后一班船，追上了灯光。'][i],
      label:'字幕 '+(i+1),y:620,size:34,span:{at:start+108,count:160},entrance:12}),
    layer('circle',{label:'行程光点 '+(i+1),size:7,color:'#ffe397',span:{at:start,count:135},
      keys:[{frame:start,x:488,y:205},{frame:start+134,x:792,y:205}]}));
}
const studio=openProject(scene);
studio.change(t=>{
  const sounds=t.sequence.sounds;
  sounds[0].count+=15;
  Object.assign(sounds[2],{at:585,from:15,count:315});
});
const doc=studio.serialize();
fs.writeFileSync(base+'.motion.json',JSON.stringify(doc),{flag:'wx'});
console.log(base);
for(const f of [299,300,585,600]){
  console.log(f,await traceFrame(dir,doc.timeline,f));
}
if(process.argv.includes('--render')){
  for(const aspect of ['landscape','portrait']){
    const t=structuredClone(doc.timeline);
    t.sequence.aspect=aspect;
    console.time(aspect);
    await exportMovie(t,base+'-'+aspect+'.mp4');
    console.timeEnd(aspect);
  }
}
