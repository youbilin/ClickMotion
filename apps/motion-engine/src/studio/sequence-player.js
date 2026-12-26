import {soundCurve,gainAt} from './audio-mix.js';
import {assetFor,includesFrame,pictures} from './sequence.js';

// Video decoders are always muted. Every selected sound is scheduled on
// one Web Audio clock, including clips that overlap the next picture.
export function sequencePlayer({draw,notice,playing}){
  const posters=new Map(),videos=new Map(),buffers=new Map(),nodes=new Set();
  let audio,epoch=0,timer,live=new Set();
  const peaksCache=new Map(),waiting=[],requests=new Map();
  let activeJobs=0;
  // Thumbnails and waveform reads share a background queue. Interactive
  // playback uses the same pending request when it is already in flight.
  function drain(){
    while(activeJobs<2&&waiting.length){
      const job=waiting.shift();
      activeJobs++;
      Promise.resolve().then(job.fn).then(job.resolve,job.reject).finally(()=>{activeJobs--;drain();});
    }
  }
  function background(fn){
    return new Promise((resolve,reject)=>{waiting.push({fn,resolve,reject});drain();});
  }
  function pause(){
    epoch++;
    clearInterval(timer);
    for(const v of videos.values())v.pause();
    for(const node of nodes)node.stop();
    nodes.clear();
  }
  function release(key,v){
    v.onloadeddata=v.onseeked=v.onerror=null;
    v.pause();v.removeAttribute('src');v.load();
    videos.delete(key);
  }
  function sync(seq){
    live=new Set(seq?.assets.map(a=>a.media));
    for(const [key,v] of videos)if(!live.has(key.split('#')[0]))release(key,v);
    for(const cache of [buffers,peaksCache,posters])for(const key of cache.keys())
      if(!live.has(key.split(':')[0]))cache.delete(key);
    for(const [key,req] of requests)if(!live.has(key)){
      req.abort();requests.delete(key);
    }
  }
  function decoder(asset,key){
    if(videos.has(key))return videos.get(key);
    const v=document.createElement('video');
    v.muted=true;
    v.preload='auto';
    v.playsInline=true;
    v.onloadeddata=v.onseeked=()=>{if(!playing())draw();};
    v.onerror=()=>notice(asset.name+' · 无法解码预览，请检查文件');
    videos.set(key,v);
    v.src=asset.media;
    return v;
  }
  function buffer(a){
    const key=a.media;
    if(buffers.has(key)){
      const data=buffers.get(key);
      buffers.delete(key);buffers.set(key,data);
      return data;
    }
    audio??=new AudioContext({sampleRate:48000});
    const req=new AbortController();
    requests.set(key,req);
    const pending=fetch(key,{signal:req.signal}).then(r=>{
      if(!r.ok)throw new Error('无法读取声音副本');
      return r.arrayBuffer();
    }).then(b=>audio.decodeAudioData(b)).catch(e=>{
      if(buffers.get(key)===pending)buffers.delete(key);
      throw e;
    }).finally(()=>{
      if(requests.get(key)===req)requests.delete(key);
      for(const k of buffers.keys()){
        if(buffers.size<=5)break;
        if(!requests.has(k))buffers.delete(k);
      }
    });
    buffers.set(key,pending);
    return pending;
  }
  function envelope(a){
    if(peaksCache.has(a.media))return peaksCache.get(a.media);
    const pending=background(async()=>{
      if(!live.has(a.media))return null;
      const sound=await buffer(a);
      const peaks=new Float32Array(Math.ceil(sound.length/32));
      for(let c=0;c<sound.numberOfChannels;c++){
        const values=sound.getChannelData(c);
        for(let j=0;j<values.length;j+=2)peaks[j>>5]=Math.max(peaks[j>>5],Math.abs(values[j]));
      }
      return peaks;
    }).catch(e=>{if(peaksCache.get(a.media)===pending)peaksCache.delete(a.media);throw e;});
    peaksCache.set(a.media,pending);
    return pending;
  }
  async function waveform(canvas,a,s,seq){
    try{
      const data=await envelope(a);
      if(!data||!canvas.isConnected)return;
      const ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
      const curve=soundCurve(seq,s);
      ctx.fillStyle='#9ae3d0';
      const scale=50*s.count/w;
      for(let i=0;i<w;i++){
        let peak=0;
        const start=Math.floor(50*s.from+scale*i);
        for(let j=start;j<start+scale;j++)peak=Math.max(peak,Math.abs(data[j]||0));
        const y=Math.min(h/2,Math.max(1,peak*h*gainAt(curve,i*s.count/w)/.35));
        ctx.fillRect(i,h/2-y,1,2*y);
      }
      if(s.fadeIn||s.fadeOut||s.duckDb){
        ctx.lineWidth=2.5;ctx.strokeStyle='#ffdc9e';
        ctx.beginPath();
        for(const [f,y] of curve)ctx.lineTo(w*f/s.count,h-2-(h-4)*y/(s.gain/100||1));
        ctx.stroke();
      }
    }catch(e){if(e.name!=='AbortError'&&canvas.isConnected)notice('声音预览解码失败，请检查浏览器的 AAC 支持');}
  }
  function poster(asset,clip){
    const key=asset.media+':'+clip.from;
    if(!posters.has(key)){
      if(posters.size>=48)posters.delete(posters.keys().next().value);
      posters.set(key,background(()=>new Promise(resolve=>{
        if(!live.has(asset.media))return resolve(null);
        const v=document.createElement('video');
        v.muted=true;
        v.onloadedmetadata=()=>v.currentTime=(clip.from+.25)/30;
        const close=url=>{
          clearTimeout(timeout);v.onloadedmetadata=v.onseeked=v.onerror=null;
          v.removeAttribute('src');v.load();resolve(url);
        };
        const timeout=setTimeout(()=>close(null),10000);
        v.onerror=()=>close(null);
        v.onseeked=()=>{
          const tile=document.createElement('canvas');
          tile.width=128;tile.height=72;
          const scale=Math.max(128/v.videoWidth,72/v.videoHeight);
          const w=v.videoWidth*scale,h=v.videoHeight*scale;
          tile.getContext('2d').drawImage(v,(128-w)/2,(72-h)/2,w,h);
          close(tile.toDataURL());
        };
        v.src=asset.media;
      })));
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
    const clip=cuts[index],a=assetFor(seq,clip),next=cuts[index+1];
    // Alternate decoders inside a run of the same file. A file at the
    // start of the next run always uses its primary decoder.
    let run=index;
    while(run>0&&assetFor(seq,cuts[run-1]).media===a.media)run--;
    const alternate=(index-run)%2;
    const active=decoder(a,a.media+(alternate?'#next':''));
    let ready;
    if(next){
      const other=assetFor(seq,next);
      ready=decoder(other,other.media+(a.media===other.media&&!alternate?'#next':''));
      const time=(next.from+.2)/30;
      if(!ready.paused)ready.pause();
      if(ready.readyState>=1&&!ready.seeking&&Math.abs(ready.currentTime-time)>.002)ready.currentTime=time;
    }
    for(const [key,v] of videos)if(v!==active&&v!==ready)release(key,v);
    const sec=(clip.from+frame-clip.at+.2)/30;
    const running=playing();
    if(active.readyState>=1 && Math.abs(sec-active.currentTime)>(running?.085:.002))active.currentTime=sec;
    if(running&&active.paused)active.play().catch(e=>{if(e.name!=='AbortError')notice('请检查预览播放权限');});
    if(!running&&!active.paused)active.pause();
    if(active.readyState>=2&&active.videoWidth)return active;
  }
  // The caption editor uses the exact same sound segments as the player.
  // Resample both channels only inside the visible portion of the timeline.
  async function peaks(seq,start,end,width,mix=seq){
    const mono=new Float32Array((end-start)*1600),right=new Float32Array(mono.length);
    const values=new Float32Array(width);
    await Promise.all(seq.sounds.filter(c=>c.gain&&c.at<end&&c.at+c.count>start).map(async c=>{
      const sound=await buffer(assetFor(seq,c)),l=sound.getChannelData(0);
      const r=sound.numberOfChannels>1?sound.getChannelData(1):l;
      const begin=1600*Math.max(start,c.at),stop=1600*Math.min(end,c.at+c.count);
      const curve=soundCurve(mix,c);
      for(let i=begin;i<stop;i+=1600){
        const frame=i/1600-c.at,g=gainAt(curve,frame),step=(gainAt(curve,frame+1)-g)/1600;
        for(let j=0;j<1600;j++){
          const offset=i+j+(c.from-c.at)*1600,k=i+j-start*1600;
          mono[k]+=(l[offset]||0)*(g+j*step);
          right[k]+=(r[offset]||0)*(g+j*step);
        }
      }
    }));
    for(let i=0;i<mono.length;i++){
      const bin=Math.floor(i*width/mono.length);
      values[bin]=Math.max(values[bin],Math.abs(mono[i]),Math.abs(right[i]));
    }
    return values;
  }
  async function play(seq,start,end=Infinity,mix=seq){
    pause();
    const token=epoch;
    const clips=seq.sounds.filter(c=>c.gain&&c.at<end&&c.at+c.count>start);
    if(!clips.length){
      const now=performance.now();
      return ()=>start+(performance.now()-now)*.03;
    }
    audio??=new AudioContext({sampleRate:48000});
    await audio.resume();
    if(token!==epoch)return;
    const queue=clips.slice().sort((a,b)=>a.at-b.at);
    const first=[];
    while(queue.length&&queue[0].at<=start+30)first.push(queue.shift());
    const samples=await Promise.all(first.map(c=>buffer(assetFor(seq,c))));
    if(token!==epoch)return;
    const origin=audio.currentTime+.04;
    const clock=()=>start+Math.max(0,audio.currentTime-origin)*30;
    function schedule(c,sample){
      if(token!==epoch)return;
      const skip=Math.max(0,start-c.at,(audio.currentTime-origin)*30+start-c.at);
      const count=Math.min(c.count,end-c.at)-skip;
      if(count<=0)return;
      const n=audio.createBufferSource(),g=audio.createGain();
      n.buffer=sample;n.connect(g);g.connect(audio.destination);
      const when=origin+(c.at+skip-start)/30,curve=soundCurve(mix,c);
      g.gain.setValueAtTime(gainAt(curve,skip),when);
      for(const [at,value] of curve)if(at>skip)g.gain.linearRampToValueAtTime(value,when+(at-skip)/30);
      n.start(when,(c.from+skip)/30,count/30);
      nodes.add(n);
      n.onended=()=>{nodes.delete(n);n.disconnect();g.disconnect();};
    }
    first.forEach((c,i)=>schedule(c,samples[i]));
    function ahead(){
      if(token!==epoch)return;
      while(queue.length&&queue[0].at<=clock()+120){
        const c=queue.shift();
        buffer(assetFor(seq,c)).then(sample=>schedule(c,sample)).catch(e=>{
          if(token===epoch)notice('声音预览中断 · '+e.message);
        });
      }
      if(!queue.length)clearInterval(timer);
    }
    timer=setInterval(ahead,300);
    ahead();
    return clock;
  }
  // Measure both channels at 50 ms resolution on the original grid.
  async function activity(a,thresholdDb){
    const sound=await buffer(a),rangesMs=[];
    const channels=Array.from({length:sound.numberOfChannels},(_,i)=>sound.getChannelData(i));
    const n=2400,limit=Math.min(a.ref.frameCount*1600,sound.length),threshold=10**(thresholdDb/10);
    for(let i=0;i<limit;i+=n){
      const b=Math.min(limit,i+n);
      let max=0;
      for(const channel of channels){
        let sum=0;
        for(let k=i;k<b;k++)sum+=channel[k]**2;
        max=Math.max(max,sum/(b-i));
      }
      if(max<threshold)continue;
      const begin=Math.floor((a.ref.startFrame*1600+i)/48),end=Math.ceil((a.ref.startFrame*1600+b)/48);
      const last=rangesMs.at(-1);
      if(last&&last[1]===begin)last[1]=end;
      else rangesMs.push([begin,end]);
    }
    return {schema:'clickvideo.audio-activity/1',assetDigest:a.ref.assetDigest,
      streamIndex:a.ref.audioStream,thresholdDb,rangesMs};
  }
  return {activity,poster,pause,picture,play,sync,waveform,peaks};
}
