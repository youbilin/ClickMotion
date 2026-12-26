// Frames are relative to a single verified import window. End is exclusive.
const check=(ok,msg)=>{if(!ok)throw new Error('对白 · '+msg);};
const natural=n=>Number.isSafeInteger(n)&&n>=0;
export const endOf=p=>p.from+p.count;
export const lengthOf=picks=>picks.reduce((n,p)=>n+p.count,0);
export const targets=[300,600];
const inWindow=(p,n)=>natural(p?.from)&&natural(p.count)&&p.count>0&&endOf(p)<=n;

export function validateDialogue(s){
  const d=s.dialogue;
  if(d===undefined)return;
  const a=s.assets.find(v=>v.id===d?.asset);
  check(a&&d.proxy===a.ref.proxyDigest,'请重新选择原片');
  check(d.sourceWide===undefined||d.sourceWide===true&&s.longForm,'跨窗字幕只能在长片中使用');
  const {frameCount:n,startFrame}=d.sourceWide?{frameCount:Math.floor(d.durationMs*30/1000),startFrame:0}:a.ref;
  check(natural(d.durationMs)&&d.durationMs*30>=(n+startFrame)*1000,'原片时长无效');
  check(Array.isArray(d.lines)&&d.lines.length<=120,'字幕过多');
  for(const l of d.lines){
    check(inWindow(l,n)&&natural(l.startMs)&&natural(l.endMs)&&l.startMs<l.endMs&&l.endMs<=d.durationMs&&
      Math.max(0,Math.floor(l.startMs*30/1000)-startFrame)===l.from&&
      Math.min(n,Math.ceil(l.endMs*30/1000)-startFrame)===endOf(l)&&
      l.cutIn===(l.startMs*30<startFrame*1000)&&l.cutOut===(l.endMs*30>(startFrame+n)*1000)&&
      typeof l.text==='string'&&l.text.trim()&&l.text.length<=240&&!/[\u0000-\u001f\u007f]/.test(l.text)&&
      (l.shared===undefined||typeof l.shared==='boolean'),'字幕内容或位置无效');
  }
  check(Array.isArray(d.versions)&&d.versions.length===2&&d.versions.every(v=>Array.isArray(v)&&
    v.length<=12&&v.every(p=>inWindow(p,n))&&lengthOf(v)<=900),'每个版本最多 12 镜、30 秒');
}

// A contiguous seam on the same source doesn't split a sentence.
export function splitLines(lines,picks){
  return lines.filter(l=>picks.some((p,i)=>{
    const cut=f=>l.from<f&&f<endOf(l);
    return (cut(p.from)||p.from===l.from&&l.cutIn)&&(!i||endOf(picks[i-1])!==p.from)||
      (cut(endOf(p))||endOf(p)===endOf(l)&&l.cutOut)&&picks[i+1]?.from!==endOf(p);
  }));
}

// Grow to a fixed point for overlapping speakers and sub-frame joins.
export function whole(p,lines){
  let from=p.from,end=endOf(p);
  for(;;){
    const old=[from,end];
    for(const l of lines)if(l.from<end&&endOf(l)>from){
      check(!l.cutIn&&!l.cutOut,'字幕跨过导入边界，请扩大原片窗口');
      from=Math.min(from,l.from);
      end=Math.max(end,endOf(l));
    }
    if(from===old[0]&&end===old[1])return {from,count:end-from};
  }
}

export function quiet(activity,f){
  if(!activity)return null;
  return !activity.slice(Math.max(0,f-3),f+3).some(Boolean);
}

// Divide the source into up to four chronological sections near safe
// pauses. Within each section retain the best interval for each length.
// A small duration DP trades pacing against speech coverage and noisy cuts.
export function plan(n,lines,activity,target){
  if(n<=target&&!lines.some(l=>l.cutIn||l.cutOut))return [{from:0,count:n}];
  const safe=Array.from({length:n+1},(_,f)=>!lines.some(l=>
    l.from<f&&f<endOf(l)||l.cutIn&&f===0||l.cutOut&&f===n));
  const prefix=[0],speech=[0],first=[],last=[0];
  for(let f=0;f<n;f++){
    const covered=lines.some(l=>l.from<=f&&f<endOf(l));
    prefix.push(prefix[f]+(covered?1:0));
    last.push(covered?f+1:last[f]);
    speech.push(speech[f]+(activity?.[f]??0));
  }
  for(let f=n-1;f>=0;f--)first[f]=prefix[f+1]>prefix[f]?f:first[f+1];
  const fee=safe.map((_,f)=>quiet(activity,f)===false?80:0);
  const parts=Math.min(Math.ceil(n/150),target/150);
  const bounds=[0];
  for(let i=1;i<parts;i++){
    let best,score=Infinity;
    for(let f=bounds.at(-1)+30;f<=n-30;f++){
      const cost=Math.abs(f-n*i/parts)+fee[f]/3;
      if(safe[f]&&cost<score){best=f;score=cost;}
    }
    if(best!==undefined)bounds.push(best);
  }
  bounds.push(n);
  let states=[{score:0,picks:[]}];
  for(let i=1;i<bounds.length;i++){
    const options=[],next=[];
    for(let a=bounds[i-1];a<bounds[i];a++)if(safe[a]){
      for(let b=a+1;b<=bounds[i];b++)if(safe[b]){
        const count=b-a,covered=prefix[b]-prefix[a];
        if(count<Math.min(24,n)||lines.length&&!covered)continue;
        // Prefer balanced handles to an arbitrary earliest start. Favor
        // the opening and ending lines when speech coverage is similar.
        const imbalance=covered?Math.abs((first[a]-a)-(b-last[b])):0;
        const bookends=covered?Number(!prefix[a])+Number(prefix[b]===prefix[n]):0;
        const score=covered*2+(speech[b]-speech[a])*.5-fee[a]-fee[b]+bookends*12-
          Math.abs(count-target/(bounds.length-1))*.4-imbalance*.02;
        if(!options[count]||score>options[count].score)options[count]={score,from:a,count};
      }
    }
    for(const [total,state] of states.entries())if(state){
      if(!next[total]||next[total].score<state.score)next[total]=state;
      for(const opt of options)if(opt){
        const sum=total+opt.count,score=state.score+opt.score;
        if(!next[sum]||score>next[sum].score)
          next[sum]={score,picks:[...state.picks,{from:opt.from,count:opt.count}]};
      }
    }
    states=next;
  }
  let result=[],best=-Infinity;
  for(const [total,state] of states.entries())if(state&&total){
    const score=state.score-Math.abs(target-total)*4;
    if(score>best){best=score;result=state.picks;}
  }
  // No complete cue fits. Present the window with warnings for manual review.
  if(!result.length)return [{from:0,count:Math.min(n,target)}];
  const merged=[];
  for(const p of result){
    if(merged.length&&endOf(merged.at(-1))===p.from)merged.at(-1).count+=p.count;
    else merged.push(p);
  }
  return merged;
}

export function makeDraft(a,lines,activity,durationMs){
  return {asset:a.id,proxy:a.ref.proxyDigest,lines,durationMs,
    versions:targets.map(target=>plan(a.ref.frameCount,lines,activity,target))};
}
