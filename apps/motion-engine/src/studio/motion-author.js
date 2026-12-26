import {at,motionLayer,validateScene} from './scene.js';
import {duration,projectPoint} from './sequence.js';
import {defineMotion,definition,installMotion,partFields,partDefault,sampleField} from './motion.js';

const requireValue=(ok,message)=>{if(!ok)throw new Error(message);};
const newId=()=>'m-'+crypto.randomUUID().slice(0,18);
const free=(map,start,prefix)=>{
  let i=start;
  while(map.has(prefix+i))i++;
  return prefix+i;
};

// Old definitions never need an in-place migration. Drafts and part queries
// assign the same local handles. A published draft persists them across moves.
export function identifyParts(source){
  const d=structuredClone(source);
  const ids=new Set(d.parts.map(p=>p.id));
  for(const [i,p] of d.parts.entries()){
    p.id??=free(ids,i+1,'p');
    ids.add(p.id);
  }
  return d;
}

export function expose(d,p,k,label){
  const type=partFields(p.kind)[k],v=p[k]??partDefault(k);
  requireValue(type&&!Array.isArray(v)&&!bound(v),'此属性暂不能公开');
  const name=free(new Set(Object.keys(d.inputs)),1,k);
  d.inputs[name]={label:label.slice(0,16),default:v,...(Array.isArray(type)?
    {type:'number',min:type[0],max:type[1]}:{type})};
  p[k]='$'+name;
  return name;
}

export const bound=v=>typeof v==='string'&&v.startsWith('$');
// Count linked properties, including those on other pages. Multiple knots
// of one property still represent just one place the value controls.
export function bindingCounts(d){
  const count=new Map();
  for(const p of d.parts)for(const v of Object.values(p)){
    for(const name of references(v))count.set(name,(count.get(name)??0)+1);
  }
  return count;
}

export function pruneInputs(d,layers){
  const used=bindingCounts(d);
  for(const [key,input] of Object.entries(d.inputs))if(!used.has('$'+key)){
    requireValue(!layers.some(o=>[o.params,o.authored,o.byFormat?.portrait,o.byFormat?.landscape].some(p=>p&&Object.hasOwn(p,key))),'请先还原参数「'+input.label+'」的单独调整');
    delete d.inputs[key];
  }
}

export function references(v){
  return [...new Set((Array.isArray(v)?v.map(key=>key[1]):[v]).filter(bound))];
}

// Keep a key's binding and interpolation intact on a time-only move. A change
// to an interpolated value inserts a new key instead of flattening the curve.
export function setPartField(p,k,frame,value){
  const old=p[k];
  requireValue(!bound(old)&&!bound(value),'请通过组件参数调整绑定值');
  if(!Array.isArray(old)){p[k]=value;return;}
  const key=old.find(a=>a[0]===frame);
  if(key){
    requireValue(!bound(key[1]),'此帧使用组件参数');
    key[1]=value;
  }else{
    const next=old.find(a=>a[0]>frame);
    old.push([frame,value,next?.[2]??'linear']);
    old.sort((a,b)=>a[0]-b[0]);
  }
}

export function toggleKey(d,p,k,f,last){
  const value=p[k]??partDefault(k);
  requireValue(Array.isArray(partFields(p.kind)[k])&&!bound(value),'请先选择可动画的数值');
  if(!Array.isArray(value)){
    requireValue(last>0,'动画至少需要两帧');
    p[k]=[[0,value],[f||last,value]];
  }else if(value.some(a=>a[0]===f)){
    const rest=value.filter(a=>a[0]!==f);
    p[k]=rest.length===1?rest[0][1]:rest;
  }else setPartField(p,k,f,sampleField(d,{params:{}},value,f));
}

export function moveKey(track,frame,to){
  const key=track.find(a=>a[0]===frame);
  requireValue(key&&Number.isInteger(to)&&to>=0&&to<900,'关键帧位置无效');
  requireValue(!track.some(a=>a!==key&&a[0]===to),'此处已有关键帧');
  key[0]=to;
  track.sort((a,b)=>a[0]-b[0]);
}

// Extract in projected pixel coordinates. Only the centre is converted back
// to project space. The group keeps its internal proportions on aspect changes.
export function extractMotion(scene,ids,measure){
  const layers=scene.shots[0].objects,selected=layers.filter(o=>ids.includes(o.id));
  const first=selected[0],index=layers.indexOf(first);
  requireValue(!scene.series&&first&&ids.length===selected.length&&selected.every(o=>['circle','text'].includes(o.kind)),
    '请选择普通文字或圆形图层');
  requireValue(selected.every((o,i)=>layers[index+i]===o),'请选择层级连续的图层，以保留原有遮挡关系');
  const spanOf=o=>o.span??{at:0,count:duration(scene)};
  const span=spanOf(first),end=span.at+span.count-1;
  const inputs={},parts=[],points=[];
  for(const [i,o] of selected.entries()){
    requireValue(!o.layout&&!/[\r\n]/.test(o.text??''),'请先还原横竖版排版，并将文字改成单行再创建组件');
    requireValue(!o.locked&&!o.instance,'请先解锁图层');
    requireValue(spanOf(o).at===span.at&&spanOf(o).count===span.count&&first.follow===o.follow&&
      first.entrance===o.entrance,'请统一图层的时间范围、跟随镜头与入场时长');
    requireValue(o.keys.length<=32&&o.keys.every(k=>k.frame>=span.at&&k.frame<=end),
      '每层最多 32 个位置关键帧，且须位于显示区间内');
    const title=o.kind==='text';
    if(title)requireValue(o.text.trim()&&o.text.length<=64,'每个标题需要 1–64 个字符');
    const p={id:'p'+(i+1),kind:title?'text':'ellipse',color:o.color};
    let rx=o.size,ry=o.size;
    if(title){
      const box=measure(o);
      const pad=scene.sequence?24:0;
      rx=Math.ceil(Math.max(box.width/2,box.left??0,box.right??0))+pad;
      ry=Math.ceil(Math.max(o.size*.7,box.top??0,box.bottom??0))+pad;
      p.size=o.size;
      p.width=Math.max(8,Math.ceil(box.width)+2);
      if(scene.sequence)p.shadow=true;
      p.text=o.text;
    }else p.width=p.height=o.size*2;
    const keys=o.keys.length?o.keys:[{...at(o,span.at),frame:span.at}];
    const positions=keys.map(({x,y,frame})=>{
      const [px,py]=projectPoint(scene,x,y);
      points.push([px,py,rx,ry]);
      return [frame-span.at,px,py];
    });
    for(const [axis,j] of [['x',1],['y',2]]){
      p[axis]=positions.length===1?positions[0][j]:positions.map(v=>[v[0],v[j]]);
    }
    parts.push(p);
  }
  const d={schema:'clickmotion.component/1',id:newId(),name:'我的组件',version:1,inputs,parts};
  const center=[];
  for(const [j,k] of ['x','y'].entries()){
    const min=Math.min(...points.map(pt=>pt[j]-pt[j+2]));
    const max=Math.max(...points.map(pt=>pt[j]+pt[j+2]));
    const c=Math.round((min+max)/2);
    center.push(c);
    const size=Math.ceil(Math.max(max-c,c-min))*2;
    requireValue(size<=2044,'选区含动画需小于 2045 像素，请缩小范围');
    d[j?'height':'width']=Math.min(2048,size+64);
    for(const p of parts){
      if(Array.isArray(p[k]))for(const key of p[k])key[1]-=c;
      else p[k]-=c;
    }
  }
  // Prioritise titles over colours when the public parameter budget fills up.
  for(const k of ['text','color'])for(const [i,p] of parts.entries()){
    if(k==='text'&&p.kind!=='text')continue;
    if(Object.keys(inputs).length===12)continue;
    const label=(selected[i].label||String(i+1)).slice(0,12);
    const name=free(new Set(Object.keys(inputs)),1,k);
    inputs[name]={label:label+' · '+(k==='text'?'文字':'色'),type:k,default:p[k]};
    p[k]='$'+name;
  }
  const [x,y]=projectPoint(scene,...center,true);
  const o=motionLayer(scene,d.id,{x,y,span:{...span}});
  for(const k of ['follow','entrance'])if(first[k]!==undefined)o[k]=first[k];
  // Validate the full result before replacing even a single source layer.
  const next=structuredClone(scene);
  next.shots[0].objects.splice(index,selected.length,o);
  if(next.sequence)next.sequence.focus=o.id;
  installMotion(next,d);
  validateScene(next);
  Object.assign(scene,next);
  return o.id;
}

export function publishDraft(scene,objectId,source,scope){
  const o=scene.shots[0].objects.find(item=>item.id===objectId);
  requireValue(o?.kind==='component'&&!o.locked,'请先解锁组件');
  const prev=definition(scene,o),d=structuredClone(defineMotion(source));
  requireValue(d.id===prev.id&&d.version===prev.version,'组件版本已变更，请重新打开');
  requireValue(scope==='shared'||scope==='single','请选择应用范围');
  if(scope==='shared'){
    d.version++;
    installMotion(scene,d);
  }else{
    d.id=newId();
    d.version=1;
    const next=structuredClone(scene);
    next.shots[0].objects.find(v=>v.id===objectId).motion=d.id;
    installMotion(next,d);
    validateScene(next);
    Object.assign(scene,next);
  }
}
