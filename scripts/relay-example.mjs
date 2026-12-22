// Original flat-colour animation. No imported images or private footage.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset} from '../apps/motion-engine/src/studio/sequence.js';
import {prepareWindow} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {withLayoutPage} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {asFormat,formats} from '../apps/motion-engine/src/studio/layout.js';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';
import {frames,pose,passes} from './relay-track.mjs';

const t=project(),dir=resolve('output/studio'),base=join(dir,t.id);
fs.mkdirSync(dir,{recursive:true});
const temp=fs.mkdtempSync(join(dir,'.relay-'));
const source=crypto.randomUUID()+'.mp4',movie=join(dir,source);
function river(){
  const canvas=document.createElement('canvas');
  canvas.width=1280;canvas.height=720;
  const c=canvas.getContext('2d');
  const {PI,sin,cos}=Math;
  c.scale(4,4);
  const rect=(x,y,w,h,color)=>{c.fillStyle=color;c.fillRect(x,y,w,h);};
  function poly(color,...pts){
    c.fillStyle=color;c.beginPath();for(const p of pts)c.lineTo(...p);c.closePath();c.fill();
  }
  function line(color,w,...pts){
    c.strokeStyle=color;c.lineWidth=w;c.beginPath();for(const p of pts)c.lineTo(...p);c.stroke();
  }
  function circle(x,y,r,color){
    c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,2*PI);c.fill();
  }
  function wash(y,h,...colors){
    const gradient=c.createLinearGradient(0,y,0,y+h);
    colors.forEach((v,i)=>gradient.addColorStop(i/(colors.length-1),v));
    rect(0,y,320,h,gradient);
  }
  const ink='#172135',sun='#ffefae',paper='#fff5d9',mint='#7ee1c9';
  let seed=444;
  const random=()=>((seed=seed*16807%2147483647)/2147483647);
  wash(0,90,'#4c7190','#a8c1c2','#ffcc9d','#ffae79');
  const halo=c.createRadialGradient(216,62,16,216,62,76);
  halo.addColorStop(0,'#ffeea99c');halo.addColorStop(1,'#ffcf9100');
  rect(135,0,164,145,halo);
  circle(216,62,17,sun);
  for(let i=0;i<43;i++){
    const x=random()*340-20,y=22+random()*52;
    poly('#ffe7c05c',[x,y],[x+random()*25,y-1.5],[x+random()*52,y]);
  }
  for(const [i,tint] of ['#ca9985','#a37d7c','#736577'].entries()){
    for(let x=-3;x<320;){
      const w=2+random()*11,y=60+i*9+random()*16-10*cos(.06*x+i);
      rect(x,y,w,96-y,tint);rect(x,y,.85,96-y,'#ffd8a764');
      if(random()<.25)rect(x+1,y-5,.4,7,tint);
      for(let j=0;j<7;j++)rect(x+random()*w,y+random()*13,.8,1,'#ffe7b972');
      x+=w+.1;
    }
  }
  wash(90,40,'#fac297','#91a5ad','#364968');
  for(let i=0;i<590;i++){
    const x=random()*327-7,y=90+random()*38;
    rect(x,y,random()*9,.16+random()*.46,Math.abs(x-214)<random()*24?'#fff2beab':'#e5dbcf5c');
  }
  // Roads, cables, decks and a long shadow on the pedestrian path.
  for(const x of [26,168,310]){
    rect(x,47,1.8,52,'#494761');rect(x,47,.6,52,'#ffd8a4');
    for(let j=0;j<8;j++)for(const d of [-1,1])line('#474861',.23,[x+1,48+j*3],[x+d*(62-j*6),84]);
  }
  rect(0,84,320,2,'#55536a');rect(0,83,320,.5,sun);
  for(let x=4;x<320;x+=18)rect(x,109,1.2,22,'#2a374d');
  for(const y of [109,113,118,123])rect(0,y,320,y===109?1.7:.45,'#29334a');
  rect(0,109,320,.4,'#ffd7a0');
  wash(128,52,'#b18175','#845d65','#324057');
  for(const y of [128,137,154,179])rect(0,y,320,.8,'#f5bd8c');
  for(let x=-20;x<320;x+=29)line('#242a4633',.4,[x,128],[x-19,180]);
  poly('#20284499',[90,128],[113,128],[56,180],[12,180]);
  for(let j=0;j<3500;j++)rect(random()*320,random()*180,.27,.22,'#fff5da44');
  const back=document.createElement('canvas');
  back.width=1280;back.height=720;back.getContext('2d').drawImage(canvas,0,0);
  function runner(x,y,phase,hero){
    c.save();c.translate(x,y);
    if(!hero)c.scale(-.88,.88);
    const shirt=hero?'#fe4029':'#239696',shadow=hero?'#a73032':'#21546a';
    const skin=hero?'#e99361':'#b96d53',leg=hero?'#aa5943':'#77403b';
    const ground=149-y;
    c.lineCap=c.lineJoin='round';
    poly('#20233575',[8,ground],[-12,ground+1],[-41,ground+5],[-26,ground+5]);
    function foot(angle,near){
      const u=((angle/(2*PI)+.125)%1+1)%1;
      const lift=Math.max(0,sin((u-.35)/.65*PI));
      const fx=u<.35?7-u*40:-7+(u-.35)/.65*14-13*sin((u-.35)/.65*2*PI);
      const fy=ground-4-16*lift*(1-(u-.35)*.75);
      const d=Math.hypot(fx,fy),k=Math.sqrt(Math.max(0,19**2-d*d/4))/d;
      const knee=[fx/2+fy*k,fy/2-fx*k],thigh=knee.map(v=>v*.63);
      line(near?skin:leg,4,knee,[fx,fy]);
      line(near?skin:leg,5.5,[0,0],knee);
      line(near?'#253452':ink,9,[0,0],thigh);
      line(near?paper:'#c4a897',3.8,[fx,fy-1],[fx,fy+1],[fx+5,fy+2]);
      line(ink,1.1,[fx-2,fy+3],[fx+7,fy+3]);
    }
    function arm(angle,near){
      const a=.95*sin(angle)-.17;
      const shoulder=[near?-3:6,-21],elbow=[shoulder[0]+12*sin(a),-21+12*cos(a)];
      const hand=[elbow[0]+11*cos(a*.65+.2),elbow[1]-11*sin(a*.65+.2)];
      line(near?skin:leg,3.4,shoulder,elbow,hand);
      line(shadow,5,shoulder,[shoulder[0]+6*sin(a),-21+6*cos(a)]);
      circle(...hand,2,near?skin:leg);
    }
    foot(phase+PI,false);arm(phase,false);
    foot(phase,true);
    line(leg,5,[3,-24],[5,-30]);
    circle(6,-32,5.65,skin);poly(skin,[9,-35],[13,-30],[10,-30],[9,-27],[5,-27]);
    circle(4,-34,5.6,ink);poly(ink,[5,-38],[12,-36],[10,-33],[7,-33],[5,-29],[2,-30]);
    if(!hero)line(ink,5,[1,-35],[-4,-37],[-11,-34+sin(phase)*2]);
    circle(5,-31,1.5,skin);line(ink,1.3,[8,-32],[11,-32]);
    line(hero?shirt:mint,1.8,[0,-36],[11,-36],[15,-35.7]);
    poly(shirt,[-6,-23],[1,-27],[7,-26],[11,-20],[7,-2],[-9,-2]);
    poly(shadow,[-6,-23],[-1,-24],[-4,-2],[-9,-2]);
    poly(ink,[-7,-15],[10,-20],[9,-13],[-7,-9]);
    poly(paper,[-7,-14],[10,-19],[9,-16],[-7,-11]);
    rect(3,-11,3,7,hero?sun:mint);
    arm(phase+PI,true);
    c.restore();
  }
  window.relay=({f,x,y,phase})=>{
    c.drawImage(back,0,0,320,180);
    runner(312-1.82*f,111-1.2*cos(phase*1.97+2),phase*.985+1,false);
    runner(x,y,phase,true);
    // Bridge support passes in front of the red jersey.
    rect(85,0,28,156,'#152234');rect(104,0,9,156,'#293249');
    rect(112,0,1,156,'#e5ac78');rect(88,0,1,156,'#2b3445');
    rect(85,69,28,1,'#465065');rect(85,72,28,2,'#465065');
    rect(82,150,33,10,ink);rect(105,150,10,10,'#373449');
    c.fillStyle='#edab7c';c.font='bold 10px Arial';c.fillText('04',90,63);
    for(const x of [87,102,107])for(const y of [5,67,78,146])circle(x,y,.8,'#526175');
    for(let j=0;j<5;j++){
      const bx=(72+f*.41+j*10),by=36+4*sin(j*1.8);
      line(ink,.48,[bx-2,by-1.1*sin(f*.24+j)],[bx,by],[bx+2,by-1.1*sin(f*.24+j)]);
    }
    return canvas.toDataURL('image/jpeg',.97).split(',')[1];
  };
}

try{
  await withLayoutPage(async page=>{
    await page.evaluate(river);
    for(let f=0;f<frames;f++){
      const jpg=await page.evaluate(p=>window.relay(p),pose(f));
      fs.writeFileSync(join(temp,f+'.jpg'),Buffer.from(jpg,'base64'));
    }
  });
  const pcm=Buffer.alloc(48000*4*2);
  for(let i=0;i<pcm.length/2;i++){
    const s=i/48000,b=s*3%1;
    const hz=[293.66,440,523.25,392,329.63,440][Math.floor(s*3)%6];
    const pulse=Math.sin(2*Math.PI*(38*b+3*(1-Math.exp(-b*25))))*Math.exp(-b*9);
    const tone=Math.sin(2*Math.PI*hz*b/3)*Math.exp(-b*4);
    pcm.writeInt16LE(Math.round((pulse+.45*tone)*4900*Math.min(1,b*50,4-s)),i*2);
  }
  execFileSync('ffmpeg',['-nostdin','-v','error','-n','-framerate','30','-i',join(temp,'%d.jpg'),
    '-f','s16le','-ar','48000','-ac','1','-i','-','-c:v','libx264','-preset','veryfast',
    '-crf','15','-pix_fmt','yuv420p','-c:a','aac',movie],{input:pcm,windowsHide:true});
}finally{fs.rmSync(temp,{recursive:true,force:true});}
const a=await prepareWindow(dir,{source,assetDigest:await sha256File(movie),name:'桥下折返',audioStream:1,startFrame:0,frameCount:frames});
appendAsset(t,a,0,frames);
t.name='RELAY · 桥下折返';
t.sequence.aspect='portrait';
const {first,fixed,ms}=passes(join(dir,a.media));
const c=t.sequence.clips[0];
c.protect={size:a.size,regions:[first.region]};
c.camera={portrait:{region:1,smooth:10,zoom:105},landscape:{region:1,smooth:15,zoom:119}};
t.shots[0].objects.push(layer('text',{text:'R E L A Y',label:'片名',size:36,color:'#fff8de',y:75}));
const doc=openProject(await withLayoutPage(page=>page.evaluate(async t=>{
  const {layoutProposal}=await import('./layout.js');
  return layoutProposal(document.createElement('canvas').getContext('2d'),t);
},t)));
doc.change(t=>{t.sequence.clips[0].protect.regions[0]=fixed.region;});
doc.change(t=>{delete t.sequence.clips[0].protect.regions[0].stop;});
fs.writeFileSync(base+'.motion.json',JSON.stringify(doc.serialize()),{flag:'wx'});
console.log(base,{ms,first:first.region.gaps,fixed:fixed.region.gaps,back:fixed.back,forward:fixed.forward});
if(process.argv.includes('--render'))for(const mode of formats)
  await exportMovie(asFormat(doc.getState().timeline,mode),base+'-'+mode+'.mp4');
