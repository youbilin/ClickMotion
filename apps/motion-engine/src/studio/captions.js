import {projectProxyCue} from '../../../../packages/cvcap/src/media-proxy.js';

const check=(ok,msg)=>{if(!ok)throw new Error(msg);};
const plain=v=>typeof v==='string'&&v.trim()&&v.length<=240&&!/[\u0000-\u001f\u007f]/.test(v);
const fields=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const edited=v=>v.text!==undefined||v.landscape||v.portrait;
const key=(clip,line)=>clip+'/'+line;
const anchor=r=>({clip:r.clips[0],line:r.line});
const refKey=v=>key(v.clip,v.line);
const order=(a,b)=>a.start-b.start||a.line-b.line;

// A run may contain multiple shots but never a source jump or a repeated take.
// Work in proxy ticks (1000 per frame), without rounding partial source cues.
export function dialogueOffset(s,c){
  const d=s.dialogue;
  if(!d.sourceWide)return c.asset===d.asset?c.from:null;
  const ref=s.assets.find(a=>a.id===d.asset).ref,source=s.assets.find(a=>a.id===c.asset).ref;
  return ref.assetDigest===source.assetDigest&&ref.audioStream===source.audioStream&&ref.videoStream===source.videoStream?
    source.startFrame+c.from:null;
}

function occurrences(s){
  const d=s?.dialogue;
  if(!d?.lines.length)return [];
  const base=s.assets.find(a=>a.id===d.asset).ref;
  const ref=d.sourceWide?{...base,startFrame:0,frameCount:Math.floor(d.durationMs*30/1000)}:base;
  const runs=[],rows=[];
  let at=0;
  for(const clip of s.clips){
    const c={...clip,from:dialogueOffset(s,clip)},last=runs.at(-1);
    if(c.from!==null){
      if(last&&last.at+last.count===at&&last.from+last.count===c.from){
        last.count+=c.count;
        last.pieces.push(c);
      }else runs.push({...c,at,pieces:[c]});
    }
    at+=c.count;
  }
  for(const run of runs){
    const origin=(run.at-run.from)*1000;
    for(const [line,cue] of d.lines.entries()){
      const hit=projectProxyCue(ref,[cue.startMs,cue.endMs],run);
      if(!hit)continue;
      const clips=run.pieces.filter(c=>c.from*1000+origin<hit.end&&(c.from+c.count)*1000+origin>hit.start);
      rows.push({...hit,line,clips:clips.map(c=>c.id),text:cue.text,original:cue.text,
        run:run.id,origin,min:run.at*1000,max:(run.at+run.count)*1000});
    }
  }
  return rows.sort(order);
}

function display(r,i){
  const end=Math.max(1,Math.round(r.end/r.timeScale)),start=Math.min(end-1,Math.round(r.start/r.timeScale));
  const from=Math.floor(r.start/1000),to=Math.ceil(r.end/1000);
  const at=Math.min(to-1,Math.ceil((r.start-500)/1000));
  return {...r,id:i+1,ms:[start,end],from,count:to-from,at,shared:r.shared===true,
    frames:Math.max(1,Math.ceil((r.end-500)/1000)-at)};
}

export function captionRows(s){
  const original=occurrences(s),track=s?.captions;
  if(!track)return original.map(display);
  const edits=new Map(track.edits.map(v=>[refKey(v),v]));
  const base=new Map(original.map(r=>[refKey(anchor(r)),r]));
  const result=[];
  for(const [group,g] of (track.groups??[]).entries()){
    const sources=g.refs.map(v=>base.get(refKey(v)));
    const first=sources[0];
    check(sources.every(r=>r&&r.run===first.run),'字幕轨 · 手改句跨越了不连续的镜头');
    for(const ref of g.refs)check(base.delete(refKey(ref))&&!edits.has(refKey(ref)),'字幕轨 · 重复引用');
    const original=sources.map(r=>r.original).join(' ');
    const clips=[...new Set(sources.flatMap(r=>r.clips))];
    for(const [part,p] of g.parts.entries()){
      const start=p.start+first.origin,end=p.end+first.origin;
      check(start>=first.min&&end<=first.max,'字幕轨 · 校时超出连续镜头');
      result.push({...first,...p,group,part,clips,original,start,end,
        min:part?g.parts[part-1].end+first.origin:first.min,
        max:part+1<g.parts.length?g.parts[part+1].start+first.origin:first.max,
        cutOut:sources.at(-1).cutOut});
    }
  }
  for(const [k,r] of base){
    const edit=edits.get(k);
    if(edit)edits.delete(k);
    result.push({...r,...edit});
  }
  check(!edits.size,'字幕轨 · 引用已不存在');
  return result.sort(order).map(display);
}

function style({landscape,portrait,shared}){
  return {...(landscape&&{landscape}),...(portrait&&{portrait}),...(shared&&{shared:true})};
}
export function putCaption(s,row,{text,landscape,portrait,shared}){
  const track=s.captions??={burn:true,edits:[]};
  const values=style({landscape,portrait,shared});
  if(row.group!==undefined){
    const parts=track.groups[row.group].parts,{start,end}=parts[row.part];
    parts[row.part]={start,end,text:text??row.text,...values};
    return;
  }
  const {clip,line}=anchor(row);
  track.edits=track.edits.filter(v=>v.clip!==clip||v.line!==line);
  const entry={clip,line,...values};
  if(text!==undefined&&text!==row.original)entry.text=text;
  if(edited(entry)||shared)track.edits.push(entry);
}

export function validateCaptions(s){
  const track=s.captions;
  if(track===undefined)return;
  const valid=ok=>check(ok,'字幕轨 · 请检查句子、镜头和位置');
  const reference=e=>typeof e.clip==='string'&&Number.isInteger(e.line);
  const appearance=e=>(e.shared===undefined||e.shared===true)&&
    [e.landscape,e.portrait].every(p=>p===undefined||['top','bottom'].includes(p));
  valid(s.dialogue?.lines.length&&fields(track,['burn','edits','groups'])&&typeof track.burn==='boolean'&&
    Array.isArray(track.edits)&&track.edits.length<=1440&&
    (track.groups===undefined||Array.isArray(track.groups)&&track.groups.length<=1440));
  const unique=new Set();
  for(const e of track.edits){
    valid(fields(e,['clip','line','text','landscape','portrait','shared'])&&reference(e)&&
      (e.text===undefined||plain(e.text))&&appearance(e)&&!unique.has(refKey(e)));
    unique.add(refKey(e));
  }
  let total=0;
  for(const g of track.groups??[]){
    valid(fields(g,['refs','parts'])&&Array.isArray(g.refs)&&g.refs.length&&g.refs.length<=120&&
      Array.isArray(g.parts)&&g.parts.length&&(total+=g.parts.length)<=1440);
    for(const ref of g.refs)valid(fields(ref,['clip','line'])&&reference(ref));
    let end=0;
    for(const p of g.parts){
      valid(fields(p,['start','end','text','landscape','portrait','shared'])&&plain(p.text)&&appearance(p)&&
        Number.isInteger(p.start)&&Number.isInteger(p.end)&&p.start>=end&&p.start<p.end&&p.end<=(s.dialogue.sourceWide?s.dialogue.durationMs*30:900000));
      end=p.end;
    }
  }
  captionRows(s);
}

// Store only modified groups. Keep references to every original sentence,
// even when one output sentence now contains words from multiple originals.
function materialize(track,r){
  if(r.group!==undefined)return track.groups[r.group];
  const ref=anchor(r);
  track.edits=track.edits.filter(e=>refKey(e)!==refKey(ref));
  const g={refs:[ref],parts:[{start:r.start-r.origin,end:r.end-r.origin,text:r.text,...style(r)}]};
  (track.groups??=[]).push(g);
  return g;
}

// All structural edits are atomic, including a failed join or timing drag.
// Return the new selection after sorting by output time.
export function refineCaption(s,id,action){
  const rows=captionRows(s),r=rows[id-1],other=rows[id];
  check(r,'请先选择一句字幕');
  const track=structuredClone(s.captions??{burn:true,edits:[]});
  const g=materialize(track,r);
  let part=r.part??0;
  const p=g.parts[part];
  delete p.shared;
  switch(action.type){
    case 'timing': {
      const {start=r.start,end=r.end}=action;
      check(Number.isInteger(start)&&Number.isInteger(end)&&start>=r.min&&end<=r.max&&end-start>=1000,
        '请保留至少一帧，且不要越过剪口或相邻分句');
      p.start=start-r.origin;p.end=end-r.origin;
      break;
    }
    case 'split': {
      const {tick,index}=action;
      check(Number.isInteger(tick)&&tick-r.start>=1000&&r.end-tick>=1000,'请把播放线放在句中，两侧至少各留一帧');
      const left=p.text.slice(0,index),right=p.text.slice(index);
      check(plain(left)&&plain(right)&&[...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(p.text)]
        .some(v=>v.index===index),'请在两个字之间放置文字光标');
      g.parts.splice(part,1,{...p,text:left,end:tick-r.origin},{...p,text:right,start:tick-r.origin});
      part++;
      break;
    }
    case 'join': {
      check(other&&other.run===r.run&&other.start>=r.end,'只能合并同一连续镜头中不重叠的相邻句');
      const next=materialize(track,other),j=other.part??0,q=next.parts[j];
      if(g!==next){
        check(part===g.parts.length-1&&j===0,'请先合并组内相邻分句');
        g.refs.push(...next.refs);
        g.parts.push(...next.parts);
        track.groups.splice(track.groups.indexOf(next),1);
      }else check(j===part+1,'请选择相邻分句');
      for(const mode of ['portrait','landscape']){
        check(!p[mode]||!q[mode]||p[mode]===q[mode],'两句的固定位置不同，请先统一位置');
        if(q[mode])p[mode]=q[mode];
      }
      const gap=/[a-z0-9]$/i.test(p.text)&&/^[a-z0-9]/i.test(q.text)&&g!==next?' ':'';
      p.text+=gap+q.text;p.end=q.end;
      check(plain(p.text),'合并后的文字不能超过 240 个字符');
      g.parts.splice(part+1,1);
      break;
    }
    case 'reset':
      track.groups.splice(track.groups.indexOf(g),1);
      if(!track.groups.length)delete track.groups;
      break;
    default: throw new Error('未知字幕操作');
  }
  const proposed={...s,captions:track};
  validateCaptions(proposed);
  const nextRows=captionRows(proposed),group=track.groups?.indexOf(g);
  const match=nextRows.find(v=>action.type==='reset'?refKey(anchor(v))===refKey(g.refs[0]):
    v.group===group&&v.part===part);
  check(match,'无法定位这句字幕');
  s.captions=track;
  return match.id;
}

export function reconcileCaptions(before,s){
  if(!before.captions||!s.captions)return;
  const binding=v=>JSON.stringify([v.dialogue?.asset,v.dialogue?.proxy,v.dialogue?.sourceWide,
    v.dialogue?.lines.map(l=>[l.startMs,l.endMs,l.text]),v.clips.map(c=>[c.id,c.asset,c.from,c.count])]);
  if(binding(before)===binding(s))return;
  const old=occurrences(before),next=occurrences(s),used=new Set(),rows=captionRows(before);
  const a=before.dialogue,b=s.dialogue;
  const track={burn:s.captions.burn,edits:[]};
  function conflict(row){
    const err=new Error('字幕轨 · 第 '+row.id+' 句（第 '+row.at+' 帧）有手工修改，请先还原或保留完整镜头');
    err.caption={reason:'CAPTION_EDIT',id:row.clips[0],at:row.at,row:row.id};
    throw err;
  }
  function rebind(ref,displayed){
    const row=old.find(v=>refKey(anchor(v))===refKey(ref));
    const cue=a.lines[row.line],other=b?.lines[row.line];
    const same=a.asset===b?.asset&&a.proxy===b.proxy&&a.sourceWide===b.sourceWide&&other?.startMs===cue.startMs&&
      other.endMs===cue.endMs&&other.text===cue.text;
    const uses=same?next.filter(v=>v.line===row.line):[];
    const matches=uses.filter(v=>v.clips.some(id=>row.clips.includes(id)));
    if(!matches.length&&uses.length===1&&!row.cutIn&&!row.cutOut&&!uses[0].cutIn&&!uses[0].cutOut&&
      old.filter(v=>v.line===row.line).length===1&&
      uses[0].clips.every(id=>!before.clips.some(c=>c.id===id)))matches.push(uses[0]);
    const target=matches[0];
    if(matches.length!==1||used.has(target))conflict(displayed);
    used.add(target);
    return target;
  }
  for(const edit of before.captions.edits.filter(edited)){
    const row=rows.find(v=>v.group===undefined&&refKey(anchor(v))===refKey(edit));
    track.edits.push({...anchor(rebind(edit,row)),...style({...edit,shared:false}),
      ...(edit.text!==undefined&&{text:edit.text})});
  }
  for(const [group,g] of (before.captions.groups??[]).entries()){
    const row=rows.find(v=>v.group===group);
    const targets=g.refs.map(ref=>rebind(ref,row)),first=targets[0];
    if(targets.some(r=>r.run!==first.run)||g.parts[0].start+first.origin<first.min||
      g.parts.at(-1).end+first.origin>first.max)conflict(row);
    const parts=structuredClone(g.parts);
    for(const p of parts)delete p.shared;
    (track.groups??=[]).push({refs:targets.map(anchor),parts});
  }
  if(!b?.lines.length)delete s.captions;
  else s.captions=track;
}

const pad=(n,width=2)=>String(n).padStart(width,'0');
export const stamp=ms=>pad(Math.floor(ms/3600000))+':'+pad(Math.floor(ms/60000)%60)+':'+
  pad(Math.floor(ms/1000)%60)+','+pad(ms%1000,3);
export function captionSrt(s){
  const rows=captionRows(s);
  check(rows.length,'成片范围内没有字幕');
  return rows.map(({id,ms,text})=>id+'\r\n'+ms.map(stamp).join(' --> ')+'\r\n'+
    text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')+'\r\n').join('\r\n');
}

function sharedRows(t){
  const rows=captionRows(t.sequence).filter(r=>r.shared);
  check(rows.length,'CAPTIONS_NOT_SHARED');
  return rows;
}
export function readCaptions(t,{offset=0}={}){
  check(Number.isInteger(offset)&&offset>=0,'INVALID_OFFSET');
  const rows=sharedRows(t);
  const items=rows.slice(offset,offset+6).map(({id,ms,text})=>({id,ms,text}));
  return {projectId:t.id,baseRevision:t.revision,items,nextOffset:offset+6<rows.length?offset+6:null};
}

export function reviewCaptions(t,request){
  check(fields(request,['projectId','baseRevision','captions']),'INVALID_PROPOSAL');
  check(request.projectId===t.id,'PROJECT_MISMATCH');
  check(request.baseRevision===t.revision,'STALE_REVISION');
  const rows=sharedRows(t),changes=request.captions;
  check(Array.isArray(changes)&&changes.length&&changes.length<=6,'INVALID_CAPTIONS');
  const seen=new Set();
  return changes.map(v=>{
    check(fields(v,['id','text'])&&plain(v.text)&&!seen.has(v.id),'INVALID_CAPTIONS');
    const row=rows.find(r=>r.id===v.id);
    check(row,'CAPTION_NOT_SHARED');
    seen.add(v.id);
    check(v.text!==row.text,'CAPTION_UNCHANGED');
    return {id:v.id,from:row.text,to:v.text};
  });
}
export function applyCaptions(t,request){
  const diff=reviewCaptions(t,request),rows=captionRows(t.sequence);
  for(const {id,to} of diff){
    const row=rows[id-1];
    putCaption(t.sequence,row,{...row,text:to,shared:false});
  }
}
