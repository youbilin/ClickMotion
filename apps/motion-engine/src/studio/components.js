// Trusted code builds plain layers once. A saved document contains the
// resulting geometry and bindings only. Opening a file never runs its author.
const key = s => typeof s==='string' && !Object.hasOwn(Object.prototype,s) && /^[a-z][a-z0-9_-]{0,31}$/.test(s);
const types = {color:'color',text:'text',entrance:'frames',size:'size',x:'position',y:'position'};
const legal = (type,value) => {
  switch(type){
    case 'color': return typeof value==='string' && /^#[a-f0-9]{6}$/i.test(value);
    case 'text': return typeof value==='string' && !!value.trim() && value.length<=64;
    case 'frames': return Number.isInteger(value) && value>=1 && value<=179;
    case 'size': return Number.isFinite(value) && value>=4 && value<=720;
    case 'position': return Number.isFinite(value) && Math.abs(value)<=4096;
    default: return false;
  }
};
const assert = (ok,msg) => { if(!ok) throw new Error('组件 · '+msg); };
export const member = (scene,id) => scene.series?.instances.find(i=>i.id===id);
export const visible = (scene,id=scene.series?.instances[0].id) =>
  scene.shots[0].objects.filter(o=>!o.instance || o.instance===id);

function sync(instance,o){
  for(const [field,param] of Object.entries(o.bind)) o[field]=instance.params[param];
  Object.assign(o,instance.overrides[o.slot]);
}

export function validateSeries(scene){
  const {series}=scene, objects=scene.shots[0].objects;
  if(!series){
    assert(objects.every(o=>!o.instance),'找不到组件');
    return;
  }
  const {type,version,parameters,instances}=series;
  assert(key(type) && Number.isSafeInteger(version) && version>0 && instances.length>0 &&
    instances.length<=30 && new Set(instances.map(i=>i.id)).size===instances.length,'版本或实例重复');
  assert(Object.entries(parameters).every(([k,v])=>key(k) && Object.values(types).includes(v)),'参数类型');
  for(const i of instances){
    assert(key(i.id) && Object.keys(i.params).length===Object.keys(parameters).length &&
      Object.entries(parameters).every(([k,t])=>legal(t,i.params[k])),'参数值 '+i.id);
    const layers=objects.filter(o=>o.instance===i.id);
    assert(layers.length && new Set(layers.map(o=>o.slot)).size===layers.length,'图层标识 '+i.id);
    for(const o of layers){
      assert(key(o.slot) && Array.isArray(o.editable) &&
        o.editable.every(k=>Object.hasOwn(types,k)&&!Object.hasOwn(o.bind,k) && k!=='entrance' &&
          (k!=='text'||o.kind==='text')),'可调属性');
      for(const [k,p] of Object.entries(o.bind)){
        assert(Object.hasOwn(types,k) && Object.hasOwn(parameters,p) && parameters[p]===types[k] &&
          o[k]===i.params[p] && (k!=='text'||o.kind==='text'),'参数绑定 '+k);
      }
    }
    for(const [slot,patch] of Object.entries(i.overrides)){
      const o=layers.find(o=>o.slot===slot);
      assert(o && Object.entries(patch).every(([k,v])=>o.editable.includes(k) &&
        legal(types[k],v) && o[k]===v),'人工调整 '+i.id+'/'+slot);
    }
  }
  assert(objects.every(o=>!o.instance || member(scene,o.instance)),'孤立图层');
}

// Caller supplies a pure draw function returning named layer descriptors.
// Retain IDs across regeneration. Incompatible migrations leave the input intact.
export function compileSeries(scene,definition,rows){
  const {type,version,parameters,draw}=definition, old=scene.series;
  const prior=scene.shots[0].objects, objects=[], instances=[];
  if(old){
    assert(old.type===type && version>=old.version,'组件版本不匹配');
    const affected=old.instances.filter(i=>!rows.some(r=>r.id===i.id) ||
      Object.keys(i.params).some(k=>old.parameters[k]!==parameters[k]));
    assert(!affected.length,'请保留原版本，参数或实例移除影响 '+affected.map(i=>i.id).join(', '));
  }
  for(const row of rows){
    const previous=member(scene,row.id);
    const i=structuredClone({id:row.id,params:{...row.params,...previous?.params},overrides:previous?.overrides||{}});
    instances.push(i);
    for(const spec of draw(row.id)){
      const existing=prior.find(o=>o.instance===row.id && o.slot===spec.slot);
      const o={x:640,y:360,size:96,color:'#ffffff',keys:[],bind:{},editable:[],...structuredClone(spec),
        instance:row.id,id:existing?.id??crypto.randomUUID()};
      if(existing?.locked) o.locked=true;
      sync(i,o);
      objects.push(o);
    }
  }
  const next={...scene,series:{type,version,parameters:{...parameters},instances},
    shots:[{id:'main',objects:[...objects,...prior.filter(o=>!o.instance)]}]};
  for(const o of prior.filter(o=>o.instance && (o.locked || o.editable.length))){
    const replacement=objects.find(n=>n.id===o.id);
    assert(replacement?.kind===o.kind && o.editable.every(k=>replacement.editable.includes(k)),
      '请保留原版本，无法迁移 '+o.instance+'/'+o.slot);
    if(o.locked)assert(JSON.stringify(replacement)===JSON.stringify(o),'已锁定 '+o.instance+'/'+o.slot);
  }
  validateSeries(next);
  return next;
}

export function setParameters(scene,id,patch){
  const i=member(scene,id);
  assert(i,'未知实例');
  const layers=scene.shots[0].objects.filter(o=>o.instance===id);
  for(const [k,v] of Object.entries(patch)){
    assert(Object.hasOwn(i.params,k) && legal(scene.series.parameters[k],v),'参数无效 '+k);
    assert(!layers.some(o=>o.locked && Object.values(o.bind).includes(k)),'已锁定 '+id+'/'+k);
  }
  Object.assign(i.params,patch);
  for(const o of layers)sync(i,o);
}

export function assignLayer(scene,o,patch){
  assert(!o.locked || Object.keys(patch).every(k=>k==='locked'),'图层已锁定');
  if(o.instance){
    const i=member(scene,o.instance);
    for(const [k,v] of Object.entries(patch)){
      if(k==='locked')continue;
      assert(o.editable.includes(k) && legal(types[k],v),'未公开的属性 '+k);
      (i.overrides[o.slot]??={})[k]=v;
    }
  }
  Object.assign(o,structuredClone(patch));
}
