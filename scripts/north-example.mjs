// An original, asset-free railway postcard. The saved project can be
// reopened and edited without this script or any other video tool.
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {project,layer,motionLayer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {installMotion} from '../apps/motion-engine/src/studio/motion.js';
import {withLayoutPage} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {asFormat,formats} from '../apps/motion-engine/src/studio/layout.js';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';

const t=project(),dir=resolve('output/studio'),base=join(dir,t.id);
fs.mkdirSync(dir,{recursive:true});
const paper='#ffebca',ink='#142c37',red='#ed5128',cream='#fff4d9';
t.name='NORTH · 山间末班车';
t.background=paper;
const objects=t.shots[0].objects;
const path=(d,fill,opacity=1)=>({d,fill,opacity});
const line=(d,fill,stroke)=>({d,fill,stroke});
const shape=(label,y,paths,extra={})=>objects.push(layer('vector',{label,y,paths,locked:true,...extra}));
const keys=(a,b,y)=>[{frame:0,x:a,y},{frame:179,x:b,y}];
const rect=(x,y,width,height,color,radius=0)=>({kind:'rect',x,y,width,height,radius,color});
const motion=(id,name,width,height,parts,props)=>{
  installMotion(t,{schema:'clickmotion.component/1',id,name,width,height,version:1,parts,inputs:{}});
  objects.push(motionLayer(t,id,{label:name,...props}));
};
objects.push(layer('circle',{label:'落日',size:88,color:'#fc6732',keys:[{frame:0,x:913,y:293},{frame:179,x:913,y:331}]}));
const clouds=[];
for(const [x,y,w] of [[-502,-38,165],[-395,-33,127],[272,3,240],[337,12,143],[487,-18,107],[74,54,238],[-170,10,147]]){
  clouds.push(path('M'+(x-w/2)+' '+y+' q'+(w*.65)+' -5 '+w+' 0 l-16 2 h-'+(w-21)+'Z',cream,.75));
}
shape('流云',289,clouds,{keys:keys(610,677,289)});
const gulls=[];
for(const [x,y,r] of [[-97,-16,12],[-124,-3,8],[-72,-1,7],[-163,8,6],[-138,16,5]]){
  gulls.push(path('M'+x+' '+y+' q-'+(r*.45)+' -'+r+' -'+r+' -'+(r*.64)+' q'+(r*.65)+' 1 '+r+' '+r+
    ' q'+(r*.5)+' -'+r+' '+r+' -'+r+' q-'+(r*.6)+' -1 -'+r+' '+(r*.64)+'Z',ink));
}
shape('候鸟',256,gulls,{keys:keys(626,719,256)});
shape('雪线',344,[
  path('M-940 -48 L-544 -66 -491 -53 -381 -97 -324 -36 -302 -39 -246 1 -212 -8 -116 26 -44 4 46 11 134 -46 157 -39 181 -61 252 -11 331 -46 392 -24 480 -82 572 -52 900 -110 V760 H-940Z','#e7b287'),
  path('M-500 -49 L-381 -97 -324 -36 -372 -54 -363 -41 -410 -69Z M44 14L134 -46 157 -39 181 -61 235 -24 182 -39 199 -20 161 -33 113 -18 122 -26Z M382 -15L480 -82 553 -55 480 -59 460 -34 453 -51Z',cream),
  path('M-940 -40 L-582 -31 -482 19 -363 -29 -331 5 -246 -29 -195 -3 -171 -9 -105 35 -35 59 98 31 209 -5 278 18 307 -7 420 -49 492 -10 555 -54 930 8 V760 H-940Z','#bf7b61'),
  path('M-560 50 L-362 -29 -391 13 -351 12 -419 70Z M35 70 L209 -5 156 39 210 35 148 57Z M238 50 L420 -49 385 16 405 21 328 44Z','#ce9070'),
  path('M-950 -74 L-556 -27 -449 -3 -328 61 -212 33 -146 59 -53 70 103 48 157 67 289 26 370 42 522 -7 640 -6 910 -84 V820 H-950Z','#6a8180'),
  path('M-920 -66 Q-658 -8 -503 28 T-165 107 L13 121 160 87 251 80 326 51 429 23 540 -38 602 -27 708 -74 H920 V820 H-920Z','#3a5c63')
]);
function grove(offset,fill,seed){
  const trees=[];
  for(let i=0;i<84;i++){
    const x=(i-42)*20,h=8+Math.abs(Math.round(32*Math.sin(seed+i*84.17)));
    const y=offset-Math.round(Math.abs(x)*.19+11*Math.sin(i*.41));
    trees.push(path('M'+x+' '+(y-h)+' l-7 '+(h*.67)+' h3 l-9 '+(h*.47)+' h25 l-9 -'+(h*.47)+' h3Z',fill));
  }
  trees.push(path('M-900 0 '+Array.from({length:84},(_,i)=>{
    const x=(i-42)*20;
    return 'L'+x+' '+(offset-Math.round(Math.abs(x)*.19+11*Math.sin(i*.41)));
  }).join(' ')+' V860 H-900Z',fill));
  return trees;
}
shape('林海',420,grove(87,'#25464e',1));

const deck=[path('M-800 1H800V14H-800Z',ink),line('M-800 -2H800',ink,3)];
for(let x=-792;x<800;x+=144){
  deck.push(path('M'+x+' 10 h144 v250 h-16 v-131 q0 -97 -56 -97 q-56 0 -56 97 v131 h-16Z',ink));
  deck.push(line('M'+(x+4)+' 18 h136',paper,1));
}
shape('高架桥',474,deck);
const train=[];
for(let i=0;i<4;i++){
  const x=-168+112*i;
  train.push(rect(x,1,110,33,red,4),rect(x,-2,110,19,cream,2),rect(x,12,108,2,'#ffb771'),
    rect(x,-16,95,3,ink,1),rect(x,-19,26,4,ink),rect(x,19,111,4,ink));
  for(const side of [-1,1]){
    train.push(rect(x+43*side,21,16,4,ink,2),rect(x+45*side,0,10,28,red,1),rect(x+45*side,-4,6,11,ink,1));
  }
  for(let w=0;w<7;w++)train.push(rect(x-32+w*10.6,-3,8,10,w===3&&i%2?'#ffb369':ink,1));
}
train.push(rect(226,2,13,30,red,6),rect(226,-4,13,10,ink,2),rect(231,9,5,4,cream,1));
// The coach baseline stays 25 output pixels above the track. Only its
// authored position is projected to portrait, the wheels retain their size.
motion('express','列车',480,60,train,{keys:keys(-270,1550,449),
  layout:{portrait:{role:'graphic',scale:100,dx:0,dy:25*7/9,manual:true}}});
const details=[];
for(let x=-756;x<810;x+=270){
  details.push(line('M'+x+' 3 v-77 m-11 7 h26 m-35 11 h47 M'+x+' -66 q135 10 270 0',ink,2));
}
shape('电车线',474,details);
shape('近景',552,grove(27,ink,3));
const sub={role:'subtitle',scale:100,dx:0,dy:0};
objects.push(
  layer('text',{label:'刊号',text:'N O R T H     /     T R A V E L    N °  0 7',color:'#a83c23',size:21,y:78}),
  layer('text',{label:'片名',text:'搭上驶往群山深处的末班车',color:ink,size:78,y:154,entrance:21}),
  layer('text',{label:'字幕',text:'天色暗下来时，灯火一盏一盏越过山谷。',color:paper,size:34,y:663,layout:{landscape:sub,portrait:{...sub,width:83}}})
);
const studio=openProject(t);
const result=await withLayoutPage(page=>page.evaluate(async scene=>{
  const {layoutProposal,asFormat,formats,placement}=await import('./layout.js');
  const {inspectLayout}=await import('./layout-check.js');
  const ctx=document.createElement('canvas').getContext('2d');
  const next=layoutProposal(ctx,scene);
  const stats=formats.map(mode=>{
    const before=inspectLayout(ctx,asFormat(scene,mode)),view=asFormat(next,mode);
    const after=inspectLayout(ctx,view);
    const titles=view.shots[0].objects.filter(o=>o.kind==='text').map(o=>{
      const {type}=placement(ctx,view,o,90);
      return [o.label,type.size,type.lines.map(l=>l.text)];
    });
    return {mode,before:before.intervals.length,after:after.intervals,titles};
  });
  return {next,stats};
},t));
studio.change(doc=>Object.assign(doc,result.next));
console.log(base,JSON.stringify(result.stats));
const scene=studio.getState().timeline;
if(process.argv.includes('--proof')){
  await withLayoutPage(async page=>{
    for(const mode of formats){
      const data=await page.evaluate(t=>window.renderFrame(t,88),asFormat(scene,mode));
      fs.writeFileSync(join(dir,'north-'+mode+'.png'),Buffer.from(data,'base64'));
    }
  });
}else{
  fs.writeFileSync(base+'.motion.json',JSON.stringify(studio.serialize()),{flag:'wx'});
  if(process.argv.includes('--render'))for(const mode of formats)
    await exportMovie(asFormat(scene,mode),base+'-'+mode+'.mp4');
}
