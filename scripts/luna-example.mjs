// Synthetic source with two real AAC streams. A local Windows desktop
// voice supplies original narration for this fixture, never user media.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {project,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {withLayoutPage} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {dialogueMedia} from '../apps/motion-engine/src/studio/dialogue-media.mjs';
import {makeDraft} from '../apps/motion-engine/src/studio/dialogue.js';
import {dialogueCopy} from '../apps/motion-engine/src/studio/rough-cut.js';
import {night,bed} from './luna-art.mjs';

const text=['山里入夜很早。','月亮还没醒。','风吹过松针。','星光落进湖里。',
  '云慢慢散开。','月亮爬上山脊。','我关掉了灯。','让月光，送我回家。'];
const t=project(),dir=resolve('output/studio'),base=join(dir,t.id);
t.name='LUNA · 月出山间';
fs.mkdirSync(dir,{recursive:true});
const temp=fs.mkdtempSync(join(dir,'.luna-'));
const source=crypto.randomUUID()+'.mp4',file=join(dir,source);
const ff=args=>execFileSync('ffmpeg',['-nostdin','-v','error','-n',...args],{windowsHide:true,maxBuffer:16*1024*1024});
const time=ms=>'00:00:'+String(Math.floor(ms/1000)).padStart(2,'0')+','+String(ms%1000).padStart(3,'0');
let subtitles='';
try{
  fs.writeFileSync(join(temp,'lines.json'),JSON.stringify(text));
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',[
    "$ErrorActionPreference='Stop'","Add-Type -AssemblyName System.Speech",
    "$s=New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "$s.SelectVoice('Microsoft Huihui Desktop')","$s.Rate=1","$i=0",
    "try { foreach ($line in (Get-Content -Raw -Encoding utf8 lines.json | ConvertFrom-Json)) {"+
    "$s.SetOutputToWaveFile((Join-Path (Get-Location) ($i.ToString()+'.wav'))); $s.Speak($line); $s.SetOutputToNull(); $i++ } } finally {$s.Dispose()}"
  ].join('; ')],{cwd:temp,windowsHide:true});
  const pcm=Buffer.alloc(28*48000*2);
  for(const [i,line] of text.entries()){
    const voice=ff(['-i',join(temp,i+'.wav'),'-ar','48000','-ac','1','-f','s16le','-']);
    let last=voice.length;
    while(last>0&&Math.abs(voice.readInt16LE(last-2))<75)last-=2;
    const start=7000*Math.floor(i/2)+1200+(i%2)*2280;
    const end=start+Math.ceil(last/96)+60;
    if(!last||end-start>2200)throw new Error('Check voice '+i+' duration '+(end-start));
    voice.copy(pcm,start*96,0,last);
    subtitles+=(i+1)+'\n'+time(start)+' --> '+time(end)+'\n'+line+'\n\n';
  }
  console.log(subtitles);
  fs.writeFileSync(join(temp,'voice.raw'),pcm);
  fs.writeFileSync(join(temp,'bed.raw'),bed());
  await withLayoutPage(async page=>{
    await page.evaluate(night);
    for(let f=0;f<840;f++){
      const jpg=await page.evaluate(i=>window.moon(i),f);
      fs.writeFileSync(join(temp,f+'.jpg'),Buffer.from(jpg,'base64'));
    }
  });
  const audio=name=>['-f','s16le','-ar','48000','-ac','1','-i',join(temp,name+'.raw')];
  ff(['-framerate','30','-i',join(temp,'%d.jpg'),...audio('voice'),...audio('bed'),
    '-map','0:v','-map','1:a','-map','2:a','-c:v','libx264','-preset','veryfast',
    '-crf','15','-pix_fmt','yuv420p','-c:a','aac','-b:a','160k',file]);
}finally{fs.rmSync(temp,{recursive:true,force:true});}
const assetDigest=await sha256File(file);
const prepare=(audioStream,name)=>prepareWindow(dir,{source,assetDigest,name,startFrame:0,frameCount:840,audioStream});
const a=await prepare(1,'月出山间 · 旁白'),music=await prepare(2,'月出山间 · 配乐');
appendAsset(t,a,0,840);
const s=t.sequence;
s.assets.push(music);
s.sounds.push({id:crypto.randomUUID(),asset:music.id,at:0,from:0,count:840,gain:18,independent:true});
const {lines,activity,durationMs}=await dialogueMedia(dir,s,{asset:a.id,text:subtitles});
const d=makeDraft(a,lines,activity,durationMs);
for(const l of lines.slice(0,2))l.shared=true;
s.dialogue=d;
const write=(path,data)=>fs.writeFileSync(path,data,{flag:'wx'});
write(base+'.srt',subtitles);
const copies=[0,1].map(i=>dialogueCopy(t,d,i,true).serialize());
for(const doc of copies)write(join(dir,doc.timeline.id+'.motion.json'),JSON.stringify(doc));
write(base+'-versions.json',JSON.stringify(copies.map(v=>v.timeline.id)));
write(base+'.motion.json',JSON.stringify(openProject(t).serialize()));
console.log(base,d.versions,copies.map(v=>v.timeline.name));
if(process.argv.includes('--render'))for(const v of copies)
  await exportMovie(v.timeline,join(dir,v.timeline.id+'.mp4'));
