// Three ordinary layers become one editable title. The second occurrence
// keeps its own copy and palette while sharing every internal curve.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {project,layer,motionLayer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {definition,installMotion} from '../apps/motion-engine/src/studio/motion.js';
import {extractMotion} from '../apps/motion-engine/src/studio/motion-author.js';
import {reviewChanges} from '../apps/motion-engine/src/studio/proposals.js';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';

const t=project(),dir=resolve('output/studio'),base=join(dir,t.id);
fs.mkdirSync(dir,{recursive:true});
const paper='#f6eedf',ink='#101f29',day='#ff865f',night='#87dbd6';
t.background=ink;
t.name='SOL · 日月潮汐';
const objects=t.shots[0].objects;
for(const [text,x,y,size,color] of [
  ['C M     /     O B S E R V A T O R Y',224,66,17,paper],['09     +     30 fps',1127,66,17,paper],
  ['＋',100,635,24,night],['日   月   潮   汐      /      O C E A N   S T U D I E S',640,636,16,'#99b4ba'],['＋',1180,635,24,night]
])objects.push(layer('text',{text,x,y,size,color}));
const layers=[
  layer('text',{label:'片名',text:'Sol',x:338,y:331,size:154,color:paper}),
  layer('text',{label:'题签',text:'日   出      /      S U N R I S E',x:338,y:459,size:21,color:day}),
  layer('circle',{label:'星点',color:day,x:338,y:206,size:8,keys:[{frame:0,x:151,y:206},{frame:28,x:338,y:206}]})
];
objects.push(...layers);
const studio=openProject(t);
let first;
studio.change(scene=>{
  // Reserve fixed design widths for these known short titles.
  first=extractMotion(scene,layers.map(o=>o.id),o=>({width:o.size>100?440:360}));
  const a=scene.shots[0].objects.find(o=>o.id===first);
  const d=definition(scene,a);
  d.name='日月题签';
  d.width=520;d.height=414;
  const [title,subtitle,dot]=d.parts;
  const y=title.y;
  title.y=[[0,y+32],[23,y,'out'],[69,y],[89,y-25,'smooth']];
  title.opacity=[[0,.68],[16,1,'out'],[73,1],[89,0,'smooth']];
  subtitle.opacity=[[0,.5],[25,1,'out'],[73,1],[89,0,'smooth']];
  dot.x[1][2]='out';
  dot.x.push([64,0],[89,187,'smooth']);
  for(const sign of [-1,1])d.parts.push({id:sign===-1?'left':'right',kind:'rect',x:sign*114,y:dot.y,
    width:[[0,0],[24,158,'out'],[64,158],[89,0,'smooth']],height:2,color:dot.color});
  Object.assign(a,{label:'A · 日出题签',span:{at:0,count:90}});
  scene.shots[0].objects.push(motionLayer(scene,d.id,{label:'B · 月升题签',span:{at:90,count:90},
    x:942,y:a.y,params:{text1:'Luna',text2:'月   升      /      M O O N R I S E',color2:night,color3:night}}));
  installMotion(scene,sky());
  for(const side of [0,1])scene.shots[0].objects.push(motionLayer(scene,'sky',{
    x:side?353:927,y:357,span:{at:side*90,count:90},label:side?'B · 月潮':'A · 晨潮',
    params:side?{light:night,shade:1}:{} }));
});

function sky(){
  const parts=[];
  const circle=(id,r,props)=>parts.push({id,kind:'ellipse',width:r*2,height:r*2,color:'$light',...props});
  for(let i=0;i<3;i++)circle('orbit'+i,248-21*i,{stroke:1,opacity:.5-i*.1,color:paper});
  for(let i=0;i<40;i++){
    const a=i*Math.PI/20;
    parts.push({kind:'rect',width:i%5?4:11,height:1.5,angle:i*9,color:paper,opacity:i%5?.4:.85,
      x:260*Math.cos(a),y:260*Math.sin(a)});
  }
  const rim=parts.splice(0);
  circle('sun',177,{y:[[0,30],[42,-16,'out'],[89,-32,'smooth']]});
  circle('shadow',166,{x:[[0,162],[65,82,'smooth'],[89,86]],y:-78,color:ink,opacity:'$shade'});
  for(let i=0;i<24;i++){
    const x=22*Math.sin(i*.67),y=3+i*9;
    const w=Math.round(460*Math.sqrt(1-(y/232)**2));
    parts.push({kind:'rect',width:400,height:3+i*.24,y,color:ink});
    parts.push({kind:'rect',width:[[0,w*.66],[36,w,'out'],[89,w*.82,'smooth']],height:1.8,
      x:[[0,x],[41,-x,'smooth'],[89,x,'smooth']],y:y+3,color:i%4===0?paper:'$light'});
  }
  parts.push(...rim);
  circle('satellite',7,{color:paper,x:[[0,-248],[40,-175,'smooth'],[89,0,'smooth']],
    y:[[0,0],[40,-175,'out'],[89,-248,'smooth']]});
  return {id:'sky',schema:'clickmotion.component/1',name:'潮汐仪',version:1,width:558,height:558,
    inputs:{light:{type:'color',label:'天体',default:day},shade:{type:'number',label:'月影',min:0,max:1,default:0}},parts};
}

const scene=studio.getState().timeline;
const request={projectId:t.id,baseRevision:scene.revision,changes:[{objectId:first,patch:{$text1:'Dawn',$color3:'#ffe498'}}]};
for(const [ext,data] of [['.motion.json',studio.serialize()],['-dawn.json',request]])
  fs.writeFileSync(base+ext,JSON.stringify(data),{flag:'wx'});
console.log(base,first);
if(process.argv.includes('--render')){
  await exportMovie(scene,base+'-sol.mp4');
  await exportMovie(reviewChanges(studio,request).preview,base+'-dawn.mp4');
}
