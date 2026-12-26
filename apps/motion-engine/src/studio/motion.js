import {partText,drawType} from './typography.js';

// Code authors generate this bounded, data-only description. A saved project
// can play, seek and export without loading the author's code or other assets.
const assert=(ok,message)=>{if(!ok)throw new Error('动效组件 · '+message);};
const record=v=>v!==null && typeof v==='object' && !Array.isArray(v) && Object.getPrototypeOf(v)===Object.prototype;
const key=v=>typeof v==='string' && /^[a-z][a-z0-9_-]{0,31}$/.test(v) && !Object.hasOwn(Object.prototype,v);
const text=(v,n=64)=>typeof v==='string' && v.length<=n && !!v.trim();
const range=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
function fields(obj,names){
  assert(record(obj),'格式应为对象');
  for(const name of Object.keys(obj))assert(names.includes(name),'未知字段 '+name);
}
function accepts(p,v){
  if(p.type==='number')return range(v,p.min,p.max);
  if(p.type==='color')return typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v);
  return p.type==='text'&&text(v);
}

const common={x:[-4096,4096],y:[-4096,4096],angle:[-3600,3600],scale:[0,8],opacity:[0,1],color:'color'};
const box={width:[0,4096],height:[0,4096],stroke:[0,64]};
const shapes={
  rect:{...box,radius:[0,1024]},ellipse:box,
  text:{text:'text',weight:[100,900],size:[4,720],width:[1,4096]}
};
export function partFields(kind){return {...common,...shapes[kind]};}
export const partDefault=k=>k==='weight'?700:k==='scale'||k==='opacity'?1:0;
const ease={linear:u=>u,smooth:u=>u*u*(3-2*u),out:u=>1-(1-u)**3,hold:()=>0};

export function defineMotion(d){
  fields(d,['schema','id','version','name','width','height','inputs','parts']);
  assert(d.schema==='clickmotion.component/1' && key(d.id) && Number.isSafeInteger(d.version) &&
    d.version>0 && text(d.name,32),'请检查标识、版本与名称');
  assert([d.width,d.height].every(v=>Number.isInteger(v)&&range(v,8,2048)),'画框应为 8–2048 像素');
  assert(record(d.inputs)&&Object.keys(d.inputs).length<=12,'最多 12 个参数');
  for(const [name,p] of Object.entries(d.inputs)){
    assert(key(name)&&record(p)&&text(p.label,16),'参数名或标签无效');
    fields(p,p.type==='number'?['type','label','default','min','max']:['type','label','default']);
    if(p.type==='number')assert(range(p.min,-4096,4096)&&range(p.max,p.min,4096),'参数范围 '+name);
    assert(accepts(p,p.default),'参数默认值 '+name);
  }
  assert(Array.isArray(d.parts)&&d.parts.length>0&&d.parts.length<=96,'请保留 1–96 个图形');
  const used=new Set(),ids=new Set();
  function scalar(v,type,k){
    if(typeof v==='string'&&v.startsWith('$')){
      const name=v.slice(1),p=d.inputs[name];
      assert(Object.hasOwn(d.inputs,name)&&(Array.isArray(type)?
        p.type==='number'&&p.min>=type[0]&&p.max<=type[1]:p.type===type),'绑定不兼容 '+k+' / '+v);
      used.add(name);
    }else assert(Array.isArray(type)?range(v,...type):accepts({type},v),'属性无效 '+k);
  }
  for(const part of d.parts){
    assert(record(part)&&typeof part.kind==='string'&&Object.hasOwn(shapes,part.kind),'仅支持 rect、ellipse 和 text');
    const types=partFields(part.kind);
    fields(part,['kind','id',...(part.kind==='text'?['shadow']:[]),...Object.keys(types)]);
    if(Object.hasOwn(part,'id')){
      assert(key(part.id)&&!ids.has(part.id),'图形标识无效或重复');
      ids.add(part.id);
    }
    if(Object.hasOwn(part,'shadow'))assert(typeof part.shadow==='boolean','文字阴影无效');
    for(const k of ['color','width',...(part.kind==='text'?['text','size']:['height'])])
      assert(Object.hasOwn(part,k),'缺少 '+k);
    for(const [k,v] of Object.entries(part)){
      if(['kind','id','shadow'].includes(k))continue;
      if(!Array.isArray(v)){scalar(v,types[k],k);continue;}
      assert(Array.isArray(types[k])&&v.length>=2&&v.length<=32,'仅数值属性支持 2–32 个关键帧');
      let last=-1;
      for(const item of v){
        assert(Array.isArray(item)&&(item.length===2||item.length===3)&&Number.isInteger(item[0])&&
          item[0]>last&&item[0]<900&&(item.length===2||typeof item[2]==='string'&&Object.hasOwn(ease,item[2])),
          '关键帧顺序或缓动无效 '+k);
        scalar(item[1],types[k],k);
        last=item[0];
      }
    }
  }
  for(const k of Object.keys(d.inputs))assert(used.has(k),'参数未使用 '+k);
  assert(new TextEncoder().encode(JSON.stringify(d)).length<=32768,'定义超过 32 KiB');
  return d;
}

export const definition=(scene,o)=>scene.motions?.find(d=>d.id===o.motion);
export const instances=(scene,id)=>scene.shots[0].objects.filter(o=>o.kind==='component'&&o.motion===id);
export function forFormat(o,aspect){
  const overrides=o.byFormat?.[aspect];
  return overrides?{...o,params:{...o.params,...overrides}}:o;
}
export const valueOf=(d,o,k,aspect)=>o.byFormat?.[aspect]?.[k]??o.params[k]??o.authored?.[k]??d.inputs[k].default;

function validateParams(d,params){
  assert(record(params),'参数格式无效');
  for(const [k,v] of Object.entries(params))
    assert(Object.hasOwn(d.inputs,k)&&accepts(d.inputs[k],v),'请保留原版本，无法使用参数 '+k);
}

export function validateMotions(scene){
  const library=scene.motions??[];
  assert(Array.isArray(library)&&library.length<=16&&(!scene.series||!library.length),'工程最多 16 种，系列片头暂不支持');
  const ids=new Set();
  for(const d of library){
    defineMotion(d);
    assert(!ids.has(d.id),'重复定义 '+d.id);
    ids.add(d.id);
  }
  assert(new TextEncoder().encode(JSON.stringify(library)).length<=49152,'工程内组件定义合计超过 48 KiB');
  const keys=new Set();
  for(const o of scene.shots[0].objects){
    if(o.codeKey!==undefined){
      assert(key(o.codeKey)&&!keys.has(o.codeKey)&&['component','model'].includes(o.kind),'代码实例名无效或重复');
      keys.add(o.codeKey);
    }
  }
  let count=0;
  for(const o of scene.shots[0].objects.filter(o=>o.kind==='component')){
    const d=definition(scene,o);
    assert(d&&o.span&&!o.instance,'缺少定义或时间范围');
    validateParams(d,o.params);
    if(o.authored!==undefined)validateParams(d,o.authored);
    if(o.byFormat!==undefined){
      fields(o.byFormat,['landscape','portrait']);
      for(const patch of Object.values(o.byFormat))validateParams(d,patch);
    }
    count+=d.parts.length;
  }
  assert(count<=600,'工程内组件图形合计超过 600 个');
}

export function installMotion(scene,source){
  const d=defineMotion(source),old=definition(scene,{motion:d.id});
  const affected=instances(scene,d.id);
  if(old){
    assert(d.version>old.version,'请提高版本号，当前为 v'+old.version);
    for(const o of affected){
      assert(!o.locked,'请先解锁 '+(o.label||o.id));
      for(const k of Object.keys({...o.authored,...o.params,...o.byFormat?.landscape,...o.byFormat?.portrait})){
        assert(old.inputs[k].type===d.inputs[k]?.type,'请保留原版本，参数已移除或类型变化 '+k);
      }
      validateParams(d,o.params);
    }
  }
  const motions=[...(scene.motions||[]).filter(v=>v!==old),structuredClone(d)];
  validateMotions({...scene,motions});
  scene.motions=motions;
  return affected.length;
}

// Undefined is a deliberate return to inheritance. Explicit overrides survive
// upgrades, including an override that matches a later version's default.
export function setInput(scene,o,k,v,aspect){
  assert(!o.locked,'图层已锁定');
  const d=definition(scene,o);
  assert(d&&Object.hasOwn(d.inputs,k),'未知参数 '+k);
  if(aspect!==undefined){
    assert(['landscape','portrait'].includes(aspect),'未知画幅');
    if(v===undefined){
      if(o.byFormat?.[aspect]){
        delete o.byFormat[aspect][k];
        if(!Object.keys(o.byFormat[aspect]).length)delete o.byFormat[aspect];
        if(!Object.keys(o.byFormat).length)delete o.byFormat;
      }
    }else{
      assert(accepts(d.inputs[k],v),'参数超出范围 '+k);
      ((o.byFormat??={})[aspect]??={})[k]=v;
    }
    return;
  }
  if(v===undefined)delete o.params[k];
  else{
    assert(accepts(d.inputs[k],v),'参数超出范围 '+k);
    o.params[k]=v;
  }
}

// Key times are local to the instance. The destination key selects easing.
export function sampleField(d,o,v,f){
  const resolve=v=>typeof v==='string'&&v.startsWith('$')?valueOf(d,o,v.slice(1)):v;
  if(!Array.isArray(v))return resolve(v);
  const i=v.findIndex(k=>k[0]>f);
  if(i<=0)return resolve(v[i===0?0:v.length-1][1]);
  const [a,start]=v[i-1],[b,end,curve='linear']=v[i];
  const u=ease[curve]((f-a)/(b-a));
  return resolve(start)+(resolve(end)-resolve(start))*u;
}

export function sampleMotion(d,o,frame){
  const f=frame-o.span.at;
  return d.parts.map(p=>Object.fromEntries(Object.entries(p).map(([k,v])=>[k,sampleField(d,o,v,f)])));
}

export function textShadow(ctx){
  ctx.shadowColor='#00152999';
  ctx.shadowBlur=10;
  ctx.shadowOffsetY=2;
}

export function drawMotion(ctx,d,o,frame,x,y,smart=false){
  const scale=o.size/100;
  ctx.translate(x,y);
  ctx.scale(scale,scale);
  ctx.beginPath();
  ctx.rect(-d.width/2,-d.height/2,d.width,d.height);
  ctx.clip();
  for(const p of sampleMotion(d,o,frame)){
    if(p.opacity===0||p.scale===0||!p.width||p.height===0)continue;
    ctx.save();
    ctx.translate(p.x??0,p.y??0);
    ctx.rotate((p.angle??0)*Math.PI/180);
    ctx.scale(p.scale??1,p.scale??1);
    ctx.globalAlpha*=p.opacity??1;
    ctx.fillStyle=ctx.strokeStyle=p.color;
    if(p.kind==='text'){
      if(p.shadow)textShadow(ctx);
      drawType(ctx,partText(ctx,p,d,smart),0,0);
    }else{
      ctx.beginPath();
      if(p.kind==='ellipse')ctx.ellipse(0,0,p.width/2,p.height/2,0,0,2*Math.PI);
      else ctx.roundRect(-p.width/2,-p.height/2,p.width,p.height,p.radius??0);
      if(p.stroke){ctx.lineWidth=p.stroke;ctx.stroke();}
      else ctx.fill();
    }
    ctx.restore();
  }
  return [d.width*scale,d.height*scale];
}
