// Serializable parameters only. The rendering module is loaded on demand.
export const modelLayers=t=>t.shots[0].objects.filter(o=>o.kind==='model');
export const viewFields=['yaw','pitch','zoom'];
const range=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
const index=(n,list)=>Number.isInteger(n)&&n>=0&&n<list.length;
const pose=k=>range(k.yaw,-1080,1080)&&range(k.pitch,-89,89)&&range(k.zoom,20,400);
const finish=m=>typeof m.color==='string'&&/^#[a-f0-9]{6}$/i.test(m.color)&&
  range(m.metalness,0,100)&&range(m.roughness,0,100);
const name=s=>typeof s==='string'&&s.length<=48;

export function validateModel(o,frames){
  const {model:m}=o;
  if(!m||typeof m.digest!=='string'||!/^[a-f0-9]{64}$/.test(m.digest)||
    !Array.isArray(m.materials)||m.materials.length>64||!m.materials.every(v=>name(v.name)&&finish(v))||
    !Array.isArray(m.animations)||m.animations.length>32||!m.animations.every(name)||
    !index(o.material,m.materials)||!finish(o)||!Array.isArray(o.finishes)||
    o.finishes.length!==m.materials.length||!o.finishes.every(v=>v===null||finish(v))||
    !(o.animation===-1||index(o.animation,m.animations)))throw new Error('模型 · 材质或动画引用无效');
  if(!pose(o)||!range(o.light,-180,180)||!range(o.power,0,300)||
    !Array.isArray(o.orbit)||!o.orbit.every((k,i,a)=>pose(k)&&Number.isInteger(k.frame)&&
      k.frame>=0&&k.frame<frames&&(!i||a[i-1].frame<k.frame)))throw new Error('模型 · 镜头、关键帧或灯光超出范围');
}

export function modelProps(model,label){
  const {color,metalness,roughness}=model.materials[0];
  return {model,label:label.slice(0,48),size:290,material:0,finishes:model.materials.map(()=>null),
    color,metalness,roughness,light:-38,power:100,yaw:24,pitch:12,zoom:100,orbit:[],animation:-1};
}

export function selectMaterial(o,material){
  const finishes=[...o.finishes];
  finishes[o.material]={color:o.color,metalness:o.metalness,roughness:o.roughness};
  const {color,metalness,roughness}=finishes[material]??o.model.materials[material];
  finishes[material]=null;
  return {material,finishes,color,metalness,roughness};
}

export function viewAt(o,f){
  const keys=o.orbit,i=keys.findIndex(k=>k.frame>=f);
  if(i<=0){
    const {yaw,pitch,zoom}=(i===0?keys[0]:keys.at(-1))??o;
    return {yaw,pitch,zoom};
  }
  const a=keys[i-1],b=keys[i],u=(f-a.frame)/(b.frame-a.frame);
  const ease=u*u*(3-2*u);
  return Object.fromEntries(viewFields.map(k=>[k,a[k]+(b[k]-a[k])*ease]));
}

export function setView(o,frame,patch){
  const pose={...viewAt(o,frame),...patch};
  if(patch&&!o.orbit.length)return pose;
  const orbit=o.orbit.filter(k=>k.frame!==frame);
  if(patch||orbit.length===o.orbit.length)orbit.push({frame,...pose});
  return {orbit:orbit.sort((a,b)=>a.frame-b.frame),...(!orbit.length&&pose)};
}
