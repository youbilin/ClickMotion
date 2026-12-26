import {setupSearch} from './recording.js';
import {planProxyWindows} from '../../../../packages/cvcap/src/media-proxy.js';
import {checkReel,reelLimit,duration} from './sequence.js';

const $=id=>document.getElementById(id);
const make=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
const clock=f=>Math.floor(f/1800)+':'+String(Math.floor(f/30)%60).padStart(2,'0')+'.'+String(f%30).padStart(2,'0');
const seconds=f=>Number((f/30).toFixed(3));
const sum=ranges=>ranges.reduce((n,[a,b])=>n+b-a,0);

export function setupReel({getScene,append,restore}){
  const media=$('media'),video=$('sample'),list=$('reelList'),msg=$('message');
  let owner,source,label,frames,active=false,ranges=[],request,until;
  const first=()=>Math.round($('start').valueAsNumber*30);
  const last=()=>Math.round($('end').valueAsNumber*30);
  const length=()=>owner.sequence?duration(owner):0;
  const stream=()=>$('audio').value==='mute'?'mute':Number($('audio').value);
  function plan(items){
    if(!$('audio').value)throw new Error('请选择声音或静音');
    const p=planProxyWindows(items,{frames,handles:+$('handles').value});
    checkReel(owner.sequence,p.windows.length,p.cuts.length,stream()==='mute'?0:p.cuts.length,length()+p.frames);
    return p;
  }
  const search=setupSearch(set);
  function marker(a,b){
    const mark=make('i','');
    mark.style.left=100*a/frames+'%';mark.style.width=100*(b-a)/frames+'%';
    return mark;
  }
  function set(a,b){
    $('start').value=seconds(a);$('end').value=seconds(b);
    video.pause();until=null;video.currentTime=a/30;render();
  }
  function render(){
    if(!active)return;
    const a=first(),b=last();
    const valid=Number.isInteger(a)&&Number.isInteger(b)&&a>=0&&b>a&&b<=frames;
    $('reelMap').replaceChildren(...ranges.map(([a,b])=>marker(a,b)));
    if(valid)$('reelMap').append(marker(a,b));
    $('reelSpan').textContent=valid?clock(a)+' – '+clock(b)+'  /  '+((b-a)/30).toFixed(2)+' 秒':'请调整出入点';
    $('reelAdd').disabled=!valid||!!request;
    $('reelTotal').textContent=ranges.length+' 段　'+(sum(ranges)/30).toFixed(2)+' 秒';
    $('reelApply').disabled=true;
    if(!request){
      msg.textContent='原片静音预览。点击刻度定位，时间按 分:秒.帧 显示，点击片段可回看。';
      if(ranges.length)try{
        const p=plan(ranges);
        msg.textContent=p.windows.length+' 个预览窗口 · '+p.cuts.length+' 个镜头 · 放入后 '+((p.frames+length())/30).toFixed(2)+' 秒 / '+reelLimit/30+' 秒';
        $('reelApply').disabled=false;
      }catch(e){msg.textContent=e.message;}
    }
    list.replaceChildren(...ranges.map(([a,b],i)=>{
      const row=make('div','');
      const button=(text,title,fn,disabled=false)=>{
        const el=make('button',text);
        el.disabled=!!request||disabled;el.title=title;el.setAttribute('aria-label',title);el.onclick=fn;
        row.append(el);
      };
      button((i+1)+'　'+clock(a)+' → '+clock(b),'播放第 '+(i+1)+' 段',()=>{
        set(a,b);until=b/30;video.play().catch(()=>{msg.textContent='请手动播放原片';});
      });
      const move=j=>{[ranges[j],ranges[i]]=[ranges[i],ranges[j]];render();};
      button('↑','上移',()=>move(i-1),i===0);
      button('↓','下移',()=>move(i+1),i===ranges.length-1);
      button('×','移除',()=>{ranges.splice(i,1);render();});
      return row;
    }));
  }
  function mode(value){
    active=value;
    media.classList.toggle('reel',active);
    $('reelPanel').hidden=!active;
    $('preview').hidden=$('place').hidden=active;
    $('reelOpen').textContent=active?'返回单段':'多段选取 · 长片';
    if(!active)return;
    restore();
    video.muted=true;
    render();
  }
  $('reelOpen').onclick=()=>{mode(!active);if(!active)restore();};
  $('reelAdd').onclick=()=>{
    const pair=[first(),last()];
    try{plan([...ranges,pair]);}
    catch(e){msg.textContent=e.message;return;}
    ranges.push(pair);render();list.scrollTop=list.scrollHeight;
  };
  $('reelMarkIn').onclick=()=>{
    const a=Math.min(frames-1,Math.floor(video.currentTime*30));
    set(a,last()>a?last():Math.min(frames,a+150));
  };
  $('reelMarkOut').onclick=()=>{
    const b=Math.min(frames,Math.floor(video.currentTime*30)+1);
    set(first()<b?first():Math.max(0,b-150),b);
  };
  $('reelMap').onclick=e=>{
    const b=e.currentTarget.getBoundingClientRect();
    const a=Math.min(frames-1,Math.max(0,Math.floor((e.clientX-b.left)/b.width*frames)));
    set(a,Math.min(frames,a+150));
  };
  for(const [id,fraction] of [['reelHead',0],['reelMid',.5],['reelTail',1]])$(id).onclick=()=>{
    const a=Math.floor(Math.max(0,frames-150)*fraction);
    set(a,Math.min(frames,a+150));
  };
  video.ontimeupdate=()=>{
    if(!active)return;
    $('reelClock').textContent=clock(Math.floor(video.currentTime*30))+' / '+clock(frames);
    if(until&&video.currentTime>=until){video.pause();until=null;}
  };
  function busy(value){
    for(const id of ['start','end','handles','audio','reelOpen','reelMarkIn','reelMarkOut','reelMap','reelHead','reelMid','reelTail','reelSubtitle','reelTiming'])$(id).disabled=value;
  }
  $('reelApply').onclick=async()=>{
    if(request)return;
    const data={name:label,source:source.source,assetDigest:source.inventory.assetDigest,ranges,
      handles:+$('handles').value,audioStream:stream()};
    const controller=request=new AbortController();
    busy(true);video.pause();render();
    msg.textContent='正在生成所选窗口，关闭窗口可取消…';
    try{
      data.recording=search.get();
      const sidecar=$('reelSubtitle').files[0];
      if(sidecar){
        if(sidecar.size>524288)throw new Error('请选择不超过 512 KB 的 SRT 或 WebVTT');
        data.subtitles=await sidecar.text();
      }
      const res=await fetch('reel',{method:'POST',body:JSON.stringify({data}),
        headers:{'Content-Type':'application/json'},signal:controller.signal});
      const out=await res.json();
      if(request!==controller||!media.open)return;
      if(!res.ok)throw new Error(out.error);
      if(owner.id!==getScene().id||owner.revision!==getScene().revision)throw new Error('工程已变化，请重新打开素材');
      append(out);media.close();
    }catch(e){
      if(request===controller){request=null;busy(false);render();msg.textContent=e.message;}
    }
  };
  return {
    init(data,scene,name,available,on){
      source=data;owner=scene;label=name;frames=Math.floor(data.videoEndMs*30/1000);ranges=[];
      search.init(source,frames);
      $('reelSubtitleLabel').hidden=!!owner?.sequence?.dialogue;
      $('reelOpen').hidden=!available;mode(available&&on);
    },
    update(){if(!active)return false;video.pause();until=null;if(first()>=0&&first()<frames)video.currentTime=first()/30;render();return true;},
    close(){request?.abort();request=null;until=null;busy(false);mode(false);}
  };
}
