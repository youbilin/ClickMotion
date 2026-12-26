import {pictures} from './sequence.js';
import {openProject} from './scene.js';
import {pinned} from './regions.js';
import {candidates,ordered,proposedOrder} from './selects.js';

const check=(ok,msg)=>{if(!ok)throw new Error('粗剪 · '+msg);};

// Rough selection retains its one-slot-per-asset contract.
export function assemble(t,selects){
  const s=t.sequence;
  const picks=ordered(candidates(s,selects.groups),selects.order);
  check(new Set(s.clips.map(c=>c.asset)).size===s.clips.length,'同一素材有多个镜头，请用单镜头换镜');
  assemblePicks(t,picks);
  s.selects=structuredClone(selects);
}

// Explicit beds stay on absolute time. Exact matches are the legacy
// sync default. Never guess when there are two matches or a time offset.
export function assemblePicks(t,picks,trimBeds=false){
  check(picks.length,'请先选一段');
  const s=t.sequence,prior=pictures(s),sounds=new Map(),beds=[];
  for(const a of s.sounds){
    if(a.independent){beds.push(a);continue;}
    const c=prior.find(c=>c.asset===a.asset&&c.from===a.from&&c.count===a.count&&c.at===a.at);
    check(c&&!sounds.has(c.id),'声音错开或重复，请先在声音属性中标为独立');
    sounds.set(c.id,a);
  }
  // Match exact repeated occurrences first, then consume the remaining
  // slots in order. Do not duplicate IDs, follows or protected positions.
  const remaining=[...s.clips];
  const take=predicate=>{
    const i=remaining.findIndex(predicate);
    if(i>=0)return remaining.splice(i,1)[0];
  };
  const slots=picks.map(p=>take(c=>c.asset===p.asset.id&&c.from===p.from&&c.count===p.count));
  picks.forEach((p,i)=>slots[i]??=take(c=>c.asset===p.asset.id));
  for(const c of prior){
    const pick=picks[slots.findIndex(v=>v?.id===c.id)];
    if(!pick)check(!c.protect&&!pinned(c,'portrait')&&!pinned(c,'landscape')&&
      !t.shots[0].objects.some(o=>Object.values(o.layout??{}).some(v=>v.cuts?.[c.id])),
      '请保留已标记或固定构图的镜头');
    if(pick&&c.protect){
      // A trim cannot hide a previously visible hand key.
      for(const r of c.protect.regions)for(const k of r.keys){
        if(r.auto?.includes(k.frame)||k.frame<c.from||k.frame>=c.from+c.count)continue;
        check(k.frame>=pick.from&&k.frame<pick.from+pick.count,'剪口会隐藏手工位置，请换一段');
      }
    }
  }
  const clips=[],audio=[];
  let at=0;
  for(const [i,{asset,from,count}] of picks.entries()){
    const existing=slots[i];
    const c=existing??{id:crypto.randomUUID(),asset:asset.id,crop:{landscape:[50,50],portrait:[50,50]}};
    clips.push({...c,from,count});
    const template=existing??s.clips.find(v=>v.asset===asset.id);
    const linked=sounds.get(template?.id);
    // Preserve a deliberate deletion of the original sound.
    if(linked)audio.push({...linked,id:existing?linked.id:crypto.randomUUID(),from,count,at});
    else if(!template&&asset.ref.audioStream!=='mute')
      audio.push({id:crypto.randomUUID(),asset:asset.id,from,count,at,gain:80});
    at+=count;
  }
  for(const bed of beds){
    check(bed.at<at,'独立声音在成片之外，请先调整进场时间');
    check(bed.at+bed.count<=at||trimBeds,'独立声音超出成片，请先确认收尾');
    audio.push({...bed,count:Math.min(bed.count,at-bed.at)});
  }
  Object.assign(s,{clips,sounds:audio,focus:clips[0].id});
}

export function applyDialogue(t,draft,index,trimBeds=false){
  const asset=t.sequence.assets.find(a=>a.id===draft.asset);
  check(asset&&asset.ref.proxyDigest===draft.proxy,'对白素材已变更');
  assemblePicks(t,draft.versions[index].map(p=>({asset,from:p.from,count:p.count})),trimBeds);
  t.sequence.dialogue=structuredClone(draft);
}

export function dialogueCopy(t,draft,index,trimBeds=false){
  const copy=structuredClone(t);
  copy.id=crypto.randomUUID();
  const seconds=draft.versions[index].reduce((sum,p)=>sum+p.count,0)/30;
  copy.name=copy.name.slice(0,60)+' · '+(index?'长版':'短版')+' '+Number(seconds.toFixed(2))+'s';
  copy.revision=1;
  // A new file does not inherit AI permissions or the source undo stack.
  if(copy.sequence.selects)copy.sequence.selects.share=false;
  if(copy.sequence.captions){
    for(const e of copy.sequence.captions.edits)delete e.shared;
    for(const g of copy.sequence.captions.groups??[])for(const p of g.parts)delete p.shared;
    for(const l of copy.sequence.dialogue.lines)delete l.shared;
  }else delete copy.sequence.dialogue;
  const local=structuredClone(draft);
  for(const l of local.lines)delete l.shared;
  const doc=openProject(copy);
  doc.change(next=>applyDialogue(next,local,index,trimBeds));
  return doc;
}

export function previewEdit(t,selects){
  const preview=openProject(t);
  preview.change(next=>assemble(next,selects));
  return preview.getState().timeline;
}

export function previewAssembly(t,proposal){
  const order=proposedOrder(t,proposal);
  const s=previewEdit(t,{...t.sequence.selects,order}).sequence;
  return {ok:true,applied:false,mediaVerified:false,baseRevision:t.revision,assembly:order,
    frames:s.clips.reduce((n,c)=>n+c.count,0),sounds:s.sounds.length};
}
