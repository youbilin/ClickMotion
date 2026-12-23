import {pictures} from './sequence.js';
import {openProject} from './scene.js';
import {pinned} from './regions.js';
import {candidates,ordered,proposedOrder} from './selects.js';

const check=(ok,msg)=>{if(!ok)throw new Error('粗剪 · '+msg);};

// Only an unambiguous matching original may move with a picture.
// Independent sound, repeated occurrences and hand-edited framing are
// never discarded to make a draft fit. Controller checks locks and layers.
export function assemble(t,selects){
  const s=t.sequence,prior=pictures(s);
  const picks=ordered(candidates(s,selects.groups),selects.order);
  check(picks.length,'请先选一段');
  check(new Set(prior.map(c=>c.asset)).size===prior.length,'同一素材有多个镜头，请用单镜头换镜');
  const sounds=new Map();
  for(const a of s.sounds){
    const c=prior.find(c=>c.asset===a.asset&&c.from===a.from&&c.count===a.count&&c.at===a.at);
    check(c&&!sounds.has(c.id),'有独立或错开的声音，请保留当前剪辑');
    sounds.set(c.id,a);
  }
  for(const c of prior){
    const pick=picks.find(p=>p.asset.id===c.asset);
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
  for(const {asset,from,count} of picks){
    const existing=s.clips.find(c=>c.asset===asset.id);
    const c=existing??{id:crypto.randomUUID(),asset:asset.id,crop:{landscape:[50,50],portrait:[50,50]}};
    clips.push({...c,from,count});
    const linked=sounds.get(c.id);
    // Preserve a deliberate deletion of the original sound.
    if(linked)audio.push({...linked,from,count,at});
    else if(!existing&&asset.ref.audioStream!=='mute')
      audio.push({id:crypto.randomUUID(),asset:asset.id,from,count,at,gain:80});
    at+=count;
  }
  Object.assign(s,{clips,sounds:audio,focus:clips[0].id,selects:structuredClone(selects)});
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
