import {makeTracker} from './region-tracker.js';
import {automatic,markRange,syncMarks} from './track-marks.js';

// A forward pass ends before any existing key. A repair fans out from a
// correction. It can replace automatic samples, never another hand key,
// a trusted stop or pixels across a known cut. Bounds are inclusive.
export function trackBounds(r,clip,start,repair){
  let lo=Math.max(clip.from,r.from,start-(repair?75:0));
  let hi=Math.min(clip.from+clip.count-1,r.from+r.count-1,start+(repair?75:150));
  for(const k of r.keys){
    if(repair&&automatic(r,k.frame)&&k.frame!==r.stop)continue;
    if(k.frame<start)lo=Math.max(lo,k.frame+1);
    if(k.frame>start)hi=Math.min(hi,k.frame-1);
  }
  if(start>r.stop)lo=Math.max(lo,r.stop+1);
  if(start<r.stop)hi=Math.min(hi,r.stop-1);
  for(const g of r.gaps??[]){
    if(g.reason!=='cut')continue;
    if(start<g.from)hi=Math.min(hi,g.from-1);
    else if(start>=g.from+g.count)lo=Math.max(lo,g.from+g.count);
    else return {lo:start,hi:start};
  }
  return {lo,hi};
}

function flag(r,clip,from,to,reason){
  // Only flag the unverified span up to the next existing sample. Keep
  // old keys outside the verified sweep, even when the new template fails.
  const ahead=from<to;
  let a=ahead?from+1:Math.max(r.from,clip.from);
  let b=ahead?Math.min(r.from+r.count,clip.from+clip.count):from;
  for(const k of r.keys){
    if(ahead&&k.frame>from)b=Math.min(b,k.frame);
    if(!ahead&&k.frame<from)a=Math.max(a,k.frame+1);
  }
  // A failed sample at an old automatic key still needs a review mark.
  a=Math.min(a,to);b=Math.max(b,to+1);
  // Only the sampled transition is a possible cut. The rest of the
  // scene stays paused without inventing more cut boundaries.
  if(reason==='cut'){
    a=ahead?from+1:to;
    b=ahead?to+1:from;
  }
  markRange(r,a,b,reason);
  const trusted=Math.max(r.from,a-1);
  r.stop=Math.min(r.stop??Infinity,trusted);
}

// The caller owns decoding and can cancel by dropping the iterator. All
// changes are private until both sweeps finish. Each direction gets its own
// template state. A lost subject on one side cannot cancel the other side.
export function* runTracking(region,clip,start,image,repair=false){
  const r=structuredClone(region);
  const anchor=r.keys.find(k=>k.frame===start);
  const {lo,hi}=trackBounds(r,clip,start,repair);
  if(!anchor||start<lo||start>hi)throw new Error('请先在镜头内选中关键帧。');
  const result={region:r,back:0,forward:0,errors:[],limited:false};
  const capacity=Math.max(30,r.keys.length);
  for(const end of [lo,hi]){
    if(start===end)continue;
    const dir=Math.sign(end-start),next=makeTracker(image,anchor);
    let f=start;
    while(f!==end){
      const frame=f+dir*Math.min(5,Math.abs(end-f));
      const keep=r.keys.filter(k=>dir*(k.frame-f)<=0||dir*(k.frame-frame)>0);
      // Leave space for at least two hand corrections on new tracks.
      if(keep.length>=capacity){result.limited=true;break;}
      const decoded=yield {frame,dir};
      let key;
      try{
        if(!decoded)throw Object.assign(new Error('解码中断，请重试。'),{reason:'decode'});
        key=next(decoded,frame);
      }catch(e){
        flag(r,clip,f,frame,e.reason??'lost');
        result.errors.push(e.message);
        break;
      }
      r.keys=[...keep,key].sort((a,b)=>a.frame-b.frame);
      markRange(r,Math.min(f,frame),Math.max(f,frame)+1);
      syncMarks(r,undefined,[frame]);
      result[dir===1?'forward':'back']++;
      f=frame;
    }
  }
  return result;
}
