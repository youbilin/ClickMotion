export const takeLength=150;
const pct=n=>Number.isInteger(n)&&n>=0&&n<=100;
const check=(ok,msg='候选数据与素材不匹配')=>{if(!ok)throw new Error('粗剪 · '+msg);};

// Short IDs are scoped to one project revision. No path or media metadata
// needs to cross the project-only read boundary.
export function candidates(s,groups){
  return groups.flatMap(group=>{
    const i=s.assets.findIndex(a=>a.id===group.asset),asset=s.assets[i];
    return group.items.map(item=>({id:String.fromCharCode(65+i)+item.from,
      asset,from:item.from,count:Math.min(takeLength,asset.ref.frameCount),item}));
  });
}

export function ordered(items,order){
  check(Array.isArray(order)&&order.length<=12,'镜头顺序无效');
  const used=new Set();
  return order.map(id=>{
    const c=items.find(v=>v.id===id);
    check(c&&c.item.mark!=='skip','候选已失效或被拒绝');
    check(!used.has(c.asset.id),'同一份素材只能选一段');
    used.add(c.asset.id);
    return c;
  });
}

export function validateSelects(s){
  if(s.selects===undefined)return;
  const {groups,order,share}=s.selects??{};
  check(typeof share==='boolean'&&Array.isArray(groups)&&groups.length>0&&groups.length<=s.assets.length);
  const seen=new Set();
  for(const g of groups){
    const a=s.assets.find(a=>a.id===g?.asset);
    check(a&&!seen.has(a.id)&&g.proxy===a.ref.proxyDigest&&Array.isArray(g.items)&&g.items.length>=1&&g.items.length<=3);
    seen.add(a.id);
    const starts=new Set();
    for(const p of g.items){
      check(Number.isInteger(p?.from)&&p.from>=0&&p.from<=Math.max(0,a.ref.frameCount-takeLength)&&!starts.has(p.from)
        &&pct(p.motion)&&(a.ref.audioStream==='mute'?p.audio===null:pct(p.audio))
        &&[undefined,'star','skip'].includes(p.mark));
      starts.add(p.from);
    }
  }
  ordered(candidates(s,groups),order);
}

export function suggest(items){
  const order=[],seen=new Set();
  for(const c of [...items].sort((a,b)=>Number(b.item.mark==='star')-Number(a.item.mark==='star'))){
    if(c.item.mark==='skip'||seen.has(c.asset.id))continue;
    order.push(c.id);
    seen.add(c.asset.id);
    if(order.length===3)break;
  }
  return order;
}

export function readSelects(t,{offset=0}={}){
  const s=t.sequence;
  if(!s?.selects?.share)throw new Error('SELECTS_NOT_SHARED');
  if(!Number.isSafeInteger(offset)||offset<0)throw new Error('INVALID_OFFSET');
  const list=candidates(s,s.selects.groups);
  return {projectId:t.id,baseRevision:t.revision,fps:30,order:s.selects.order,
    items:list.slice(offset,offset+6).map(({id,asset,from,count,item})=>({
      id,start:asset.ref.startFrame+from,count,motion:item.motion,audio:item.audio,...(item.mark&&{mark:item.mark})
    })),nextOffset:offset+6<list.length?offset+6:null};
}

export function proposedOrder(t,p){
  if(!t.sequence?.selects?.share)throw new Error('SELECTS_NOT_SHARED');
  if(p?.projectId!==t.id||p.baseRevision!==t.revision)throw new Error('STALE_ASSEMBLY');
  if(!Array.isArray(p.assembly)||!p.assembly.length||
    Object.keys(p).some(k=>!['projectId','baseRevision','assembly'].includes(k)))throw new Error('INVALID_ASSEMBLY');
  ordered(candidates(t.sequence,t.sequence.selects.groups),p.assembly);
  return p.assembly;
}
