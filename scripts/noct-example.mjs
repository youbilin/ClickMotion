import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {cameraGlb} from '../apps/motion-engine/scripts/camera.mjs';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {importGlb} from '../apps/motion-engine/src/studio/model-file.mjs';
import {modelProps} from '../apps/motion-engine/src/studio/model.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {reviewChanges} from '../apps/motion-engine/src/studio/proposals.js';
import {launchBrowser} from '../apps/motion-engine/src/render/browser.mjs';
import {music} from './coast.mjs';

const dir=resolve('output/studio');
fs.mkdirSync(dir,{recursive:true});
const scene=project(),base=join(dir,scene.id);
scene.name='NOCT 01 · 蓝调时刻';
const model=await importGlb(dir,[await cameraGlb()]);
const source=crypto.randomUUID()+'.mp4',target=join(dir,source);
console.log(base,model.digest);
const browser=await launchBrowser({headlessShell:true}).catch(()=>launchBrowser());
const tmp=fs.mkdtempSync(join(dir,'.noct-'));
try{
  const page=await browser.newPage();
  // A wide night plate with room to pan in three directions. No stock media.
  const sky=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=1800;canvas.height=810;
    const c=canvas.getContext('2d');
    let seed=755;
    const rand=()=>((seed=seed*16807%2147483647)/2147483647);
    const fill=(color,x,y,w,h)=>{c.fillStyle=color;c.fillRect(x,y,w,h);};
    const light=(x,y,r,color,a)=>{
      c.globalAlpha=a;
      const glow=c.createRadialGradient(x,y,0,x,y,r);
      glow.addColorStop(0,color);glow.addColorStop(1,color+'00');
      fill(glow,x-r,y-r,2*r,2*r);
      c.globalAlpha=1;
    };
    const g=c.createLinearGradient(0,0,0,810);
    ['#050a20','#162b54','#4b4769','#162543','#060d1d'].forEach((v,i)=>g.addColorStop([0,.39,.65,.76,1][i],v));
    fill(g,0,0,1800,810);
    light(1100,422,690,'#339ddd',.56);
    light(1600,512,418,'#f29196',.62);
    for(let i=0;i<510;i++)light(rand()*1800,rand()*475,rand()*2+.4,'#ddecff',.7*rand());
    for(let i=0;i<105;i++){
      const x=i*18,y=363+rand()*144,w=rand()*42+18;
      fill('#0b1733bb',x,y,w,565-y);
      if(rand()>.72)fill('#1b2b47',x+6,y-50,2,52);
      for(let j=0;j<32;j++){
        const y0=y+rand()*(552-y),x0=x+rand()*w;
        const color=rand()>.6?'#ffa574':'#b2edff';
        light(x0,y0,rand()*7+1,color,rand()*.7);
        light(x0,567+rand()*80,rand()*6,color,.26);
      }
    }
    for(let j=0;j<750;j++){
      const x=rand()*1800,y=570+rand()*214;
      fill(rand()>.5?'#0a143051':'#ce9ba727',x,y,rand()*86,rand()*1.4);
    }
    for(let j=0;j<75;j++)light(rand()*1800,644+rand()*186,18+rand()*45,
      rand()>.6?'#ff8845':'#4c96fd',.09+rand()*.3);
    light(334,321,616,'#040819',.96);
    light(1208,384,310,'#8d9dff',.28);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const bg=join(tmp,'sky.png');
  fs.writeFileSync(bg,Buffer.from(sky,'base64'));
  const pcm=Buffer.concat([music(2).subarray(0,48000*16),music(1).subarray(0,48000*14)]);
  for(let i=0;i<24000;i++){
    const p=pcm.length-2-2*i;
    pcm.writeInt16LE(Math.round(pcm.readInt16LE(p)*i/24000),p);
  }
  execFileSync('ffmpeg',['-v','error','-n','-loop','1','-framerate','30','-i',bg,
    '-f','s16le','-ar','48000','-ac','1','-i','-','-vf',
    "crop=1280:720:x='if(lt(n,150),n,if(lt(n,300),520-(n-150),150+(n-300)))':y=35,gblur=sigma=3",
    '-t','15','-c:v','libx264','-pix_fmt','yuv420p','-crf','16','-preset','veryfast','-c:a','aac',target],
    {input:pcm,windowsHide:true});
}finally{
  await browser.close();
  fs.rmSync(tmp,{recursive:true,force:true});
}
const window=await prepareWindow(dir,{source,name:'蓝调夜景 · 配乐',assetDigest:await sha256File(target),startFrame:0,frameCount:450,audioStream:1});
for(const from of [0,150,300])appendAsset(scene,window,from,150,false);
scene.sequence.sounds.push({id:crypto.randomUUID(),asset:window.id,at:0,from:0,count:450,gain:70});
const camera=layer('model',{...modelProps(model,'NOCT 01 · 相机'),size:400,animation:0,light:-48,power:76,
  keys:[[0,860,374],[149,854,337],[150,75,360],[299,145,351],[300,640,319],[449,640,300]]
    .map(([frame,x,y])=>({frame,x,y})),
  orbit:[[0,-34,19,98],[85,12,9,108],[149,31,7,112],[150,-22,3,230],[235,6,10,204],[299,22,15,176],
    [300,35,17,92],[407,0,1,82],[449,-3,0,82]].map(([frame,yaw,pitch,zoom])=>({frame,yaw,pitch,zoom}))});
const layers=scene.shots[0].objects;
layers.push(camera);
function line(text,x,y,size,at,count,color='#fff6e7'){
  layers.push(layer('text',{text,x,y,size,color,span:{at,count},...(at?{entrance:18}:{})}));
}
line('N O C T    /    C A M E R A',283,230,19,0,150,'#ffb589');
line('N·01',278,335,144,6,144);
line('入 夜 ， 仍 有 光',283,461,30,16,134);
line('0 2    /    O P T I C S',1045,262,20,150,150,'#ffb589');
line('35 mm',1045,345,87,155,145);
line('旋 转 对 焦 环',1045,436,28,165,135);
line('NOCT   01',640,583,62,300,150);
line('蓝 调 时 刻    /    B L U E   H O U R',640,651,20,314,136,'#ffbd8f');
scene.sequence.focus=camera.id;
const studio=openProject(scene);
const proposal={projectId:scene.id,baseRevision:1,changes:[{objectId:camera.id,patch:{color:'#6cdec8',metalness:52,roughness:26}}]};
fs.writeFileSync(base+'.motion.json',JSON.stringify(studio.serialize()),{flag:'wx'});
fs.writeFileSync(base+'-mint.json',JSON.stringify(proposal),{flag:'wx'});
console.log('ready',base);
if(process.argv.includes('--render')){
  const portrait=structuredClone(scene);
  portrait.sequence.aspect='portrait';
  const [hero,...titles]=portrait.shots[0].objects;
  // Independently editable portrait composition. Keep the same sources,
  // lighting, motion and cut times, reframe only the product and typography.
  hero.size=330;
  hero.keys.forEach((k,i)=>{k.x=i===2||i===3?455:640;k.y=i<2?412:288;});
  for(const [i,o] of titles.entries()){
    o.x=640;
    o.y=[90,150,214,530,582,635,512,558][i];
  }
  titles[6].text='NOCT   /   01';
  portrait.id=crypto.randomUUID();
  portrait.name+=' · 竖版';
  const doc=openProject(portrait).serialize();
  fs.writeFileSync(join(dir,portrait.id+'.motion.json'),JSON.stringify(doc),{flag:'wx'});
  console.log('portrait',portrait.id);
  for(const [name,t] of [['sunset',scene],['mint',reviewChanges(studio,proposal).preview],['portrait',portrait]]){
    const stats={};
    console.time(name);
    await exportMovie(t,base+'-'+name+'.mp4',undefined,stats);
    console.timeEnd(name);console.log(stats);
  }
}
