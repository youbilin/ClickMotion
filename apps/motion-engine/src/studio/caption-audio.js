import {assetFor,duration} from './sequence.js';
import {stamp} from './captions.js';

const $=id=>document.getElementById('cc'+id);
const label=ticks=>stamp(Math.round(ticks/30)).slice(3).replace(',','.');
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));

export function captionAudio({player,get,seekTo,change,error,pauseVideo}){
  const rail=$('Rail'),wave=$('Wave'),region=$('Region'),listen=$('Listen'),seek=$('Seek');
  const ctx=wave.getContext('2d');
  let start,end,run=0,request=0,active=false,drag,wide=false;

  function stop(){
    run++;active=false;player.pause();pauseVideo();
    $('Play').textContent='▶ 试听';
  }
  function sources(){
    const {scene:{sequence:s}}=get();
    const sounds=s.sounds.filter(c=>listen.value==='mix'||
      (listen.value==='linked'?!c.independent:c.id===listen.value));
    return {...s,sounds};
  }
  function init(){
    wide=false;drag=null;
    const {scene:{sequence:s},review}=get();
    listen.replaceChildren(new Option('成片混音','mix'),new Option('非独立原声','linked'));
    for(const c of s.sounds.filter(c=>c.independent)){
      const a=assetFor(s,c);
      listen.append(new Option(a.name+' · 流 '+a.ref.audioStream+' · '+(c.at/30).toFixed(1)+'s',c.id));
    }
    $('Trim').hidden=$('In').hidden=$('Out').hidden=review;
    $('Context').checked=$('Loop').checked=false;
  }
  function marker(){
    $('Needle').style.left=100*(+seek.value-start+.5)/(end-start)+'%';
  }
  function bounds(a,b){
    const scale=100/((end-start)*1000);
    region.style.left=scale*(a-start*1000)+'%';
    region.style.width=scale*(b-a)+'%';
    $('MarkIn').textContent='入  '+label(a);
    $('MarkOut').textContent='出  '+label(b);
    $('In').title='入点 '+label(a)+' · 拖动或用方向键微调';
    $('Out').title='出点 '+label(b)+' · 拖动或用方向键微调';
  }
  async function draw(){
    const token=++request,{width:w,height:h}=wave;
    const s=sources();
    ctx.clearRect(0,0,w,h);
    ctx.fillStyle='#3d404b';
    ctx.fillRect(0,h/2,w,1);
    for(let i=start;i<end;i++){
      const x=(i-start)*w/(end-start);
      if(i%15===0)ctx.fillRect(x,0,2,i%30?6:13);
    }
    const msg=$('Silent');
    msg.textContent='';
    if(!s.sounds.some(c=>c.gain&&c.at<end&&c.at+c.count>start)){
      msg.textContent='此处没有可听声音';return;
    }
    try{
      const peaks=await player.peaks(s,start,end,w/2,get().scene.sequence);
      if(token!==request)return;
      if(!peaks.some(v=>v>.0001))msg.textContent='此处为静音';
      for(const [i,peak] of peaks.entries()){
        const y=Math.min(h/2,Math.sqrt(peak)*h*.56);
        ctx.fillStyle=peak>1?'#ffad8b':'#9ae3d0';
        ctx.fillRect(i*2,h/2-y,1.65,2*y);
      }
    }catch{if(token===request)msg.textContent='波形解码失败，请检查 AAC 支持';}
  }
  function focus(frame){
    stop();
    const {scene,row:r}=get();
    const pad=Math.max(30,Math.ceil(r.frames*.25));
    start=wide?0:Math.max(0,r.from-pad);
    end=wide?duration(scene):Math.min(duration(scene),r.from+r.count+pad);
    $('Zoom').setAttribute('aria-pressed',wide);
    $('Zoom').textContent=wide?'本句':'整段';
    seek.min=start;seek.max=end-1;
    seek.value=frame??r.at+Math.floor(r.frames/2);
    bounds(r.start,r.end);marker();draw();
  }
  async function play(){
    if(active)return stop();
    const token=++run,{row:r}=get(),pad=$('Context').checked?15:0;
    const a=Math.max(start,r.start/1000-pad),b=Math.min(end,r.end/1000+pad);
    active=true;$('Play').textContent='■ 停止';
    seekTo(Math.floor(a));
    try{
      const clock=await player.play(sources(),a,b,get().scene.sequence);
      if(token!==run||!clock)return;
      function advance(){
        if(token!==run)return;
        const f=clock();
        if(f>=b){
          stop();
          if($('Loop').checked)play();
          else seekTo(Math.ceil(b)-1);
          return;
        }
        if(+seek.value!==Math.floor(f))seekTo(Math.floor(f));
        requestAnimationFrame(advance);
      }
      advance();
    }catch{if(token===run){stop();error('声音预览失败，请检查素材与音频解码');}}
  }
  function handle(id,field){
    const button=$(id),left=field==='start';
    button.onpointerdown=e=>{
      if(e.button!==0||drag||!get().valid)return;
      stop();
      const r=get().row;
      drag={id:e.pointerId,x:e.clientX,initial:r[field],tick:r[field]};
      button.setPointerCapture(e.pointerId);
    };
    button.onpointermove=e=>{
      if(drag?.id!==e.pointerId)return;
      const r=get().row;
      const delta=Math.round((e.clientX-drag.x)*(end-start)/rail.clientWidth);
      const lo=left?Math.max(start*1000,r.min):r.start+1000;
      const hi=left?r.end-1000:Math.min(end*1000,r.max);
      if(lo>hi)return;
      drag.tick=clamp(drag.initial+delta*1000,lo,hi);
      bounds(left?drag.tick:r.start,left?r.end:drag.tick);
      seekTo(left?Math.floor(drag.tick/1000):Math.ceil(drag.tick/1000)-1);
    };
    button.onpointerup=e=>{
      if(drag?.id!==e.pointerId)return;
      const {tick,initial}=drag;drag=null;
      if(tick!==initial)change({type:'timing',[field]:tick},+seek.value);
    };
    button.onpointercancel=()=>{drag=null;focus(+seek.value);};
    button.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      const tick=get().row[field]+(e.key==='ArrowLeft'?-1000:1000);
      change({type:'timing',[field]:tick},Math.floor((tick-(left?0:1))/1000));
    };
  }
  handle('In','start');handle('Out','end');
  $('MarkIn').onclick=()=>change({type:'timing',start:+seek.value*1000},+seek.value);
  $('MarkOut').onclick=()=>change({type:'timing',end:(+seek.value+1)*1000},+seek.value);
  $('Zoom').onclick=()=>{wide=!wide;focus(+seek.value);seekTo(+seek.value);};
  $('Play').onclick=play;
  listen.onchange=()=>{stop();draw();};
  seek.oninput=()=>{stop();seekTo(+seek.value);};
  return {init,focus,draw,marker,stop,play,active:()=>active,close:()=>{request++;drag=null;stop();}};
}
