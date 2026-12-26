import {projectAudioActivity,projectDeliveryTiming} from '../../../../packages/cvcap/src/media-proxy.js';
import {validSize,validateRegions,pinned,dimensions} from './regions.js';
import {validateSelects} from './selects.js';
import {validateDialogue} from './dialogue.js';
import {validateCaptions,reconcileCaptions} from './captions.js';
export {framing,dimensions,aspectOf} from './regions.js';

// Frame intervals are always half-open, on the 30 fps project clock.
// Picture is magnetic. Sounds and graphics keep their own timeline positions.
export const limit=900; // Proxy size on the source clock.
export const reelLimit=5400;
export const maxFrames=s=>s?.longForm?reelLimit:limit;
export function checkReel(s,nWindows,nCuts,nSounds,frames){
  requireValue((s?.assets.length??0)+nWindows<=24&&(s?.clips.length??0)+nCuts<=36&&
    (s?.sounds.length??0)+nSounds<=40,'长片最多 24 个窗口、36 个镜头和 40 段声音');
  requireValue(frames<=reelLimit,'长片时间线最多 3 分钟');
}
const uuid=id=>typeof id==='string' && /^[0-9a-f-]{36}$/.test(id);
const natural=v=>Number.isSafeInteger(v)&&v>=0;
const requireValue=(ok,msg)=>{if(!ok)throw new Error('剪辑 · '+msg);};
export const duration=t=>t.sequence?t.sequence.clips.reduce((sum,c)=>sum+c.count,0):(t.canvasFrames??180);
export function at(o,f) {
  const b=o.keys.findIndex(k=>k.frame>=f);
  if (b<0) return o.keys.at(-1) || o;
  if (b===0) return o.keys[0];
  const a=o.keys[b-1], z=o.keys[b], u=(f-a.frame)/(z.frame-a.frame);
  return {x:a.x+(z.x-a.x)*u,y:a.y+(z.y-a.y)*u};
}

export const includesFrame=(c,f)=>f>=c.at && f<c.at+c.count;
export const assetFor=(seq,c)=>seq.assets.find(a=>a.id===c.asset);
export function pictures(seq){
  let cursor=0;
  return seq.clips.map(c=>{
    const at=cursor;
    cursor+=c.count;
    return {...c,at};
  });
}
export function sourcesAt(seq,f){
  return [...pictures(seq),...seq.sounds].filter(c=>includesFrame(c,f)).map(c=>{
    const asset=assetFor(seq,c),offset=c.from+f-c.at;
    return {id:c.id,kind:c.crop?'video':'audio',asset,offset,sourceFrame:asset.ref.startFrame+offset};
  });
}

export function appendAsset(t,asset,from,count,sound=true){
  if(!t.sequence){
    requireValue(!t.series&&!t.clip,'请先移除单段底片或新建工程');
    t.sequence={aspect:t.aspect??'landscape',assets:[],clips:[],sounds:[]};
    delete t.aspect;delete t.canvasFrames;
  }
  const seq=t.sequence;
  const at=duration(t);
  if(!seq.assets.some(a=>a.id===asset.id))seq.assets.push(asset);
  const c={asset:asset.id,from,count};
  const id=crypto.randomUUID();
  seq.clips.push({...c,id,crop:{landscape:[50,50],portrait:[50,50]}});
  if(sound && asset.ref.audioStream!=='mute')seq.sounds.push({...c,id:crypto.randomUUID(),at,gain:80});
  seq.focus=id;
}

export function appendReel(t,{assets,cuts,dialogue,recording}){
  const start=duration(t);
  if(!cuts.length)throw new Error('请先选择片段');
  const first=t.sequence?.clips.length??0;
  for(const {window,from,count} of cuts)appendAsset(t,assets[window],from,count);
  t.sequence.longForm=true;
  if(recording)(t.sequence.recordings??={})[assets[0].ref.assetDigest]=recording;
  if(dialogue){
    requireValue(!t.sequence.dialogue&&!t.sequence.captions,'已有对白，请保留当前字幕或另建作品');
    t.sequence.dialogue=dialogue;
    t.sequence.captions={burn:true,edits:[]};
  }
  t.sequence.focus=t.sequence.clips[first].id;
  checkReel(t.sequence,0,0,0,duration(t));
  return first?start:0;
}

// Move only exact, unambiguous sync sound with an opted-in picture swap.
// Let reconcileCuts reject movement of a locked clip or audio item.
export function movePicture(s,index,dir,linked=false){
  const before=pictures(s);
  requireValue((dir===1||dir===-1)&&before[index]&&before[index+dir],'镜头位置无效');
  // Resolve both links before moving either. Repeated identical takes
  // would otherwise appear to have duplicate sound at the second slot.
  const links=new Map();
  if(linked)for(const i of [index,index+dir]){
    const c=before[i];
    const matches=s.sounds.filter(a=>!a.independent&&a.asset===c.asset&&a.from===c.from&&a.count===c.count&&a.at===c.at);
    requireValue(matches.length<=1,'有重叠原声，请先标明独立音轨');
    if(matches.length)links.set(c.id,matches[0]);
  }
  const [moved]=s.clips.splice(index,1);
  s.clips.splice(index+dir,0,moved);
  for(const c of pictures(s))if(links.has(c.id))links.get(c.id).at=c.at;
}

// Explicit links move a timed layer and all its position keys together.
// Existing R5 layers keep absolute times. Never silently orphan a link.
export function reconcileCuts(before,after){
  if(!before.sequence||!after.sequence)return;
  reconcileCaptions(before.sequence,after.sequence);
  const old=pictures(before.sequence),next=pictures(after.sequence);
  const byId=new Map(next.map(c=>[c.id,c]));
  const layers=after.shots[0].objects;
  for(const c of after.sequence.clips){
    const prior=old.find(v=>v.id===c.id);
    if(c.actionShare&&(!prior||prior.asset!==c.asset||prior.from!==c.from||prior.count!==c.count))delete c.actionShare;
    if(!prior?.protect||prior.asset===c.asset)continue;
    delete c.protect;
    delete c.camera;
    for(const aspect of ['landscape','portrait'])if(!pinned(prior,aspect))c.crop[aspect]=[50,50];
  }
  for(const o of layers){
    for(const style of Object.values(o.layout??{})){
      if(!style.cuts)continue;
      for(const id of Object.keys(style.cuts)){
        const c=byId.get(id);
        if(!c||!o.locked&&!style.manual&&old.find(v=>v.id===id)?.asset!==c.asset)delete style.cuts[id];
      }
      if(!Object.keys(style.cuts).length)delete style.cuts;
    }
  }
  for(const o of layers){
    if(!o.follow)continue;
    const previous=old.find(c=>c.id===o.follow),clip=byId.get(o.follow);
    requireValue(clip,'请先解除图层对该镜头的跟随');
    if(!previous||previous.at===clip.at)continue;
    requireValue(!o.locked,'跟随镜头的图层已锁定');
    const delta=clip.at-previous.at;
    o.span.at+=delta;
    for(const k of o.keys)k.frame+=delta;
    if(o.kind==='model')for(const k of o.orbit)k.frame+=delta;
  }
  const collections=[[old,next],[before.sequence.sounds,after.sequence.sounds],[before.shots[0].objects,layers]];
  for(const [prior,current] of collections){
    for(const item of prior.filter(v=>v.locked)){
      const now=current.find(v=>v.id===item.id);
      requireValue(now && JSON.stringify({...now,locked:true})===JSON.stringify(item),'请先解除锁定');
    }
  }
}

export function validateSequence(t){
  const s=t.sequence;
  if(s==null)return;
  requireValue(!t.series && !t.clip && ['landscape','portrait'].includes(s.aspect),'工程类型或画幅不兼容');
  requireValue([undefined,true].includes(s.longForm)&&Array.isArray(s.assets)&&Array.isArray(s.clips)&&
    s.clips.length>=1&&Array.isArray(s.sounds),'请检查镜头和声音列表');
  if(s.longForm)checkReel(s,0,0,0,duration(t));
  else requireValue(s.assets.length<=12&&s.clips.length<=12&&s.sounds.length<=16,'最多 12 个素材、12 个镜头和 16 段声音');
  const ids=new Set(t.shots[0].objects.map(o=>o.id));
  function unique(id){
    requireValue(uuid(id)&&!ids.has(id),'标识无效或重复');
    ids.add(id);
  }
  for(const a of s.assets){
    unique(a.id);
    const r=a.ref;
    if(a.activity)projectAudioActivity(a.activity,r,{at:0,from:0,count:r.frameCount});
    requireValue(a.size===undefined||validSize(a.size),'素材尺寸无效');
    requireValue(typeof a.name==='string' && a.name.trim() && a.name.length<=80 &&
      [a.source,a.media].every(v=>typeof v==='string' && /^[0-9a-f-]{36}\.mp4$/.test(v)) &&
      r?.schema==='clickvideo.media-proxy/1' && r.fps===30 &&
      [r.assetDigest,r.proxyDigest].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)) &&
      natural(r.startFrame) && natural(r.frameCount) && r.frameCount>0 && r.frameCount<=limit &&
      natural(r.videoStream) && (natural(r.audioStream)||r.audioStream==='mute'),'素材信息无效');
  }
  if(s.recordings!==undefined){
    requireValue(s.recordings&&typeof s.recordings==='object'&&!Array.isArray(s.recordings),'录屏索引格式错误');
    for(const [digest,data] of Object.entries(s.recordings)){
      const asset=s.assets.find(a=>a.ref.assetDigest===digest);
      requireValue(asset&&data?.videoSha256===digest,'录屏索引来源不符');
      projectDeliveryTiming(data,asset.ref,{from:0,count:1,at:0});
    }
    for(const c of pictures(s)){
      const a=assetFor(s,c),data=s.recordings[a?.ref.assetDigest];
      if(data)projectDeliveryTiming(data,a.ref,c);
    }
  }
  validateSelects(s);
  validateDialogue(s);
  const length=duration(t);
  requireValue(length<=maxFrames(s),'普通成片最长 30 秒，可从原片多选进入长片模式');
  for(const o of t.shots[0].objects){
    if(o.follow!==undefined)requireValue(o.span&&s.clips.some(c=>c.id===o.follow),'跟随的镜头或图层时间无效');
  }
  for(const c of [...s.clips,...s.sounds]){
    requireValue(c.locked===undefined||typeof c.locked==='boolean','锁定状态无效');
    unique(c.id);
    const a=assetFor(s,c);
    requireValue(a && natural(c.from) && natural(c.count) && c.count>0 &&
      c.from+c.count<=a.ref.frameCount,'入点或时长超出素材范围');
    if(s.clips.includes(c)){
      validateRegions(c,a);
      for(const aspect of ['landscape','portrait']){
        const pair=c.crop?.[aspect];
        requireValue(Array.isArray(pair)&&pair.length===2&&pair.every(n=>natural(n)&&n<=100),'取景位置应在 0–100 之间');
      }
    }else{
      requireValue((c.guide===undefined||typeof c.guide==='boolean')&&
        (c.duckSource===undefined||['activity','dialogue'].includes(c.duckSource))&&
        [c.attack,c.release].every(v=>v===undefined||natural(v)&&v>=1&&v<=90),'音量引导或过渡时间无效');
      requireValue([c.fadeIn,c.fadeOut].every(n=>n===undefined||natural(n))&&
        (c.fadeIn??0)+(c.fadeOut??0)<=c.count&&
        (c.duckDb===undefined||c.independent&&natural(c.duckDb)&&c.duckDb<=30),
        '淡入和淡出之和应在音段时长内，配乐避让仅用于独立音轨，范围为 0–30 dB');
      requireValue((c.independent===undefined||typeof c.independent==='boolean') &&
        !c.crop && c.camera===undefined && a.ref.audioStream!=='mute' && natural(c.at) && c.at+c.count<=length &&
        natural(c.gain) && c.gain<=100,'请检查音轨、音量或声音出点，声音须在成片内');
    }
  }
  validateCaptions(s);
  requireValue(s.focus==null||ids.has(s.focus),'选中对象已不存在');
}

export function projectPoint(t,x,y,inverse=false){
  const [w,h]=dimensions(t);
  return inverse?[x*1280/w,y*720/h]:[x*w/1280,y*h/720];
}

// Keep independently mixed sounds on their absolute clock. Split only
// aligned originals, with the same gain at the new boundary.
export function splitPicture(t,at){
  const seq=t.sequence;
  const index=pictures(seq).findIndex(c=>c.at<at&&includesFrame(c,at));
  requireValue(index>=0,'请将指针放在镜头内部');
  const before=pictures(seq)[index],left=seq.clips[index],length=at-before.at;
  requireValue(!left.locked,'请先解除镜头锁定');
  const right={...structuredClone(left),id:crypto.randomUUID(),from:left.from+length,count:left.count-length};
  for(const c of seq.sounds.slice()){
    if(c.independent||c.asset!==left.asset||c.at!==before.at||c.from!==left.from||c.count!==left.count)continue;
    requireValue(!c.locked,'对应的原声已锁定');
    requireValue((c.fadeIn??0)<=length&&(c.fadeOut??0)<=right.count,'请移出淡入淡出区间后再拆分');
    const tail={...c,id:crypto.randomUUID(),from:right.from,at,count:right.count};
    delete tail.fadeIn;delete c.fadeOut;c.count=length;
    seq.sounds.push(tail);
  }
  for(const o of t.shots[0].objects){
    if(o.follow===left.id&&o.span.at>=at)o.follow=right.id;
    for(const style of Object.values(o.layout??{})){
      if(style.cuts?.[left.id])style.cuts[right.id]=structuredClone(style.cuts[left.id]);
    }
  }
  left.count=length;
  seq.clips.splice(index+1,0,right);
  seq.focus=right.id;
}
