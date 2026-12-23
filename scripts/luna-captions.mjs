// Reuse the R15 long edit and local source media. Never write over it.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {asFormat,formats} from '../apps/motion-engine/src/studio/layout.js';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {captionRows,captionSrt,putCaption,readCaptions} from '../apps/motion-engine/src/studio/captions.js';

const base=resolve(process.argv[2]),dir=dirname(base);
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const long=read(base+'-versions.json')[1];
const t=openProject(read(join(dir,long+'.motion.json'))).getState().timeline;
const s=t.sequence;
assert.equal(s.clips.length,4);
assert.equal(captionRows(s).length,8);
assert.ok(!s.captions&&!s.dialogue.lines.some(l=>l.shared)&&!s.selects?.share);
t.name='LUNA · 月出山间 · 成片字幕';
t.revision=1;
t.id=crypto.randomUUID();
for(const [i,c] of s.clips.entries())c.crop.portrait=[[77,50],[61,50],[74,50],[76,50]][i];
const studio=openProject(t);
studio.change(next=>{
  const seq=next.sequence,rows=captionRows(seq);
  for(const r of rows.slice(0,2))putCaption(seq,r,{shared:true});
  putCaption(seq,rows.at(-1),{text:'让月光送我回家。'});
});
const doc=studio.serialize(),scene=doc.timeline,out=join(dir,t.id);
const {projectId,baseRevision}=readCaptions(scene);
const write=(name,content)=>fs.writeFileSync(out+name,content,{flag:'wx'});
write('.motion.json',JSON.stringify(doc));
write('.srt',captionSrt(scene.sequence));
write('-proposal.json',JSON.stringify({projectId,baseRevision,captions:[
  {id:1,text:'山里的夜来得很早。'},{id:2,text:'月亮还在睡。'}
]},null,2));
console.log('Caption project',out);
if(process.argv.includes('--render'))for(const mode of formats){
  const stats={};
  await exportMovie(asFormat(scene,mode),out+'-'+mode+'.mp4',undefined,stats);
  console.log(mode,stats);
}
