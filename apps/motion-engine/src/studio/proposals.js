import {reviewFocus} from './focus.js';
import {aspectOf,duration} from './sequence.js';
import {assignLayer, member, setParameters} from './components.js';

import {definition,valueOf,setInput} from './motion.js';

const fields=['x','y','size','color','text'];
const controls=['metalness','roughness','light','power','yaw','pitch','zoom'];
const exposed=o=>o.kind==='component'?['x','y','size']:o.kind==='model'?[...fields,...controls]:fields;
// A keyed transform has no single current value without a playhead time.
const animated=(o,k)=>!!(o?.keys?.length&&['x','y'].includes(k)||
  o?.kind==='model'&&o.orbit.length&&['yaw','pitch','zoom'].includes(k));
const check=(ok,msg)=>{if(!ok)throw new Error(msg);};
const header=scene=>({projectId:scene.id,baseRevision:scene.revision,
  ...(scene.series&&{component:scene.series.type,version:scene.series.version})});

export function readObjects(scene,{instanceId,objectId,offset=0}={}){
  const base=header(scene);
  if(scene.sequence||scene.aspect||scene.canvasFrames)base.composition={fps:30,frames:duration(scene),
    aspect:aspectOf(scene)};
  check(Number.isSafeInteger(offset)&&offset>=0,'INVALID_OFFSET');
  if(scene.series&&!objectId&&!instanceId){
    return {...base,parameters:scene.series.parameters,instances:scene.series.instances.map(i=>i.id)};
  }
  const instance=member(scene,instanceId);
  check(instanceId===undefined||instance,'INSTANCE_NOT_FOUND');
  const all=scene.shots[0].objects.filter(o=>(instanceId===undefined||o.instance===instanceId)
    && (objectId===undefined||o.id===objectId));
  check(objectId===undefined||all.length,'OBJECT_NOT_FOUND');
  return {...base,...(instance&&{instanceId,params:instance.params}),
    objects:all.slice(offset,offset+6).map(o=>{
      const d=o.kind==='component'&&definition(scene,o);
      const layout=o.layout?.[aspectOf(scene)];
      const inputs=d&&objectId?Object.keys(d.inputs):[];
      const editable=exposed(o).filter(k=>Object.hasOwn(o,k)&&(!o.instance||o.editable.includes(k))&&
        (!d&&o.kind!=='model'||!animated(o,k)));
      return {id:o.id,kind:o.kind,slot:o.slot,instanceId:o.instance,locked:!!o.locked,
        ...(layout&&{layout:layout.cuts&&!objectId?{...layout,cuts:undefined,cutCount:Object.keys(layout.cuts).length}:layout}),
        ...(o.span&&{at:o.span.at,count:o.span.count}),
        ...(d&&{motion:d.id,version:d.version,...(objectId&&{
          inputs:Object.fromEntries(inputs.map(k=>{
            const p=d.inputs[k];
            return ['$'+k,[p.label,p.type,...(p.type==='number'?[p.min,p.max]:[])]];
          })),overrides:Object.keys(o.params).map(k=>'$'+k)
        })}),
        ...(o.kind==='model'&&{material:o.model.materials[o.material].name,cameraKeys:o.orbit.length}),
        ...(o.keys.length>0&&{animated:true}),fields:Object.fromEntries([
          ...editable.map(k=>[k,o[k]]),...inputs.map(k=>['$'+k,valueOf(d,o,k)])])};
    }),nextOffset:offset+6<all.length?offset+6:null};
}

export function recolor(scene,theme){
  return {...header(scene),changes:scene.series.instances.map(({id})=>({instanceId:id,patch:{theme}}))};
}

// A preview never writes state. Re-run the same checks on acceptance, against
// the current revision. All accepted changes are committed as one undo unit.
export function reviewChanges(studio,request,apply=false){
  const {timeline:scene,revision}=studio.getState();
  if(scene.aiScope||request?.scope!==undefined)return reviewFocus(studio,request,apply);
  const {projectId,component,version,baseRevision,changes}=request;
  check(projectId===scene.id,'PROJECT_MISMATCH');
  check(component===scene.series?.type && version===scene.series?.version,'COMPONENT_VERSION_MISMATCH');
  check(Number.isSafeInteger(baseRevision)&&baseRevision>=1&&baseRevision<=revision,'INVALID_BASE_REVISION');
  check(Array.isArray(changes)&&changes.length>0&&changes.length<=100,'INVALID_CHANGES');
  const conflicts=[],diff=[],seen=new Set();
  for(const {instanceId,objectId,patch} of changes){
    check((typeof instanceId==='string' && objectId===undefined) ||
      (typeof objectId==='string' && instanceId===undefined),'INVALID_TARGET');
    const instance=instanceId!==undefined?member(scene,instanceId):null;
    const layer=scene.shots[0].objects.find(o=>o.id===objectId);
    const target=instance?.params??layer;
    check(target,'TARGET_NOT_FOUND');
    check(patch&&typeof patch==='object'&&!Array.isArray(patch)&&Object.keys(patch).length,'INVALID_PATCH');
    for(const [field,to] of Object.entries(patch)){
      const id=instanceId??objectId;
      const token=(instance?'param:':'main:')+id+':'+field;
      check(!seen.has(token),'DUPLICATE_FIELD');
      seen.add(token);
      const d=layer?.kind==='component'&&definition(scene,layer);
      const input=d&&field.startsWith('$')&&Object.hasOwn(d.inputs,field.slice(1));
      const allowed=instance?Object.hasOwn(target,field):input||
        exposed(layer).includes(field)&&Object.hasOwn(target,field)&&(!layer.instance||layer.editable.includes(field));
      check(allowed,'FIELD_NOT_EXPOSED');
      check(['string','number'].includes(typeof to) && (typeof to!=='number'||Number.isFinite(to)),'INVALID_VALUE');
      const from=input?valueOf(d,layer,field.slice(1)):target[field];
      if(from===to&&!(layer?.kind==='model'&&animated(layer,field)))continue;
      const item={id,field,from,to};
      const locked=instance?scene.shots[0].objects.some(o=>o.instance===id && o.locked &&
        Object.values(o.bind).includes(field)):layer.locked;
      const model=layer?.kind==='model';
      const switched=model&&['color','roughness','metalness'].includes(field)&&studio.fieldRevision('main:'+id+':material')>baseRevision;
      const layoutChanged=layer&&['x','y','size'].includes(field)&&studio.fieldRevision('main:'+id+':layout')>baseRevision;
      const reason=locked?'LOCKED':switched||layoutChanged||studio.fieldRevision(token)>baseRevision?'MODIFIED':
        animated(layer,field)?'ANIMATED':null;
      if(reason){conflicts.push({...item,reason});continue;}
      if(instance)setParameters(scene,id,{[field]:to});
      else if(input)setInput(scene,layer,field.slice(1),to);
      else assignLayer(scene,layer,{[field]:to});
      diff.push(item);
    }
  }
  studio.validate(scene);
  if(apply && diff.length)studio.change(next=>Object.assign(next,scene));
  return {preview:scene,diff,conflicts,revision:apply&&diff.length?revision+1:revision};
}
