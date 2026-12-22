// Create a working project from code, then continue editing it in the canvas.
import fs from 'node:fs';
import path from 'node:path';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';

const dir=path.resolve('output/studio');
fs.mkdirSync(dir,{recursive:true});
const scene=project();
scene.name='月相 · 动态片头';
scene.background='#111e36';
const objects=scene.shots[0].objects;
const keys=points=>points.map(([frame,x,y])=>({frame,x,y}));
const disc=(x,y,size,color,points=[])=>objects.push(layer('circle',{x,y,size,color,keys:keys(points)}));
const text=(x,y,size,color,content,points=[])=>objects.push(layer('text',{x,y,size,color,text:content,keys:keys(points)}));

const cream='#fff2d3', blue='#89bad9', coral='#ff8960';
for(const [i,r] of [498,398,312].entries()){
  disc(947,354,r,'#344c69');
  disc(947,354,r-1,scene.background);
  const angle=(i*2+1.25);
  const orbit=Array.from({length:13},(_,n)=>[n*14,947+r*Math.cos(angle+n*.055),354+r*Math.sin(angle+n*.055)]);
  disc(0,0,i===1?11:6,[blue,coral,cream][i],orbit);
}
disc(947,354,237,coral);
disc(947,354,215,'#ffa363');
disc(947,354,189,cream);
disc(0,0,224,scene.background,[[0,1470,258],[60,1060,334],[90,947,354],[120,834,374],[179,545,430]]);
disc(0,0,216,'#172944',[[0,1470,258],[60,1060,334],[90,947,354],[120,834,374],[179,545,430]]);
disc(105,115,8,coral);
text(218,114,22,blue,'月 相 观 测 手 记');
text(306,324,156,cream,'Lunar',[[0,-270,324],[18,249,324],[27,306,324],[155,306,324],[179,320,324]]);
text(246,452,42,cream,'月 影 之 间',[[0,-240,452],[10,-240,452],[32,246,452]]);
text(195,617,21,blue,'ClickMotion Studio');
const labels=['外轨','中轨','内轨'].flatMap(name=>[name+'轮廓',name+'底色',name+'卫星']);
labels.push('外晕','内晕','光面','月影边缘','月影','标题圆点');
labels.forEach((label,i)=>objects[i].label=label);
const studio=openProject(scene);
const key=scene.id;
fs.writeFileSync(path.join(dir,key+'.motion.json'),JSON.stringify(studio.serialize(),null,2),{flag:'wx'});
console.log(key);
if(process.argv.includes('--render'))await exportMovie(scene,path.join(dir,key+'.mp4'));
