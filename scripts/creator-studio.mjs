// A user-editable study that combines a local camera GLB, parametrized
// titles and a multi-window cut. Re-opening never overwrites local edits.
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {execFile,execFileSync} from 'node:child_process';
import {cameraGlb} from '../apps/motion-engine/scripts/camera.mjs';
import {importGlb} from '../apps/motion-engine/src/studio/model-file.mjs';
import {startStudio} from '../apps/motion-engine/src/studio/server.mjs';
import {project,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendReel} from '../apps/motion-engine/src/studio/sequence.js';
import {writeTitle,writeModel} from '../apps/motion-engine/src/studio/creator.js';
import {prepareReel,prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {stamp,captionSrt} from '../apps/motion-engine/src/studio/captions.js';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';

const dir=resolve('output/studio'),pointer=join(dir,'.creator-example');
fs.mkdirSync(dir,{recursive:true});
const file=id=>join(dir,id+'.motion.json');
function findLuna(){
  for(const f of fs.readdirSync(dir).filter(k=>/^[a-f0-9-]{36}-versions\.json$/.test(k))){
    try{
      const t=JSON.parse(fs.readFileSync(file(f.slice(0,36)),'utf8')).timeline;
      const s=t.sequence,a=s.assets[0];
      if(t.name==='LUNA · 月出山间'&&t.revision===1&&s.dialogue.lines.length===8&&
        /^[a-f0-9-]{36}\.mp4$/.test(a.source)&&fs.existsSync(join(dir,a.source)))return s;
    }catch{ /* Ignore unrelated projects. */ }
  }
}
async function create(){
  const prior=fs.existsSync(pointer)&&fs.readFileSync(pointer,'utf8').trim();
  if(!process.argv.includes('--fresh')&&prior&&/^[a-f0-9-]{36}$/.test(prior)&&fs.existsSync(file(prior)))return prior;
  let s=findLuna();
  if(!s){
    console.log('正在准备本地中文旁白和山景…');
    await import('./luna-example.mjs');s=findLuna();
  }
  if(!s)throw new Error('请先准备 LUNA 原片');
  const t=project(),source=crypto.randomUUID()+'.mp4',target=join(dir,source);
  t.name='夜行笔记 · 创作接力';
  console.log('正在准备原片窗口、字幕与相机…');
  const input=join(dir,s.assets[0].source);
  if(await sha256File(input)!==s.assets[0].ref.assetDigest)throw new Error('示例原片已更换');
  execFileSync('ffmpeg',['-nostdin','-n','-v','error','-stream_loop','1','-i',input,
    '-map','0:v:0','-map','0:a','-c:v','copy','-c:a','aac','-t','56',target],{windowsHide:true});
  const assetDigest=await sha256File(target);
  const subtitles=s.dialogue.lines.map(l=>
    stamp(l.startMs)+' --> '+stamp(l.endMs)+'\n'+l.text).join('\n\n');
  const reel=await prepareReel(dir,{source,assetDigest,name:'夜色',audioStream:1,
    ranges:[[870,960],[1260,1380],[0,840]],subtitles});
  appendReel(t,reel);
  const seq=t.sequence;
  // Keep the opening montage free of repeated narration.
  seq.sounds=seq.sounds.filter(c=>c.at>=210);
  for(const [i,c] of seq.clips.entries())c.crop.portrait=[[76,50],[76,50],[70,50],[71,50]][i];
  const music=await prepareWindow(dir,{source,assetDigest,name:'夜行 · 配乐',startFrame:0,frameCount:840,audioStream:2});
  seq.assets.push(music);
  for(const at of [0,840])seq.sounds.push({id:crypto.randomUUID(),asset:music.id,from:0,at,
    count:at?210:840,gain:30,fadeIn:9,fadeOut:18,duckDb:10,independent:true});
  const model=await importGlb(dir,[await cameraGlb()]);
  const intro=writeTitle(t,'intro',{title:'落日之后',kicker:'夜行笔记    /    第一幕'},
    {label:'开场 · 落日之后',at:0,count:210,x:380,y:364,size:100});
  writeTitle(t,'outro',{title:'沿着月光回家',kicker:'夜行笔记    /    尾声',accent:'#ffd59d'},
    {label:'收尾 · 归途',at:900,count:142,x:640,y:352,size:100});
  writeModel(t,'camera',model,{light:-44,power:108},{label:'夜行相机',x:943,y:337,size:204,at:0,count:210,
    orbit:[{frame:0,yaw:-36,pitch:14,zoom:80},{frame:68,yaw:18,pitch:8,zoom:112},{frame:209,yaw:41,pitch:12,zoom:98}]});
  const [opening,,camera]=t.shots[0].objects;
  opening.layout.portrait={role:'title',dx:146,dy:164,scale:100,manual:true};
  camera.layout={portrait:{role:'graphic',dx:-170,dy:-216,scale:95,manual:true}};
  seq.focus=intro;
  const doc=openProject(t).serialize();
  fs.writeFileSync(file(t.id),JSON.stringify(doc),{flag:'wx'});
  fs.writeFileSync(pointer,t.id);
  return t.id;
}
const id=await create();
console.log(file(id));
if(process.argv.includes('--movie')){
  const t=openProject(JSON.parse(fs.readFileSync(file(id),'utf8'))).getState().timeline;
  const base=join(dir,id+'-r'+t.revision);
  await exportMovie(t,base+'.mp4');
  fs.writeFileSync(base+'.srt',captionSrt(t.sequence),{flag:'wx'});
  console.log(base+'.mp4');
}
if(!process.argv.includes('--prepare')){
  const host=await startStudio(dir);
  const url=host.url+'#creator/'+id;
  console.log('ClickMotion  ·  '+url+'\nCtrl+C 关闭工作台');
  if(process.platform==='win32')execFile('explorer.exe',[url],{windowsHide:true},()=>{});
}
