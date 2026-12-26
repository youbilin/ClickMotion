import {duration} from './sequence.js';
import {definition,installMotion} from './motion.js';

const check=(ok,msg)=>{if(!ok)throw new Error(msg);};
const picked=(t,ids)=>t.shots[0].objects.filter(o=>ids.includes(o.id));
const kinds=['text','circle','component','model','vector'];
export function validateBlocks(t){
  const names=new Map();
  for(const o of t.shots[0].objects){
    if(o.block===undefined)continue;
    const b=o.block;
    check(!t.series&&typeof b?.id==='string'&&/^[0-9a-f-]{36}$/.test(b.id)&&
      typeof b.name==='string'&&b.name.trim()&&b.name.length<=48,'组合信息无效');
    check(!names.has(b.id)||names.get(b.id)===b.name,'同一组合的名称必须一致');
    names.set(b.id,b.name);
  }
}
function range(t,objects){
  const min=Math.min(...objects.map(o=>o.span?.at??0));
  const end=Math.max(...objects.map(o=>o.span?o.span.at+o.span.count:duration(t)));
  return {min,end};
}
function shift(o,delta,x,y){
  o.x+=x;o.y+=y;
  for(const k of o.keys){k.x+=x;k.y+=y;k.frame+=delta;}
  for(const k of o.orbit??[])k.frame+=delta;
  if(o.span)o.span.at+=delta;
}
export function linkBlock(t,ids,name){
  const items=picked(t,ids);
  check(!t.series&&items.length&&items.length===ids.length&&items.every(o=>!o.locked),'请选择未锁定的图层');
  const id=crypto.randomUUID();
  for(const o of items)o.block={id,name};
  return id;
}
export function repositionBlock(t,ids,{at,x=0,y=0}){
  const items=picked(t,ids);
  check(items.length&&items.length===ids.length&&items.every(o=>!o.locked),'先解锁组合中的图层');
  const {min,end}=range(t,items),delta=(at??min)-min;
  check(min+delta>=0&&end+delta<=duration(t),'组合超出作品范围');
  for(const o of items){
    check(!delta||!o.follow,'请先解除镜头跟随');
    shift(o,delta,x,y);
  }
}

// Save only authored layers and their definitions. No scene footage,
// permissions, undo history, paths, per-cut overrides or executable code.
export function makeBlock(t,ids,name){
  check(!t.series&&Array.isArray(ids)&&typeof name==='string'&&name.trim()&&name.length<=48,'请填写组合名称');
  const items=picked(t,ids);
  check(items.length&&items.length===ids.length,'请选择要复用的图层');
  const {min,end}=range(t,items);
  const motions=structuredClone((t.motions??[]).filter(d=>items.some(o=>o.kind==='component'&&o.motion===d.id)));
  const layers=structuredClone(items);
  for(const o of layers){
    delete o.id;delete o.locked;delete o.codeKey;delete o.block;
    delete o.follow;delete o.scriptValues;delete o.scriptModel;
    for(const style of Object.values(o.layout??{}))delete style.cuts;
    o.span??={at:0,count:duration(t)};
    shift(o,-min,0,0);
  }
  return {schema:'clickmotion.block/1',name:name.trim(),count:end-min,motions,layers};
}

export function insertBlock(t,block,{at=0,count=block.count,x=0,y=0}={}){
  check(!t.series&&block.schema==='clickmotion.block/1'&&block.layers?.length&&
    Number.isSafeInteger(block.count)&&block.count>0&&Number.isSafeInteger(count)&&count>0&&
    Number.isSafeInteger(at)&&at>=0&&at+count<=duration(t),'请调整组合时长或插入位置');
  const keys=new Map(),layers=structuredClone(block.layers);
  for(const d of block.motions){
    const old=definition(t,{motion:d.id});
    if(!old)installMotion(t,d);
    else if(JSON.stringify(old)!==JSON.stringify(d)){
      const id='copy-'+crypto.randomUUID().slice(0,12);
      installMotion(t,{...d,id});keys.set(d.id,id);
    }
  }
  const scale=f=>Math.round(f*count/block.count);
  const ids=[];
  for(const o of layers){
    check(kinds.includes(o.kind)&&!o.instance&&o.span,'组合图层无效');
    check(!o.follow&&!o.codeKey&&!o.locked,'组合不能引入外部绑定');
    if(o.kind==='component'&&keys.has(o.motion))o.motion=keys.get(o.motion);
    o.id=crypto.randomUUID();ids.push(o.id);
    const start=Math.min(count-1,scale(o.span.at)),stop=scale(o.span.at+o.span.count);
    o.span={at:start,count:Math.min(count-start,Math.max(1,stop-start))};
    for(const name of ['keys','orbit']){
      if(!o[name])continue;
      const byFrame=new Map();
      for(const k of o[name]){
        k.frame=Math.max(0,Math.min(count-1,scale(k.frame)));
        byFrame.set(k.frame,k);
      }
      o[name]=Array.from(byFrame.values());
    }
    shift(o,at,x,y);
    t.shots[0].objects.push(o);
  }
  linkBlock(t,ids,block.name);
  if(t.sequence)t.sequence.focus=ids[0];
  return ids;
}
