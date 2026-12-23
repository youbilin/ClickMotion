// Four original landscapes drawn in the same 28-second source.
export function night(){
  const canvas=document.createElement('canvas');
  canvas.width=960;canvas.height=540;
  const c=canvas.getContext('2d'),{PI,sin,cos}=Math;
  c.scale(1.5,1.5);
  const rect=(color,x,y,w,h)=>{c.fillStyle=color;c.fillRect(x,y,w,h);};
  function disk(color,x,y,r){
    c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,2*PI);c.fill();
  }
  function path(color,points){
    c.fillStyle=color;c.beginPath();
    for(const p of points)c.lineTo(...p);
    c.closePath();c.fill();
  }
  function sky(top,bottom,...colors){
    const g=c.createLinearGradient(0,top,0,bottom);
    colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v));
    rect(g,0,top,640,bottom-top);
  }
  const paper='#ffe9bb',ink='#101625';
  const palettes=[['#232744','#9e5373','#ffa373'],['#0e1b39','#304874','#c87b73'],
    ['#0a1931','#285979','#a6bec2'],['#101733','#463f7b','#e0a27d']];
  window.moon=f=>{
    let seed=515;
    const random=()=>((seed=seed*16807%2147483647)/2147483647);
    const i=Math.floor(f/210),t=(f%210)/30;
    const x=[427,358,410,421][i]+t*4,y=[183,137,108,93][i]-t*4;
    const r=[64,33,67,42][i],h=248;
    sky(0,h,...palettes[i]);
    for(let k=0;k<200;k++){
      const sx=random()*640,sy=random()*190;
      disk(k%6?'#ffedcf88':paper,sx,sy,.22+random()*.48+.18*sin(k+2*t));
    }
    const halo=c.createRadialGradient(x,y,0,x,y,r*2.5);
    halo.addColorStop(0,'#ffe5b870');halo.addColorStop(1,'#ffcea600');
    disk(halo,x,y,r*2.5);
    disk('#ffebc5',x,y,r);
    for(let j=0;j<320;j++){
      const angle=random()*2*PI,rad=random()*r*.9;
      disk('#d08e6719',x+cos(angle)*rad,y+sin(angle)*rad,random()*r*.055);
    }
    for(let k=0;k<11;k++){
      const l=(random()*740+4*t)%740-100,top=random()*130+65,w=random()*90+40;
      path('#ffd7ad29',[[l,top],[l+w*.36,top-1],[l+w*.52,top-4],[l+w,top]]);
    }
    for(let j=0;j<4;j++){
      const pts=[[0,h]];
      for(let u=0;u<=644;u+=4){
        const a=u+t*(1+j*.8)+j*95+41*i;
        const b=176+j*17+sin(a*.016)*25+cos(a*.033)*10+sin(a*.14)*2+random()*4;
        pts.push([u,b]);
      }
      path(['#515172','#343f5b','#233049','#131e36'][j],[...pts,[644,h]]);
    }
    sky(h,360,palettes[i][1],'#182745','#111728');
    for(let k=0;k<950;k++){
      const v=random(),w=random()*19+1,light=k%3===0;
      const left=(light?x-4+(random()-.5)*(28+v*138):random()*640)+5*sin(k+t*2);
      rect(light?'#ffdf9c70':'#928eba50',left,h+v*110,w,.25+v*.7);
    }
    function pine(px,py,z){
      rect(ink,px-1,py-z,2,z);
      for(let k=0;k<12;k++){
        const w=z*(.02+k*.013),top=py-z+k*z*.062,tip=px+(12-k)*sin(t*.9+px)*.1;
        path(ink,[[tip,top],[px-w,top+z*.18],[px,top+z*.14],[px+w,top+z*.18]]);
      }
    }
    const left=i%2===0;
    for(let j=0;j<2;j++){
      c.save();
      if(j){c.translate(640,0);c.scale(-1,1);}
      const width=left===!!j?149:286;
      path(ink,[[0,276],[width*.38,300],[width*.54,325],[width,360],[0,360]]);
      for(let k=0;k<42;k++){
        const p=random();
        pine(p*width*.9,302+p*66,(1-p)*random()*108+27);
      }
      c.restore();
    }
    for(let k=0;k<10;k++){
      const u=238+k*11+10*t,v=115+sin(k*3.4)*11+k*2-3*t;
      const wing=sin(t*5+k)*3;
      path(ink,[[u-5,v-wing],[u,v],[u+5,v-wing],[u,v+1.2]]);
    }
    // Keep type and a foil-colored frame counter away from the landscape.
    c.fillStyle=paper;c.font='bold 11px Consolas';c.fillText('L U N A     /     0'+(i+1),41,39);
    c.font='bold 34px "Microsoft YaHei"';c.fillText(['暮 色','松 风','月 出','归 途'][i],39,88);
    rect('#fff6db66',41,106,77,1.5);rect(paper,41,106,77*(t/7),1.5);
    return canvas.toDataURL('image/jpeg',.95).split(',')[1];
  };
}

export function bed(){
  const out=Buffer.alloc(28*48000*2);
  for(let k=0;k<28*48000;k++){
    const t=k/48000,u=t%.625,f=[220,329.63,440,493.88,554.37,493.88,329.63,277.18][Math.floor(t/.625)%8];
    const wave=hz=>Math.sin(2*Math.PI*hz*u);
    const note=(wave(f)+.27*wave(2*f))*Math.exp(-5*u)*Math.min(1,u*45);
    const fade=Math.min(1,(5-t%5)*5,t%5*5,28-t);
    out.writeInt16LE(Math.round(fade*3200*(note+.28*Math.sin(2*Math.PI*110*t))),k*2);
  }
  return out;
}
