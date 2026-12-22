// Three cuts from one original, a subject near each edge, and a single
// subtitle across the cut. No stock footage, network or outside renderer.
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

const t=project(),dir=resolve('output/studio'),base=join(dir,t.id);
fs.mkdirSync(dir,{recursive:true});
const temp=fs.mkdtempSync(join(dir,'.pelagia-'));
const source=crypto.randomUUID()+'.mp4',movie=join(dir,source);
const shots=[[1010,334,1],[640,525,1.18],[267,303,.93]];
const subject=f=>{
  const i=Math.floor(f/60),u=f%60/59,[x,y,s]=shots[i];
  return {x:x+(u-.5)*(i===1?-88:76),y:y+25-u*50,s,i,f};
};

function paintOcean({x,y,s,i,f}){
  const canvas=document.querySelector('canvas'),c=canvas.getContext('2d');
  const {sin,cos,PI}=Math,time=f/30;
  let seed=117+i*501;
  const random=()=>((seed=seed*16807%2147483647)/2147483647);
  function stops(g,colors){
    colors.forEach((color,j)=>g.addColorStop(j/(colors.length-1),color));return g;
  }
  function oval(x,y,w,h,color){
    c.fillStyle=color;c.beginPath();c.ellipse(x,y,w,h,0,0,PI*2);c.fill();
  }
  function glow(x,y,r,color){
    oval(x,y,r,r,stops(c.createRadialGradient(x,y,0,x,y,r),[color,color.slice(0,7)+'00']));
  }
  function stroke(color,size){c.strokeStyle=color;c.lineWidth=size;c.stroke();}
  c.fillStyle=stops(c.createLinearGradient(0,0,0,720),[
    ['#075573','#0c2846','#071324'],['#174975','#141f42','#090d25'],['#086263','#073041','#071427']
  ][i]);
  c.fillRect(0,0,1280,720);
  glow(x-70,-220,710,'#46f4ea66');
  for(let j=0;j<22;j++){
    const l=random()*1730,w=random()*115+20;
    const drift=-420+110*sin(j+time*.6);
    c.beginPath();c.moveTo(l,0);c.lineTo(l+w,0);c.lineTo(l+drift+w,660);c.lineTo(l+drift,660);
    c.fillStyle=stops(c.createLinearGradient(0,0,0,660),['#95f6ff0a','#95f6ff00']);c.fill();
  }
  for(let j=0;j<700;j++){
    const u=random()*1360-40,v=(random()*780-time*random()*10+780)%780-40,r=.34+random()**5*2.3;
    c.globalAlpha=.1+.62*random()*(.72+.28*cos(2*time+u));
    oval(u+6*sin(v+time*.5),v,r,r,'#a2fef9');
  }
  c.globalAlpha=1;
  // Filaments trail the pulsing bell. Each rib follows a separate curve.
  function jelly(cx,cy,k,phase,opacity,angle){
    c.save();c.translate(cx,cy);c.rotate(angle);c.scale(k,k);c.globalAlpha=opacity;
    const z=time*3.65+phase,pulse=sin(z);
    const w=93+7*pulse,h=80-4*pulse;
    glow(0,0,240,'#fd635034');glow(0,-22,132,'#ff875647');
    const silk=stops(c.createLinearGradient(0,0,0,340),['#ffbf88ed','#ff755798','#ed6edf00']);
    for(let j=0;j<45;j++){
      const a=(j-22)/22,d=(2.2+.8*cos(j*54))*(j%5===0?1.15:.36);
      const len=108+200*(.5+.5*sin(84*j))+43*(1-Math.abs(a));
      c.beginPath();
      for(let l=0;l<=len;l+=3){
        const u=l/len;
        const sx=a*w*(.71+.12*cos(u*5))+u*(sin(u*8-z*.58+a)*28+cos(u*17+j*.8-z*.46)*7)+10*cos(l*.032+j*.94-z*.47);
        const px=sx-36*u*u+2*sin(.43*l+j+z);
        if(l)c.lineTo(px,l+8);else c.moveTo(px,8);
      }
      stroke(silk,d);
    }
    oval(0,9,w,24,'#fc7975da');oval(0,8,w-6,18,'#8c2855');
    for(let j=0;j<17;j++){
      const a=j*2*PI/17;
      oval(60*cos(a),9+15*sin(a),15+4*sin(a+z),7+5*(1+cos(a*6+z)),'#ffad639c');
    }
    const bell=stops(c.createLinearGradient(0,-h,0,26),['#fff0bb','#ffab55','#fa534d','#ff8c65b8','#ffd58b']);
    c.beginPath();c.moveTo(-w,10);
    c.bezierCurveTo(-w,-h*1.43,w,-h*1.43,w,10);
    c.bezierCurveTo(w*.6,34,-w*.6,34,-w,10);
    c.fillStyle=bell;c.fill();stroke('#ffe69aad',1.5);
    for(let j=-10;j<=10;j++){
      const a=j/10;
      c.beginPath();c.moveTo(0,-h*1.03);
      c.bezierCurveTo(a*w*.74,-h*1.03,a*w*.86,-41,a*w,11+16*(1-a*a));
      stroke(j%3?'#ffedaf55':'#ffedafa4',j%3?1:2);
    }
    for(let j=0;j<85;j++){
      const a=sin(45.4*j+2),v=cos(75.634*j);
      oval(a*(w-14)*Math.sqrt(1-((v-1)/2)**2),-30+v*39,1+1.3*cos(a*j)**2,1.3,'#ffeaae9d');
    }
    for(let j=0;j<24;j++){
      const a=j/11.5-1,l=w*a;
      oval(l,11+15*(1-a*a),4.6,4+2*sin(j+z),'#ffcc82');
      oval(l,12+15*(1-a*a),2.4,2.6,'#fff5d0');
    }
    glow(-20,-45,58,'#fff29e99');c.restore();
  }
  for(let j=0;j<6;j++){
    const px=(random()*1280+time*13)%1280,py=162+random()*390-time*10;
    if(Math.abs(px-x)>200)jelly(px,py,.1+random()*.27,j,.16+random()*.28,.27*cos(j));
  }
  jelly(x,y+4*sin(time*3.65),s,0,1,.13*sin(time*.9)+.13);
  for(let j=0;j<22;j++)glow(random()*1280,random()*780-15*time,4+random()*12,'#7bffe936');
  return canvas.toDataURL('image/jpeg',.96).split(',')[1];
}

try{
  await withLayoutPage(async page=>{
    for(let f=0;f<180;f++){
      const frame=await page.evaluate(paintOcean,subject(f));
      fs.writeFileSync(join(temp,f+'.jpg'),Buffer.from(frame,'base64'));
    }
  });
  // Three soft overlapping chords. Audio stays on its own sequence track.
  const pcm=Buffer.alloc(48000*6*2);
  for(let n=0;n<pcm.length/2;n++){
    const u=n/48000;
    let sample=0;
    for(const [j,hz] of [146.83,220,293.66,369.99,440,587.32].entries()){
      const time=u-j*.79;
      if(time>=0)sample+=Math.sin(Math.PI*2*hz*time)*Math.min(1,time*5)*Math.exp(-time*.87);
    }
    pcm.writeInt16LE(Math.round(sample*2700*Math.min(1,6-u)),n*2);
  }
  execFileSync('ffmpeg',['-nostdin','-v','error','-n','-framerate','30','-i',join(temp,'%d.jpg'),
    '-f','s16le','-ar','48000','-ac','1','-i','-','-c:v','libx264','-preset','veryfast',
    '-crf','15','-pix_fmt','yuv420p','-c:a','aac',movie],{input:pcm,windowsHide:true});
}finally{fs.rmSync(temp,{recursive:true,force:true});}

const a=await prepareWindow(dir,{source,assetDigest:await sha256File(movie),name:'微光水母',audioStream:1,startFrame:0,frameCount:180});
for(let i=0;i<3;i++){
  const from=i*60;
  appendAsset(t,a,from,60,false);
  const keys=[from,from+59].map(frame=>{
    const {x,y,s}=subject(frame);
    return {frame,x:Math.round((x-118*s)/1280*10000),y:Math.round((y-108*s)/720*10000),
      w:Math.round(236*s/1280*10000),h:Math.round(214*s/720*10000)};
  });
  t.sequence.clips[i].protect={size:a.size,regions:[{kind:'subject',from,count:60,keys}]};
}
t.name='PELAGIA · 水母来信';
t.sequence.focus=t.sequence.clips[0].id;
t.sequence.sounds.push({asset:a.id,id:crypto.randomUUID(),from:0,at:0,count:180,gain:72});
const sub={role:'subtitle',scale:100,dx:0,dy:0};
t.shots[0].objects.push(
  layer('text',{text:'P E L A G I A',label:'片名',size:44,color:'#fff5dd',y:101}),
  layer('text',{text:'在深蓝里，听见微光的呼吸。',label:'旁白字幕',size:31,color:'#ffffff',y:589,
    layout:{landscape:sub,portrait:{...sub,dy:-55}}}));
const studio=openProject(t);
const {next,checks}=await withLayoutPage(page=>page.evaluate(async scene=>{
  const {layoutProposal,formats,asFormat}=await import('./layout.js');
  const {inspectLayout}=await import('./layout-check.js');
  const ctx=document.createElement('canvas').getContext('2d');
  const next=layoutProposal(ctx,scene),report=t=>formats.map(m=>inspectLayout(ctx,asFormat(t,m)).intervals.map(i=>[i.code,i.at,i.count]));
  return {next,checks:{before:report(scene),after:report(next)}};
},t));
studio.change(doc=>Object.assign(doc,next));
console.log(base,JSON.stringify(checks));
fs.writeFileSync(base+'.motion.json',JSON.stringify(studio.serialize()),{flag:'wx'});
if(process.argv.includes('--render'))for(const mode of formats)
  await exportMovie(asFormat(studio.getState().timeline,mode),base+'-'+mode+'.mp4');
