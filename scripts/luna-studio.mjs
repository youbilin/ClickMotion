// Open a dedicated editable copy. Never replace the source edit or an
// earlier demonstration. The first launch can generate the local fixture.
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {execFile} from 'node:child_process';
import {layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {captionRows,refineCaption,putCaption} from '../apps/motion-engine/src/studio/captions.js';
import {startStudio} from '../apps/motion-engine/src/studio/server.mjs';

const root=resolve('output/studio'),pointer=join(root,'.luna-dialogue');
const idPattern=/^[a-f0-9-]{36}$/;
const file=id=>join(root,id+'.motion.json');
fs.mkdirSync(root,{recursive:true});

function original(){
  for(const f of fs.readdirSync(root).filter(k=>/^[a-f0-9-]{36}-versions\.json$/.test(k))){
    try{
      const id=JSON.parse(fs.readFileSync(join(root,f),'utf8'))[1];
      if(!idPattern.test(id))continue;
      const doc=JSON.parse(fs.readFileSync(file(id),'utf8'));
      const t=doc.timeline;
      if(t.name!=='LUNA · 月出山间 · 长版 20s'||t.revision!==2||t.sequence.captions||
        t.sequence.clips.length!==4||t.sequence.assets.length!==2||!t.sequence.sounds.some(c=>c.independent))continue;
      if(t.sequence.assets.every(a=>[a.source,a.media].every(k=>/^[a-f0-9-]{36}\.mp4$/.test(k)&&fs.existsSync(join(root,k)))))
        return openProject(doc).getState().timeline;
    }catch{ /* Ignore unrelated or incomplete version sets. */ }
  }
}

async function prepare(){
  const prior=fs.existsSync(pointer)&&fs.readFileSync(pointer,'utf8').trim();
  if(!process.argv.includes('--fresh')&&prior&&idPattern.test(prior)&&fs.existsSync(file(prior)))return prior;
  let t=original();
  if(!t){
    console.log('首次准备 LUNA 本地示例，请稍候…');
    await import('./luna-example.mjs');
    t=original();
  }
  if(!t)throw new Error('找不到 LUNA 示例原件。请先运行 node scripts/luna-example.mjs');
  t.id=crypto.randomUUID();t.revision=1;t.name='LUNA · 对白精修与配乐';
  const s=t.sequence;
  s.focus=s.clips[0].id;
  for(const l of s.dialogue.lines)delete l.shared;
  if(s.selects)s.selects.share=false;
  for(const [i,c] of s.clips.entries())c.crop.portrait=[[77,50],[61,50],[74,50],[76,50]][i];
  t.shots[0].objects.push(layer('text',{text:'月 出 山 间',label:'片头 · 月出山间',
    x:1070,y:105,size:36,entrance:18,color:'#ffedcf',span:{at:0,count:93},follow:s.clips[0].id,
    layout:{portrait:{dx:-242,dy:-25,scale:125,manual:true,role:'title'}}}));
  s.captions={burn:true,edits:[]};
  putCaption(s,captionRows(s)[0],{portrait:'bottom'});
  const studio=openProject(t);
  studio.change(next=>{
    const seq=next.sequence,r=captionRows(seq).at(-1);
    refineCaption(seq,r.id,{type:'split',index:4,tick:Math.round((r.start+r.end)/2000)*1000});
  });
  studio.change(next=>{
    Object.assign(next.sequence.sounds.find(c=>c.independent),{gain:32,duckDb:12,fadeIn:15,fadeOut:30});
  });
  fs.writeFileSync(file(t.id),JSON.stringify(studio.serialize()),{flag:'wx'});
  fs.writeFileSync(pointer,t.id);
  return t.id;
}

const id=await prepare();
console.log(file(id));
if(!process.argv.includes('--prepare')){
  const host=await startStudio(root);
  const url=host.url+'#dialogue/'+id;
  console.log('ClickMotion  ·  '+url+'\nCtrl+C 关闭工作台');
  if(process.platform==='win32')execFile('explorer.exe',[url],{windowsHide:true},()=>{});
}
