import {definition,valueOf} from './motion.js';
import {identifyParts,references} from './motion-author.js';

// Only public bindings can become proposal fields. Counts include references
// on other pages, so a shared input never looks local to one shape.
export function readParts(scene,{objectId,offset=0}){
  if(!Number.isSafeInteger(offset)||offset<0)throw new Error('INVALID_OFFSET');
  const o=scene.shots[0].objects.find(v=>v.id===objectId&&v.kind==='component');
  if(!o)throw new Error('COMPONENT_NOT_FOUND');
  const d=identifyParts(definition(scene,o)),uses=new Map();
  const parts=d.parts.map(p=>{
    const bindings={},keys={};
    for(const [k,v] of Object.entries(p)){
      if(Array.isArray(v))keys[k]=v.length;
      const names=references(v);
      if(!names.length)continue;
      bindings[k]=names.length===1?names[0]:names;
      for(const name of names)uses.set(name,(uses.get(name)??0)+1);
    }
    return {id:p.id,kind:p.kind,bindings,...(Object.keys(keys).length&&{keys})};
  });
  const page=parts.slice(offset,offset+6);
  const fields={};
  for(const p of page)for(const token of Object.values(p.bindings).flat()){
    const k=token.slice(1),input=d.inputs[k];
    fields[token]={value:valueOf(d,o,k),uses:uses.get(token),...(Object.hasOwn(o.params,k)&&{override:true}),
      ...(input.type==='number'&&{range:[input.min,input.max]})};
  }
  return {projectId:scene.id,baseRevision:scene.revision,objectId,motion:d.id,version:d.version,
    locked:!!o.locked,parts:page,fields,nextOffset:parts.length>offset+6?offset+6:null};
}
