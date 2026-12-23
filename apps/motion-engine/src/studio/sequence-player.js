import {assetFor,includesFrame,pictures} from './sequence.js';

// Video decoders are always muted. Every selected sound is scheduled on
// one Web Audio clock, including clips that overlap the next picture.
export function sequencePlayer({draw,notice,playing}){
  const posters=new Map(),videos=new Map(),buffers=new Map(),nodes=new Set();
  let audio,epoch=0;
  function pause(){
    epoch++;
    for(const v of videos.values())v.pause();
    for(const node of nodes)node.stop();
    nodes.clear();
  }
  function sync(seq){
    const keep=new Map(seq?.assets.map(a=>[a.media,a]));
    // A jump within one file cannot seek the visible decoder without
    // interrupting playback. Allocate one alternate only for such runs.
    for(const [i,c] of (seq?.clips??[]).entries()){
      if(i&&c.asset===seq.clips[i-1].asset){
        const a=assetFor(seq,c);
        keep.set(a.media+'#next',a);
      }
    }
    for(const [id,v] of videos)if(!keep.has(id)){
      v.onloadeddata=v.onseeked=v.onerror=null;
      v.pause();v.removeAttribute('src');v.load();
      videos.delete(id);buffers.delete(id);
    }
    for(const [key,a] of keep){
      if(videos.has(key))continue;
      const v=document.createElement('video');
      v.muted=true;
      v.preload='auto';
      v.playsInline=true;
      v.onloadeddata=v.onseeked=()=>{if(!playing())draw();};
      v.onerror=()=>notice(a.name+' · 无法解码预览，请检查文件');
      videos.set(key,v);
      v.src=a.media;
    }
  }
  function buffer(a){
    if(!buffers.has(a.media)){
      audio??=new AudioContext({sampleRate:48000});
      const pending=fetch(a.media).then(r=>r.arrayBuffer()).then(b=>audio.decodeAudioData(b));
      buffers.set(a.media,pending);
    }
    return buffers.get(a.media);
  }
  async function waveform(canvas,a,s){
    try{
      const data=(await buffer(a)).getChannelData(0);
      if(!canvas.isConnected)return;
      const ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
      ctx.fillStyle='#9ae3d0';
      const scale=1600*s.count/w;
      for(let i=0;i<w;i++){
        let peak=0;
        const start=Math.floor(1600*s.from+scale*i);
        for(let j=start;j<start+scale;j+=4)peak=Math.max(peak,Math.abs(data[j]||0));
        const y=Math.min(h/2,Math.max(1,peak*h*s.gain/35));
        ctx.fillRect(i,h/2-y,1,2*y);
      }
    }catch{notice('声音预览解码失败，请检查浏览器的 AAC 支持');}
  }
  function poster(asset,clip){
    const key=asset.media+':'+clip.from;
    if(!posters.has(key)){
      if(posters.size>=48)posters.delete(posters.keys().next().value);
      posters.set(key,new Promise(resolve=>{
        const v=document.createElement('video');
        v.muted=true;
        v.onloadedmetadata=()=>v.currentTime=(clip.from+.25)/30;
        v.onerror=()=>resolve(null);
        v.onseeked=()=>{
          const tile=document.createElement('canvas');
          tile.width=128;tile.height=72;
          const scale=Math.max(128/v.videoWidth,72/v.videoHeight);
          const w=v.videoWidth*scale,h=v.videoHeight*scale;
          tile.getContext('2d').drawImage(v,(128-w)/2,(72-h)/2,w,h);
          resolve(tile.toDataURL());
          v.removeAttribute('src');v.load();
        };
        v.src=asset.media;
      }));
    }
    const img=document.createElement('img');
    img.alt='';
    posters.get(key).then(url=>{if(url)img.src=url;});
    return img;
  }
  function picture(seq,frame){
    const cuts=pictures(seq);
    const index=cuts.findIndex(c=>includesFrame(c,frame));
    if(index<0)return;
    const decoder=i=>{
      const key=assetFor(seq,cuts[i]).media;
      return (i%2&&videos.get(key+'#next'))||videos.get(key);
    };
    const clip=cuts[index],active=decoder(index);
    for(const v of videos.values())if(v!==active&&!v.paused)v.pause();
    const next=cuts[index+1];
    if(next){
      const v=decoder(index+1),time=(next.from+.2)/30;
      if(v!==active&&v.readyState>=1&&!v.seeking&&Math.abs(v.currentTime-time)>.002)v.currentTime=time;
    }
    const sec=(clip.from+frame-clip.at+.2)/30;
    const running=playing();
    if(active.readyState>=1 && Math.abs(sec-active.currentTime)>(running?.085:.002))active.currentTime=sec;
    if(running&&active.paused)active.play().catch(e=>{if(e.name!=='AbortError')notice('请检查预览播放权限');});
    if(!running&&!active.paused)active.pause();
    if(active.readyState>=2&&active.videoWidth)return active;
  }
  async function play(seq,start){
    pause();
    const token=epoch;
    const clips=seq.sounds.filter(c=>c.gain&&c.at+c.count>start);
    if(!clips.length){
      const now=performance.now();
      return ()=>start+(performance.now()-now)*.03;
    }
    const decoded=clips.map(c=>buffer(assetFor(seq,c)));
    await audio.resume();
    const samples=await Promise.all(decoded);
    if(token!==epoch)return;
    const origin=audio.currentTime+.035;
    for(const [i,c] of clips.entries()){
      const n=audio.createBufferSource(),g=audio.createGain();
      n.buffer=samples[i];g.gain.value=c.gain/100;
      n.connect(g);g.connect(audio.destination);
      const skip=Math.max(0,start-c.at);
      n.start(origin+Math.max(0,c.at-start)/30,(c.from+skip)/30,(c.count-skip)/30);
      nodes.add(n);
      n.onended=()=>nodes.delete(n);
    }
    return ()=>start+Math.max(0,audio.currentTime-origin)*30;
  }
  return {poster,pause,picture,play,sync,waveform};
}
