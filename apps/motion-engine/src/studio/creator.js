import {modelProps,replaceGeometry,adjustModel,viewFields} from './model.js';
import {motionLayer,layer} from './scene.js';
import {definition,installMotion} from './motion.js';
import {duration} from './sequence.js';

// Plain component data, usable by the built-in shape editor too.
export function titleDefinition(){
  return {schema:'clickmotion.component/1',id:'studio-title',version:1,name:'章节题签',
    width:560,height:154,inputs:{
      title:{type:'text',label:'主标题',default:'山海之间'},
      kicker:{type:'text',label:'眉题',default:'旅行手记'},
      ink:{type:'color',label:'标题色',default:'#fff9ec'},
      accent:{type:'color',label:'强调色',default:'#94ead2'},
      weight:{type:'number',label:'字重',min:100,max:900,default:700},
      scale:{type:'number',label:'字号',min:18,max:67,default:52}
    },parts:[
      {id:'plate',kind:'rect',width:552,height:146,radius:18,color:'#121928',opacity:[[0,0],[10,.85,'out']]},
      {id:'line',kind:'rect',width:[[0,0],[16,106,'out']],height:3,x:0,y:55,color:'$accent'},
      {id:'kicker',kind:'text',text:'$kicker',size:21,width:490,color:'$accent',y:-40,opacity:[[0,0],[9,1]]},
      {id:'heading',kind:'text',text:'$title',weight:'$weight',size:'$scale',width:510,color:'$ink',
        y:[[0,28],[14,6,'out']],opacity:[[0,0],[12,1,'out']]}
    ]};
}

// A script owns the values it supplies. An instance keeps its identity,
// local edits and timeline placement when the script is run again.
export function writeComponent(t,key,motion,values={},initial={}){
  const items=t.shots[0].objects;
  let o=items.find(v=>v.codeKey===key);
  if(o?.locked)throw new Error('请先解锁实例 '+key);
  if(o&&(o.kind!=='component'||o.motion!==motion))throw new Error('实例类型或组件已变更 '+key);
  if(!definition(t,{motion}))throw new Error('请先安装组件 '+motion);
  if(!o){
    const {at=0,count=duration(t)-at,x=640,y=360,size=100,label=key,follow}=initial;
    o=motionLayer(t,motion,{codeKey:key,label,x,y,size,span:{at,count},...(follow&&{follow}),
      layout:{landscape:{dx:0,dy:0,scale:100,role:'title'},portrait:{dx:0,dy:0,scale:100,role:'title'}}});
    items.push(o);
  }
  o.authored={...o.authored,...values};
  return o.id;
}

export function writeTitle(t,key,values,initial){
  const d=titleDefinition();
  if(!definition(t,{motion:d.id}))installMotion(t,d);
  return writeComponent(t,key,d.id,values,initial);
}

// A changed source file is an explicit replacement. Re-running the same
// file keeps changes from the canvas, including material and orbital edits.
export function writeModel(t,key,model,values={},initial={}){
  const items=t.shots[0].objects;
  let o=items.find(v=>v.codeKey===key);
  if(o&&(o.locked||o.kind!=='model'))throw new Error('请检查实例类型和锁定状态 '+key);
  const fresh=!o;
  if(!o){
    const {x=640,y=360,size=240,label=key,at=0,count=duration(t)-at,follow,orbit=[]}=initial;
    o=layer('model',{...modelProps(model,label),x,y,size,orbit:structuredClone(orbit),
      ...((t.sequence||initial.at!==undefined||initial.count!==undefined)&&{span:{at,count}}),...(follow&&{follow}),codeKey:key});
    items.push(o);
  }else if(o.model.digest!==model.digest){
    if(o.scriptModel!==o.model.digest)throw new Error('模型已在画布替换，请使用当前模型文件');
    Object.assign(o,replaceGeometry(o,model));
  }
  const original=modelProps(model,key);
  for(const [k,v] of Object.entries(values)){
    if(!fresh&&viewFields.includes(k)&&o.orbit.length)continue;
    if(!fresh&&o[k]!== (o.scriptValues?.[k]??original[k]))continue;
    adjustModel(o,o.span?.at??0,k,v);
  }
  o.scriptModel=model.digest;
  o.scriptValues={...o.scriptValues,...values};
  return o.id;
}
