import {projectProxyCue} from '../../../../packages/cvcap/src/media-proxy.js';

const check=(ok,msg)=>{if(!ok)throw new Error(msg);};
const plain=v=>typeof v==='string'&&v.trim()&&v.length<=240&&!/[\u0000-\u001f\u007f]/.test(v);
const fields=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const edited=v=>v.text!==undefined||v.landscape||v.portrait;
const key=(clip,line)=>clip+'/'+line;

// One occurrence may span adjacent pieces of a continuous source. Never
// coalesce two uses of the same words across a jump, even with equal text.
export function captionRows(s){
  const d=s?.dialogue;
  if(!d?.lines.length)return [];
  const {ref}=s.assets.find(a=>a.id===d.asset);
  const edits=new Map((s.captions?.edits??[]).map(v=>[key(v.clip,v.line),v]));
  const rows=[];
  for(const [line,cue] of d.lines.entries()){
    let at=0,last;
    for(const c of s.clips){
      const hit=c.asset===d.asset&&projectProxyCue(ref,[cue.startMs,cue.endMs],{...c,at});
      at+=c.count;
      if(!hit){last=null;continue;}
      if(last?.sourceEnd===c.from&&last.end===hit.start){
        last.end=hit.end;
        last.count+=hit.count;
        last.cutOut=hit.cutOut;
        last.clips.push(c.id);
      }else{
        const edit=edits.get(key(c.id,line))??{};
        last={...hit,line,clips:[c.id],text:edit.text??cue.text,original:cue.text,
          shared:edit.shared===true,landscape:edit.landscape,portrait:edit.portrait};
        rows.push(last);
      }
      last.sourceEnd=c.from+c.count;
    }
  }
  return rows.sort((a,b)=>a.start-b.start||a.line-b.line).map((r,i)=>{
    // Quantize SRT only at the boundary. Tiny fragments need one ms.
    const end=Math.max(1,Math.round(r.end/r.timeScale)),start=Math.min(end-1,Math.round(r.start/r.timeScale));
    const ms=[start,end];
    // Sample at frame centers so touching cues do not flash together.
    const from=Math.min(r.from+r.count-1,Math.ceil((r.start-500)/1000));
    return {...r,id:i+1,ms,at:from,frames:Math.max(1,Math.ceil((r.end-500)/1000)-from)};
  });
}

export function putCaption(s,row,{text,landscape,portrait,shared}){
  const track=s.captions??={burn:true,edits:[]};
  const clip=row.clips[0],line=row.line;
  track.edits=track.edits.filter(v=>v.clip!==clip||v.line!==line);
  const entry={clip,line};
  if(text!==undefined&&text!==row.original)entry.text=text;
  if(landscape)entry.landscape=landscape;
  if(portrait)entry.portrait=portrait;
  if(shared)entry.shared=true;
  if(edited(entry)||shared)track.edits.push(entry);
}

export function validateCaptions(s){
  const track=s.captions;
  if(track===undefined)return;
  const valid=ok=>check(ok,'字幕轨 · 请检查句子、镜头和位置');
  valid(s.dialogue?.lines.length&&fields(track,['burn','edits'])&&typeof track.burn==='boolean'&&
    Array.isArray(track.edits)&&track.edits.length<=1440);
  for(const e of track.edits)valid(fields(e,['clip','line','text','landscape','portrait','shared'])&&
    typeof e.clip==='string'&&Number.isInteger(e.line)&&(e.text===undefined||plain(e.text))&&
    (e.shared===undefined||e.shared===true)&&[e.landscape,e.portrait].every(p=>p===undefined||['top','bottom'].includes(p)));
  const available=new Set(captionRows(s).map(r=>key(r.clips[0],r.line)));
  for(const e of track.edits)valid(available.delete(key(e.clip,e.line)));
}

// Rebind a joined line through its surviving piece. Edits are never
// transferred to a different occurrence just because the timecodes match.
export function reconcileCaptions(before,s){
  if(!before.captions||!s.captions)return;
  const binding=v=>JSON.stringify([v.dialogue?.asset,v.dialogue?.proxy,
    v.dialogue?.lines.map(l=>[l.startMs,l.endMs,l.text]),v.clips.map(c=>[c.id,c.asset,c.from,c.count])]);
  if(binding(before)===binding(s))return;
  s.captions.edits=[];
  const old=captionRows(before),next=captionRows(s),used=new Set();
  const a=before.dialogue,b=s.dialogue;
  for(const row of old){
    if(row.text===row.original&&!row.landscape&&!row.portrait)continue;
    const cue=a.lines[row.line],other=b?.lines[row.line];
    const same=a.asset===b?.asset&&a.proxy===b.proxy&&other?.startMs===cue.startMs&&
      other.endMs===cue.endMs&&other.text===cue.text;
    const uses=same?next.filter(v=>v.line===row.line):[];
    const matches=uses.filter(v=>v.clips.some(id=>row.clips.includes(id)));
    // A full take split into multiple new shots can move an intact cue
    // into a new slot. Only transfer a unique, complete occurrence.
    if(!matches.length&&uses.length===1&&!row.cutIn&&!row.cutOut&&!uses[0].cutIn&&!uses[0].cutOut&&
      old.filter(v=>v.line===row.line).length===1&&
      uses[0].clips.every(id=>!before.clips.some(c=>c.id===id)))matches.push(uses[0]);
    const target=matches[0];
    if(matches.length!==1||used.has(target)){
      const err=new Error('字幕轨 · 第 '+row.id+' 句（第 '+row.at+' 帧）有手工修改，请先还原该句或保留镜头');
      err.caption={reason:'CAPTION_EDIT',id:row.clips[0],at:row.at,row:row.id};
      throw err;
    }
    used.add(target);
    putCaption(s,target,{...row,shared:false});
  }
  if(!b?.lines.length)delete s.captions;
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
