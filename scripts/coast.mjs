// Three original, reproducible camera plates. All dimensions in stage pixels.
export function plate([shot,f]){
  const canvas=window.canvas??=document.createElement('canvas');
  if(!canvas.width||canvas.width!==1280){canvas.width=1280;canvas.height=720;}
  const c=canvas.getContext('2d'), t=f/30, {sin,cos,PI}=Math;
  let seed=175+shot;
  const rand=()=>((seed=seed*16807%2147483647)/2147483647);
  const rect=(color,...args)=>{c.fillStyle=color;c.fillRect(...args);};
  const disc=(color,x,y,r)=>{c.beginPath();c.arc(x,y,r,0,PI*2);c.fillStyle=color;c.fill();};
  const path=(color,points,stroke=0)=>{
    c.beginPath();
    for(let i=0;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);
    if(stroke){c.strokeStyle=color;c.lineWidth=stroke;c.stroke();}
    else{c.fillStyle=color;c.fill();}
  };
  function wash(start,end,...colors){
    const g=c.createLinearGradient(0,start,0,end);
    colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v));
    rect(g,0,start,1280,end-start);
  }
  const horizon=[385,320,409][shot];
  const [sky,mid,glow,water,deep,sun]=[
    ['#165381','#50a7c8','#ffe2b5','#7cceca','#174e67','#fff8df'],
    ['#125985','#54a5c1','#fff2c1','#5dcaca','#0d485b','#fffce3'],
    ['#313561','#bd6481','#ffb273','#c9757c','#202747','#ffe1a1']
  ][shot];
  wash(0,horizon,sky,mid,glow);
  const sx=[920,316,514][shot]-t*2, sy=[236,190,317][shot]+t;
  for(let i=8;i>0;i--)disc('#fff0af09',sx,sy,65+14*i);
  disc(sun,sx,sy,shot===2?81:54);
  for(let i=0;i<18;i++){
    const x=rand()*1460-150+t*3,y=rand()*horizon*.7+50,w=rand()*250;
    for(let k=0;k<8;k++)rect('#fff6da26',x+rand()*w*.6,y+rand()*11,w*(.2+rand()*.4),rand()*3+.6);
  }
  for(let i=0;i<4;i++){
    const pts=[-10,horizon];
    for(let x=-10;x<1300;x+=5){
      const a=x+5*t*(i+1)+shot*246;
      const amp=.52+.43*cos(a*.006+i+1.4);
      pts.push(x,horizon-(159-36*i)*amp+7*sin(a*.039)+rand()*4);
    }
    path(['#928da778','#757d968f','#476979c9','#26475d'][i],[...pts,1300,horizon]);
  }
  wash(horizon,720,water,deep);
  for(let i=0;i<1000;i++){
    const h=rand()**2*(720-horizon),x=rand()*1280,y=horizon+h;
    const bright=Math.abs(x-sx)<(35+h*.31)*rand();
    c.globalAlpha=(bright?.7:.17)*(.52+sin(t*2.5+i)*.46);
    rect(bright?sun:i%2?'#fff':'#18365c',x+5*cos(t+i),y,rand()*(10+h*.18),.7+h*.006);
  }
  c.globalAlpha=1;
  function boat(x,y,z){
    c.save();c.translate(x,y+2*sin(2*t));c.scale(z,z);c.rotate(.025*sin(t*2));
    path('#ffffe7',[-9,-149,-83,-19,-9,-22]);
    path('#f4a254',[-3,-134,50,-23,-3,-23]);
    rect('#253e56',-7,-158,3,151);
    path('#223854',[-87,-15,69,-15,46,0,-66,0]);
    rect('#ffcd87',-75,-12,133,3);
    for(let i=0;i<10;i++)rect('#ffebcc55',-58+sin(t*3+i)*15,i*6+4,118-i*10,2);
    c.restore();
  }
  boat(240+t*5,horizon+22,.32);
  boat(1090+t*2,horizon+37,.46);
  if(shot===1)boat(493+23*t,510,1.46);
  if(shot===2){
    const x=758-t*4;
    c.save();c.translate(x,0);
    path('#24273e',[-200,483,-87,413,40,396,160,432,480,570,760,720,-70,720]);
    path('#f9daae',[-34,412,-19,221,19,221,38,412]);
    path('#ad6863',[0,412,0,221,19,221,38,412]);
    rect('#ae494b',-27,296,55,32);
    rect('#252846',-33,212,66,15);rect('#232941',-19,179,38,33);
    path('#242441',[-32,182,0,158,32,182]);rect('#ffeb82',-14,185,28,22);
    for(const y of [249,356,392])rect('#31394b',-10,y,9,15);
    c.globalAlpha=.55+.44*sin(1.4*t);
    path('#ffe6ac33',[0,188,-800,140, -800,354,0,203]);
    disc('#fff6bc48',0,195,46);disc('#fff6bc5b',0,195,22);
    c.globalAlpha=1;c.restore();
  }
  if(shot===0){
    // Near train, overhead catenary and fast foreground plants.
    rect('#152e42',0,542,1280,31);
    for(let i=0;i<16;i++)rect('#254051',i*120-t*18,563,20,160);
    for(let i=0;i<5;i++){
      const x=1350+i*404-t*295;
      rect('#f7eaca',x,427,400,107);rect('#ef6443',x,493,400,18);
      rect('#314059',x,521,400,17);rect('#4c6074',x+7,422,386,6);
      for(let j=0;j<8;j++){
        rect('#2d5369',x+12+j*48,442,39,41);
        path('#7db3bb88',[x+12+j*48,442,x+35+j*48,442,x+12+j*48,476]);
      }
      for(let j=0;j<2;j++)disc('#14293b',x+52+j*295,536,10);
    }
    for(let i=0;i<6;i++){
      const x=i*420-120-t*23;
      rect('#213f51',x,282,9,277);
      path('#254359',[x,289,x+51,319,x+7,319],4);
      for(let j=0;j<=1;j++){
        c.beginPath();c.moveTo(x,286+j*37);c.quadraticCurveTo(x+210,341+j*37,x+420,286+j*37);
        c.strokeStyle='#223a49';c.lineWidth=1.6;c.stroke();
      }
    }
  }
  for(let i=0;i<7;i++){
    const x=310+sin(i*17)*113+t*23,y=210+sin(i*7)*40,z=6+sin(i)*3,flap=cos(t*4+i)*5;
    path('#24334e',[x-z,y-flap,x,y+3,x+z,y-flap],1.9);
  }
  for(let i=0;i<230;i++){
    const x=(rand()*1800+1800-t*(shot===0?34:6))%1800-240;
    const y=728-64*cos(x/207)-rand()*45+(shot===0?-59:40);
    disc(i%3?'#10293b':'#1d4851',x,y,rand()*33+15);
    if(i%4===0)disc('#eeb45c',x,y-27,rand()*4+1);
  }
  return canvas.toDataURL('image/jpeg',.96).split(',')[1];
}

export function music(shot){
  const sr=48000,samples=Buffer.alloc(12*sr*2);
  const notes=[[196,293.66,392,493.88,587.33],[164.81,246.94,329.63,392,493.88],[130.81,196,293.66,329.63,392]][shot];
  let noise=0,seed=497;
  for(let i=0;i<samples.length/2;i++){
    const t=i/sr;
    seed=seed*16807%2147483647;
    noise=.955*noise+.045*(seed/2147483647-.5);
    let v=noise*(.16+.11*Math.sin(2.1*t));
    for(let n=Math.floor(t*2);n>=Math.max(0,Math.floor(t*2)-7);n--){
      const u=t-n/2,hz=notes[[0,2,1,3,4,3,1,2][n%8]];
      const a=2*Math.PI*hz*u;
      v+=(Math.sin(a)+.3*Math.sin(2.001*a)+.1*Math.sin(3*a))*.14*Math.min(1,u*45)*Math.exp(-2.3*u);
    }
    samples.writeInt16LE(Math.round(v*30000),i*2);
  }
  return samples;
}
