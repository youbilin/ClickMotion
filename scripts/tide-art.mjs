// Original animated coastal postcards, drawn in a browser with no external media.
export function coastline(){
  const canvas=document.createElement('canvas');
  canvas.width=1280;canvas.height=720;
  const c=canvas.getContext('2d'),{sin,cos,PI}=Math;
  c.scale(4,4);
  function rect(fill,x,y,w,h){c.fillStyle=fill;c.fillRect(x,y,w,h);}
  function circ(fill,x,y,r){c.fillStyle=fill;c.beginPath();c.arc(x,y,r,0,2*PI);c.fill();}
  function shape(fill,...points){
    c.fillStyle=fill;c.beginPath();
    for(const p of points)c.lineTo(...p);
    c.closePath();c.fill();
  }
  function wash(y,h,...colors){
    const g=c.createLinearGradient(0,y,0,y+h);
    colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v));
    rect(g,0,y,320,h);
  }
  function line(color,w,...pts){
    c.beginPath();for(const p of pts)c.lineTo(...p);
    c.strokeStyle=color;c.lineWidth=w;c.stroke();
  }
  const navy='#102d40',paper='#fff1cc',red='#dc4d30';
  function light(x,y){
    c.save();c.translate(x,y);
    rect(navy,-.2,-68,.45,10);
    shape(navy,[-7,-52],[0,-60],[7,-52]);
    rect(paper,-4,-52,8,8);
    for(const j of [-4,-1,3])rect(navy,j,-52,1,9);
    rect(navy,-8,-45,16,2);
    for(const j of [-7,7])rect(navy,j,-49,.5,4);
    rect(navy,-7,-49,14,.4);
    shape(paper,[-5,-43],[5,-43],[8,0],[-8,0]);
    shape(red,[-6,-33],[6,-33],[6.6,-24],[-6.6,-24]);
    shape(red,[-7,-14],[7,-14],[7.5,-5],[-7.5,-5]);
    shape('#30516377',[0,-43],[5,-43],[8,0],[2,0]);
    for(const j of [-40,-22,-4])rect(navy,-2,j,2,4);
    c.restore();
  }
  function boat(x,y,z,t){
    c.save();c.translate(x,y);c.scale(z,z);c.rotate(.04*sin(5*t));
    for(let i=0;i<20;i++)rect('#122f4b77',-14+sin(i*1.6+t*6)*4,i*.9,27-i,.6);
    line(navy,.6,[0,-42],[0,-1]);
    shape(paper,[-1,-40],[-1,-9],[-15,-9],[-14,-15],[-9,-27]);
    shape('#f8bc77',[1,-35],[13,-10],[1,-10]);
    shape(red,[0,-42],[-7,-40+sin(t*6)],[0,-39]);
    rect(paper,-9,-8,11,4);rect(navy,-8,-7,8,2);
    shape(navy,[-17,-5],[19,-5],[13,0],[-12,0]);
    shape('#fa8561',[-17,-5],[19,-5],[18,-4],[-16,-4]);
    for(let j=0;j<5;j++)rect('#fff1ccaa',-24-j*5+sin(t*4+j)*3,j*.5,9,.4);
    c.restore();
  }
  window.coast=([k,t])=>{
    let seed=5678+k;
    const rand=()=>((seed=seed*16807%2147483647)/2147483647);
    const horizon=[105,88,114][k],sun=[96,242,163][k];
    const sky=[['#20738b','#99c9c2','#ffe1a2'],['#217799','#61c5c4','#f9ebb7'],['#523957','#ea7458','#ffc474']][k];
    wash(0,horizon,...sky);
    circ('#ffde8633',sun,57+k*14,32+9*k);
    circ('#fff0b5',sun,57+k*14,24+9*k);
    for(let i=0;i<21;i++){
      const x=rand()*390-40+t*(.7+rand()*2),y=rand()*68+13;
      shape('#fff0d265',[x,y],[x+rand()*13,y-rand()*1.6],[x+rand()*35+15,y-.4],[x+9,y+.5]);
    }
    for(let i=0;i<3;i++){
      const h=horizon-12+i*7;
      const ridge=[[0,horizon]];
      for(let j=0;j<48;j++){
        const x=j*8-12-t*(i+1);
        ridge.push([x,h-(6+rand()*9)*sin(.035*j*8+2*i+k)-Math.abs(x-165)*.095+rand()*3]);
      }
      shape(['#537e8d66','#27607988','#1d4b61bb'][i],...ridge,[340,horizon],[0,horizon]);
    }
    if(k===2){
      for(let i=0;i<74;i++){
        const x=rand()*320,y=horizon-3-rand()*13*(Math.abs(x-164)/110);
        rect('#273a51',x,y,7,horizon-y);
        for(let q=0;q<4;q++)rect('#ffca78',x+rand()*6,y+rand()*6,.6,.9);
      }
    }
    wash(horizon,181-horizon,...(k===2?['#fb9b65','#9b5861','#1d3048']:['#77cfbe','#117986','#103954']));
    for(let j=0;j<490;j++){
      const depth=rand()**2;
      const x=rand()*340-10+4*depth*sin(j+t*2),y=horizon+depth*(181-horizon)+sin(t*4+j)*depth;
      const hot=Math.abs(x-sun)<(14+30*depth)*rand();
      rect(hot?'#ffedb8c9':j%3?'#ffedc54d':'#0b32465c',x,y,rand()*13*(.4+depth),.23+depth*.58);
    }
    if(k===0){
      boat(86+t*7,122+sin(t*3)*.5,.41,t);
      light(207-t*3,96);
      c.save();c.translate(-3*t,0);
      rect(paper,219,83,24,17);shape(red,[215,83],[222,75],[240,75],[247,83]);
      for(const x of [222,231,237])rect(navy,x,86,3,6);
      shape('#b68459',[141,133],[165,105],[185,98],[196,92],[221,97],[260,80],[340,77],[340,135]);
      shape('#325144',[152,118],[164,101],[189,98],[195,91],[221,94],[271,75],[340,56],[340,85],[199,104]);
      shape(navy,[122,137],[141,130],[164,127],[176,111],[182,117],[198,105],[240,109],[245,98],[340,82],[340,150]);
      for(let j=0;j<61;j++){
        const x=148+rand()*113;
        rect('#db9f6944',x,116+rand()*14,rand()*3.8,rand()*3);
      }
      c.restore();
    }else if(k===1){
      boat(61+t*3,105,.35,t);
      boat(114+t*18,141+1.2*sin(t*3),2.47,t);
    }else{
      boat(196-t*7,132+.6*sin(t*3),.7,t);
      shape(navy,[0,180],[0,114],[43,106],[68,112],[92,140],[124,169],[182,180]);
      shape(navy,[320,180],[320,135],[274,126],[234,164],[214,180]);
      light(46-t*2,111);
    }
    for(let j=0;j<7;j++){
      const x=45+j*10+t*(15+k*4),y=39+sin(j*5.5)*9-1.8*t+k*5;
      const wing=1.9*sin(t*7+j),ink=k===1?paper:navy;
      line(ink,.61,[x-3,y-wing],[x-1,y-.4],[x,y+.4],[x+1,y-.5],[x+3,y-wing]);
    }
    for(let i=0;i<65;i++){
      const edge=i%2?0:320,x=edge+(edge?-1:1)*rand()*(k===1?15:91),y=180-38*rand()*(1-Math.abs(x-edge)/100);
      const dx=8*sin(t*2+i)+sin(i)*12;
      shape(i%4?'#0c2736':'#244a4b',[x-4,181],[x+dx,y],[x+2,181]);
      if(i%5===0)circ(k===2?'#ef9964':'#f2c667',x+dx,y,rand()*1.2+.3);
    }
    for(let i=0;i<7200;i++)rect(i%2?'#fff2':'#08223022',rand()*320,rand()*180,.3,.3);
    return canvas.toDataURL('image/jpeg',.96).split(',')[1];
  };
}

// Original plucked chords and a sustained bass. Silence outside the take.
export function music(k,start){
  const pcm=Buffer.alloc(48000*9*2);
  const hz=[[130.81,261.63,329.63,392,493.88],[98,293.66,392,440,587.33],[87.31,261.63,349.23,440,523.25]][k];
  const wave=(hz,t)=>Math.sin(2*Math.PI*hz*t);
  for(let i=0;i<240000;i++){
    const s=i/48000,b=s%.3125,pitch=hz[[1,3,4,2,3,1,2,4][Math.floor(s/.3125)%8]];
    const pulse=wave(pitch,b)+.24*wave(pitch*2,b)+.15*wave(3*pitch,b);
    const tone=wave(hz[0],s)*.62+wave(hz[1]/2,s)*.3+pulse*Math.exp(-9*b)*Math.min(1,b*210);
    const edge=Math.min(1,s*16,(5-s)*8);
    pcm.writeInt16LE(Math.round(tone*edge*5300),(i+1600*start)*2);
  }
  return pcm;
}
