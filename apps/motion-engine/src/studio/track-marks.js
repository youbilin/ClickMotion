// All frame numbers on a region use the upright proxy clock. Legacy keys
// and edited samples have no auto flag and are always treated as anchors.
export const causes={lost:'目标丢失',similar:'目标相似',cut:'疑似切镜',decode:'解码中断'};
export const automatic=(r,f)=>!!r.auto?.includes(f);
export const gapAt=(r,f)=>r.gaps?.find(g=>f>=g.from&&f<g.from+g.count);

export function validMarks(r){
  if(r.auto!==undefined&&(!Array.isArray(r.auto)||!r.auto.length||r.auto.length>r.keys.length||
    !r.auto.every((f,i)=>(!i||f>r.auto[i-1])&&r.keys.some(k=>k.frame===f))))return false;
  if(r.gaps===undefined)return true;
  let end=r.from;
  if(!Array.isArray(r.gaps)||!r.gaps.length||r.gaps.length>64)return false;
  for(const g of r.gaps){
    if(!g||Object.getPrototypeOf(g)!==Object.prototype||Object.keys(g).length!==3||
      !Number.isInteger(g.from)||g.from<end||!Number.isInteger(g.count)||g.count<1||
      typeof g.reason!=='string'||!Object.hasOwn(causes,g.reason))return false;
    end=g.from+g.count;
    if(end>r.from+r.count)return false;
  }
  return true;
}

export function visibleGaps(r,clip){
  const result=[];
  for(const g of r.gaps??[]){
    const from=Math.max(g.from,clip.from),end=Math.min(g.from+g.count,clip.from+clip.count);
    if(end>from)result.push({from,count:end-from,reason:g.reason});
  }
  return result;
}

// Replace just [from,end). A hand correction can split an uncertain run.
// Do not silently lose a review flag when a project reaches the limit.
export function markRange(r,from,end,reason){
  const parts=[];
  for(const g of r.gaps??[]){
    const to=g.from+g.count;
    if(to<=from||g.from>=end)parts.push(g);
    else{
      if(g.from<from)parts.push({...g,count:from-g.from});
      if(to>end)parts.push({...g,from:end,count:to-end});
    }
  }
  if(reason&&end>from)parts.push({from,count:end-from,reason});
  const gaps=[];
  for(const g of parts.sort((a,b)=>a.from-b.from)){
    const p=gaps.at(-1);
    if(p&&p.reason===g.reason&&p.from+p.count===g.from)p.count+=g.count;
    else gaps.push({...g});
  }
  if(gaps.length>64)throw new Error('待核对区间过多，请先核对已有区间。');
  if(gaps.length)r.gaps=gaps;
  else delete r.gaps;
}

export function syncMarks(r,manual,added=[]){
  const auto=new Set([...(r.auto??[]),...added]);
  const frames=r.keys.map(k=>k.frame).filter(f=>f!==manual&&auto.has(f));
  // Keep provenance even if the creator trims away every manual key.
  if(frames.length)r.auto=frames;
  else delete r.auto;
  if(r.stop!==undefined&&(r.stop<r.from||r.stop>=r.from+r.count))delete r.stop;
  const gaps=visibleGaps(r,r);
  if(gaps.length)r.gaps=gaps;
  else delete r.gaps;
  // A corrected box cannot confirm where the scene actually changed.
  if(manual!==undefined&&gapAt(r,manual)?.reason!=='cut')markRange(r,manual,manual+1);
}

export function trackSummary(c){
  return c.protect?.regions.flatMap((r,i)=>{
    const rest=visibleGaps(r,c).reduce((n,g)=>n+g.count,0);
    const keys=r.keys.filter(k=>k.frame>=c.from&&k.frame<c.from+c.count);
    const auto=keys.filter(k=>automatic(r,k.frame)).length;
    return auto||rest?[{region:i+1,manual:keys.length-auto,auto,review:rest}]:[];
  })??[];
}
