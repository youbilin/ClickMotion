// An original cableway crossing. Both exports use one continuous source,
// a single editable subject path and the same independent audio track.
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
const temp=fs.mkdtempSync(join(dir,'.alpen-'));
const source=crypto.randomUUID()+'.mp4',movie=join(dir,source),frames=210;
function cable(x){return 495-.204*x+54*(1-((x-800)/800)**2);}
function position(f){
  const u=f/(frames-1),x=157+1286*(u-.055*Math.sin(2*Math.PI*u));
  return {x,y:cable(x),angle:Math.atan((cable(x+4)-cable(x-4))/8),f};
}

function mountains(wire){
  const create=()=>{
    const canvas=document.createElement('canvas');canvas.width=1600;canvas.height=900;
    return canvas;
  };
  const sky=create(),frame=create(),g=sky.getContext('2d');
  const {cos,sin,PI}=Math;
  let seed=13;
  const rand=()=>((seed=seed*16807%2147483647)/2147483647);
  function poly(c,color,...points){
    c.fillStyle=color;c.beginPath();
    for(const p of points)c.lineTo(...p);
    c.closePath();c.fill();
  }
  function stroke(c,color,width,...points){
    c.strokeStyle=color;c.lineWidth=width;c.beginPath();
    for(const p of points)c.lineTo(...p);
    c.stroke();
  }
  function grad(c,y,h,...colors){
    const p=c.createLinearGradient(0,y,0,y+h);
    colors.forEach((v,i)=>p.addColorStop(i/(colors.length-1),v));
    return p;
  }
  function dot(c,x,y,r,color){
    c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,PI*2);c.fill();
  }
  g.fillStyle=grad(g,0,672,'#567490','#b6bfc7','#ffd2ae','#fff5d3');g.fillRect(0,0,1600,900);
  const glow=g.createRadialGradient(485,270,34,485,270,380);
  glow.addColorStop(0,'#ffe4b9ed');glow.addColorStop(1,'#ffcb9300');
  dot(g,485,270,380,glow);dot(g,485,270,56,'#fff6d9');
  for(let i=0;i<95;i++){
    const x=rand()*1700-50,y=145+rand()*250;
    poly(g,'#ffe3be2a',[x,y],[x+rand()*195,y-3-rand()*6],[x+rand()*400,y-5],[x+80,y+2]);
  }
  // Jagged ridgelines, then the warm and cold sides of each snowfield.
  function ridge(nodes,palette){
    function split(a,b,d){
      if(d===0)return [a];
      const m=[(a[0]+b[0])/2,(a[1]+b[1])/2+(rand()-.5)*(b[0]-a[0])*.29];
      return [...split(a,m,d-1),...split(m,b,d-1)];
    }
    for(let i=1;i<nodes.length;i++){
      const a=nodes[i-1],b=nodes[i],lit=a[1]>b[1],line=[...split(a,b,6),b];
      const drift=lit?-117:103;
      const edge=line.map(([x,y])=>[x+drift,Math.max(a[1],b[1])+438]);
      poly(g,palette[lit?0:1],...line,...edge.reverse());
      const snow=line.map(([x,y])=>{
        const depth=rand()**2*139+4;
        return [x+depth*(lit?-.87:.33),y+depth];
      });
      poly(g,palette[lit?2:3],...line,...snow.reverse());
      for(let j=0;j<55;j++){
        const [px,py]=line[Math.floor(rand()*63)],depth=rand()*200;
        const x=px+depth*drift/130,y=py+depth+20;
        poly(g,'#ffffff23',[x,y],[x+8,y+6],[x+drift*rand(),y+130*rand()]);
      }
    }
  }
  ridge([[-350,328],[97,267],[260,400],[400,318],[552,410],[778,275],[860,346],[1210,220],[1400,401],[1710,323],[1960,506]],
    ['#f0c4b3','#a99cb0','#fff0d6','#cdc3ca']);
  ridge([[-300,580],[18,430],[142,511],[348,377],[564,574],[771,478],[885,510],[1005,420],[1145,502],[1345,318],[1460,406],[1625,335],[1920,505]],
    ['#bba3a9','#647795','#ffe2c9','#adc0d0']);
  g.fillStyle=grad(g,393,289,'#ffeed000','#ffdfc390','#d7bcbc');g.fillRect(0,393,1600,507);
  ridge([[-310,711],[-50,506],[354,672],[478,608],[690,732],[968,578],[1090,621],[1425,484],[1910,650]],
    ['#828196','#455d78','#ffdabe','#889eb3']);
  g.fillStyle=grad(g,542,205,'#efd4be00','#a7a8b9');g.fillRect(0,542,1600,358);
  function pine(x,y,h,color){
    const points=[];
    for(const dir of [1,-1]){
      const side=[[x,y-h]];
      for(let k=1;k<=8;k++){
        const w=h*k*.021*dir*(.71+rand()*.28);
        side.push([x+w,y-h+k*h/8],[x+.37*w,y-h+k*h/8-.026*h]);
      }
      points.push(...(dir===1?side:side.reverse()));
    }
    poly(g,color,...points);
  }
  for(const [i,color] of ['#495976','#273e58','#152a41','#0e1f32'].entries()){
    for(let x=-8;x<1630;x+=2+i){
      const y=672+94*i+sin(x*.004+i*2.7)*77+cos(x*.011-i)*16;
      g.fillStyle=color;g.fillRect(x,y-2,7,520);
      pine(x,y,(22+rand()*29)*(1+i*.83),color);
    }
  }
  g.fillStyle=grad(g,665,235,'#0b1d3200','#0b1d32bc');g.fillRect(0,665,1600,235);
  for(const dy of [0,6])stroke(g,'#17263a',dy?1.8:3.8,...wire.map(([x,y])=>[x,y+dy]));
  const flakes=Array.from({length:330},()=>[rand()*1650,rand()*920,rand()**3*2+.5,rand()*7]);
  window.alpen=({x,y,angle,f})=>{
    const c=frame.getContext('2d');
    c.drawImage(sky,0,0);
    const steel='#192737',dark='#25384e',cream='#ffe4bf';
    const rect=(x,y,w,h,color)=>{c.fillStyle=color;c.fillRect(x,y,w,h);};
    c.save();c.translate(x,y);c.rotate(angle);
    rect(-33,-6,66,6,steel);
    for(const px of [-27,-15,15,27]){dot(c,px,-6,5,steel);dot(c,px,-6,2,'#b6ada3');}
    rect(-15,-1,30,12,dark);
    c.rotate(-angle+.036*sin(f*.086)+.014*sin(f*.151));
    stroke(c,steel,9,[0,5],[0,27],[43,45],[43,72]);
    stroke(c,'#af8e77',2,[-4,9],[-4,30],[39,47],[39,73]);
    stroke(c,steel,5,[0,22],[-17,42],[-17,72]);
    rect(-48,63,101,12,steel);rect(-28,57,37,7,dark);
    c.translate(0,73);
    poly(c,steel,[-75,5],[-67,-3],[58,-3],[76,5],[84,65],[73,115],[-54,115],[-80,102],[-86,55]);
    poly(c,'#ff5836',[-75,5],[-62,0],[58,0],[73,6],[80,61],[68,108],[-55,108],[-77,100],[-82,55]);
    poly(c,'#af2c29',[45,1],[73,6],[80,61],[68,108],[45,108]);
    poly(c,steel,[-76,9],[70,9],[76,66],[-79,66]);
    for(const [a,b] of [[-71,-43],[-39,-3],[1,37],[43,66]]){
      poly(c,grad(c,13,46,'#364062','#7598ae','#f6b78a'),[a,13],[b,13],[b+3,59],[a-1,59]);
      poly(c,'#111e32',[a,52],[a+8,39],[b-5,54],[b+2,44],[b+3,60],[a-1,60]);
      poly(c,'#fff3d436',[a+9,13],[a+14,13],[a+5,55],[a+1,55]);
    }
    for(const a of [-41,-1,40])rect(a,65,2,43,'#791c23');
    rect(-79,68,121,3,cream);rect(42,68,36,3,'#d09474');
    rect(-9,77,5,11,steel);rect(4,77,5,11,steel);
    stroke(c,cream,3,[-68,91],[-61,81],[-54,91],[-51,86],[-47,91]);
    rect(-59,107,128,4,'#821d26');rect(-49,115,101,4,steel);
    dot(c,-72,75,3,'#fff4cf');c.restore();
    for(const [sx,sy,r,a] of flakes)dot(c,(sx+f*.28*r+sin(f*.04+a)*8)%1650-15,(sy+f*.56*r)%920-10,r,'#fff4e08a');
    return frame.toDataURL('image/jpeg',.96).split(',')[1];
  };
}

try{
  await withLayoutPage(async page=>{
    await page.evaluate(mountains,Array.from({length:161},(_,i)=>[i*10,cable(i*10)]));
    for(let f=0;f<frames;f++){
      const jpg=await page.evaluate(p=>window.alpen(p),position(f));
      fs.writeFileSync(join(temp,f+'.jpg'),Buffer.from(jpg,'base64'));
    }
  });
  const pcm=Buffer.alloc(48000*7*2);
  for(let n=0;n<pcm.length/2;n++){
    const u=n/48000;
    let sample=0;
    for(const [i,hz] of [146.83,220,293.66,369.99,554.37,493.88,369.99,220,329.63].entries()){
      const s=u-i*.66;
      if(s>0)sample+=(Math.sin(2*Math.PI*hz*s)+.14*Math.sin(4.003*Math.PI*hz*s))*Math.min(1,s*15)*Math.exp(-s*1.2);
    }
    pcm.writeInt16LE(Math.round(sample*3200*Math.min(1,7-u)),n*2);
  }
  execFileSync('ffmpeg',['-nostdin','-v','error','-n','-framerate','30','-i',join(temp,'%d.jpg'),
    '-f','s16le','-ar','48000','-ac','1','-i','-','-c:v','libx264','-preset','veryfast',
    '-crf','15','-pix_fmt','yuv420p','-c:a','aac',movie],{input:pcm,windowsHide:true});
}finally{fs.rmSync(temp,{recursive:true,force:true});}

const a=await prepareWindow(dir,{source,assetDigest:await sha256File(movie),name:'雪线缆车',audioStream:1,startFrame:0,frameCount:frames});
appendAsset(t,a,0,frames);
t.name='ALPEN · 雪线之上';
t.sequence.aspect='portrait';
const keys=Array.from({length:20},(_,i)=>{
  const frame=11*i,{x,y}=position(frame);
  return {frame,x:Math.round((x-103)*10000/1600),y:Math.round((y-20)*10000/900),w:1288,h:2450};
});
t.sequence.clips[0].protect={size:a.size,regions:[{kind:'subject',from:0,count:frames,keys}]};
const sub={role:'subtitle',scale:100,dx:0,dy:0};
t.shots[0].objects.push(
  layer('text',{text:'A L P E N',label:'片名',size:42,color:'#fff7e1',y:86}),
  layer('text',{text:'越过雪线，去追最后一束光。',label:'字幕',size:30,color:'#fff7e1',y:595,
    layout:{landscape:sub,portrait:{...sub}}}));
const layout=scene=>withLayoutPage(page=>page.evaluate(async t=>{
  const {layoutProposal}=await import('./layout.js');
  return layoutProposal(document.createElement('canvas').getContext('2d'),t);
},scene));
const studio=openProject(await layout(t));
const moving=studio.getState().timeline;
moving.sequence.clips[0].camera={portrait:{region:1,smooth:14,zoom:118},landscape:{region:1,smooth:17,zoom:132}};
const next=await layout(moving);
studio.change(doc=>Object.assign(doc,next));
fs.writeFileSync(base+'.motion.json',JSON.stringify(studio.serialize()),{flag:'wx'});
console.log(base);
if(process.argv.includes('--render'))for(const mode of formats)
  await exportMovie(asFormat(next,mode),base+'-'+mode+'.mp4');
