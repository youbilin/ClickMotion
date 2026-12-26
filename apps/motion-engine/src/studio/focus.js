import {adjustModel,viewAt,modelControls} from './model.js';
import {definition,valueOf,setInput} from './motion.js';
import {aspectOf,duration} from './sequence.js';

const check=(ok,msg)=>{if(!ok)throw new Error(msg);};
const find=(t,id)=>t.shots[0].objects.find(o=>o.id===id);
const plain=o=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.getPrototypeOf(o)===Object.prototype;

export function focusFields(t,o,aspect,frame){
  if(o?.kind==='model'){
    const view=viewAt(o,frame);
    return Object.entries(modelControls).map(([key,[label,rule]])=>({key,label,rule,value:view[key]??o[key]}));
  }
  if(o?.kind!=='component')return [];
  const d=definition(t,o);
  return Object.entries(d.inputs).map(([key,p])=>({
    key:'$'+key,label:p.label,value:valueOf(d,o,key,aspect),
    rule:p.type==='number'?[p.min,p.max]:p.type
  }));
}
function binding(t,o){
  if(o.kind==='model')return [o.model.digest,o.material].join('/');
  check(o.kind==='component','SCOPE_STALE');
  const d=definition(t,o);
  return [d.id,d.version].join('/');
}

export function restrictObject(t,id,keys,frame){
  const o=find(t,id);
  check(o&&!o.locked,'LOCKED');
  const aspect=aspectOf(t);
  const a=o.span?.at??0,b=a+(o.span?.count??duration(t));
  const at=Math.max(a,Math.min(b-1,frame));
  const fields=focusFields(t,o,aspect,at);
  check(Array.isArray(keys)&&keys.length>0&&new Set(keys).size===keys.length&&
    keys.every(k=>fields.some(f=>f.key===k)),'FIELD_NOT_EXPOSED');
  t.aiScope={id,token:crypto.randomUUID(),aspect,frame:at,keys:[...keys],binding:binding(t,o)};
}

// The saved selection is authoritative. A caller cannot select a sibling
// by supplying its id, another query type or a wider list of properties.
export function focusBrief(t,args={}){
  const a=t.aiScope;
  check(a&&(!args.objectId||args.objectId===a.id)&&(!args.aspect||args.aspect===a.aspect),'SCOPE_MISMATCH');
  const o=find(t,a.id);
  check(o&&!o.locked&&Number.isInteger(a.frame)&&a.frame>=0&&a.frame<duration(t)&&
    (!o.span||a.frame>=o.span.at&&a.frame<o.span.at+o.span.count)&&
    ['landscape','portrait'].includes(a.aspect)&&binding(t,o)===a.binding,'SCOPE_STALE');
  const fields=focusFields(t,o,a.aspect,a.frame);
  const patch={},rules={};
  for(const k of a.keys){
    const field=fields.find(f=>f.key===k);
    check(field,'SCOPE_STALE');
    patch[k]=field.value;rules[k]=field.rule;
  }
  return {projectId:t.id,baseRevision:t.revision,scope:a.token,objectId:a.id,aspect:a.aspect,frame:a.frame,patch,rules};
}

export function reviewFocus(studio,request,apply=false){
  const {timeline:t,revision}=studio.getState(),a=t.aiScope;
  check(plain(request)&&Object.keys(request).every(k=>['ok','projectId','baseRevision','scope','objectId','aspect','frame','patch','rules'].includes(k)),
    'INVALID_PATCH');
  check(a&&request.projectId===t.id&&request.scope===a.token&&request.objectId===a.id&&
    request.aspect===a.aspect&&request.frame===a.frame,'SCOPE_MISMATCH');
  const brief=focusBrief(t),o=find(t,a.id),diff=[],conflicts=[];
  check(Number.isSafeInteger(request.baseRevision)&&request.baseRevision>=1&&request.baseRevision<=revision,'INVALID_BASE_REVISION');
  check(plain(request.patch)&&Object.keys(request.patch).length,'INVALID_PATCH');
  for(const [field,to] of Object.entries(request.patch)){
    check(Object.hasOwn(brief.patch,field),'FIELD_NOT_EXPOSED');
    const from=brief.patch[field];
    if(from===to)continue;
    const item={id:o.id,field,from,to};
    if(request.baseRevision!==revision){
      const key='main:'+o.id+':'+field;
      const modified=Math.max(studio.fieldRevision(key),studio.fieldRevision(key+':'+a.aspect))>request.baseRevision;
      conflicts.push({...item,reason:modified?'MODIFIED':'STALE'});
      continue;
    }
    if(o.kind==='model')adjustModel(o,a.frame,field,to);
    else setInput(t,o,field.slice(1),to,a.aspect);
    diff.push(item);
  }
  studio.validate(t);
  if(apply&&diff.length)studio.change(next=>Object.assign(next,t));
  return {preview:t,diff,conflicts,revision:revision+Number(apply&&!!diff.length)};
}
