import {modelLayers,modelProps,selectMaterial,setView,viewAt,viewFields} from './model.js';
import {layer,prepareModels} from './scene.js';
import {duration} from './sequence.js';

const $=id=>document.getElementById(id);
const controls={
  metalness:['金属度',0,100,'%'],roughness:['粗糙度',0,100,'%'],
  yaw:['环绕',-1080,1080,'°'],pitch:['俯仰',-89,89,'°'],zoom:['推拉',20,400,'%'],
  light:['方向',-180,180,'°'],power:['强度',0,300,'%']
};
const fields=Object.keys(controls);

export function setupModels({get,stop,run,add,edit,seek,draw,notice,button}){
  let signature='',serial=Promise.resolve(),pending=false,epoch=0,active='surface';
  const toggle=key=>{
    active=key;
    for(const b of $('modelTabs').children){
      $(b.dataset.panel).hidden=b.dataset.panel!==key;
      b.setAttribute('aria-pressed',String(b.dataset.panel===key));
    }
  };
  for(const b of $('modelTabs').children)b.onclick=()=>toggle(b.dataset.panel);
  toggle(active);

  // Serialize WebGL resource swaps, discarding stale completions when
  // switching projects, removing a layer or undoing during a load.
  function sync(scene){
    const layers=modelLayers(scene);
    $('addModel').hidden=!!scene.series;
    $('addModel').disabled=layers.length>=4;
    const next=layers.map(o=>o.model.digest).sort().join('/');
    if(next===signature)return;
    signature=next;
    pending=true;
    $('propose').disabled=true;
    $('stageMessage').hidden=false;
    $('stageMessage').textContent='正在载入模型…';
    const id=++epoch;
    serial=serial.then(async()=>{
      if(id!==epoch)return;
      try{
        await prepareModels(scene);
        if(id!==epoch)return;
        pending=false;
        $('propose').disabled=false;
        $('stageMessage').hidden=true;
        draw();
      }catch(e){
        if(id!==epoch)return;
        pending=true;
        $('stageMessage').textContent='模型未载入 · '+e.message;
        notice('可撤销导入或在左侧选择并移除模型');
      }
    });
  }

  $('addModel').onclick=()=>{stop();$('modelPicker').click();};
  $('modelPicker').onchange=run(async()=>{
    const file=$('modelPicker').files[0];
    $('modelPicker').value='';
    if(!file)return;
    if(file.size>32*1024*1024||!file.name.toLowerCase().endsWith('.glb'))
      throw new Error('请选择 32 MB 以内的 GLB 文件');
    const {scene,frame}=get();
    notice('正在检查模型…');
    const response=await fetch('model',{method:'POST',body:file,headers:{'Content-Type':'model/gltf-binary'}});
    const model=await response.json();
    if(!response.ok)throw new Error(model.error);
    if(scene!==get().scene)throw new Error('工程已变化，请重新选择模型');
    const props=modelProps(model,file.name.slice(0,-4)||'模型');
    if(scene.sequence)props.span={at:frame,count:duration(scene)-frame};
    add(layer('model',props));
  });

  function change(k,v){
    const {o,frame}=get();
    return viewFields.includes(k)?setView(o,frame,{[k]:v}):{[k]:v};
  }
  function show(k,n){
    $('prop-'+k).value=n;
    $('value-'+k).textContent=Math.round(n)+controls[k][3];
  }
  for(const k of fields){
    const [name,min,max]=controls[k],row=document.createElement('label');
    const input=document.createElement('input'),output=document.createElement('output');
    row.className='modelProp';row.textContent=name;
    input.type='range';input.min=min;input.max=max;input.id='prop-'+k;
    input.setAttribute('aria-label',name);
    output.id='value-'+k;
    row.append(input,output);
    $(viewFields.includes(k)?'cameraProps':['light','power'].includes(k)?'lighting':'surface').append(row);
    input.onpointerdown=input.onkeydown=stop;
    input.oninput=()=>{
      const {o}=get();
      if(o.locked)return;
      const v=input.valueAsNumber;
      // Preview locally while dragging, then commit exactly one undo unit.
      const before={...o};
      Object.assign(o,change(k,v));
      try{show(k,v);draw();}finally{Object.assign(o,before);}
    };
    input.onchange=()=>edit(change(k,input.valueAsNumber));
    input.onpointercancel=()=>{show(k,get().o[k]);draw();};
  }
  $('material').onchange=e=>edit(selectMaterial(get().o,+e.target.value));
  $('resetFinish').onclick=()=>{
    const {o}=get(),{color,metalness,roughness}=o.model.materials[o.material];
    edit({color,metalness,roughness});
  };
  $('motionClip').onchange=e=>edit({animation:+e.target.value});
  $('viewKey').onclick=()=>{
    const {o,frame}=get();
    edit(setView(o,frame));
  };
  for(const hex of ['#ff632c','#ffe4b8','#73dcbd','#52a3fe','#c3b2ff','#343740']){
    const b=button('',()=>edit({color:hex}));
    b.style.background=hex;b.title=hex;b.setAttribute('aria-label','材质色 '+hex);
    $('finishes').append(b);
  }
  function inspect(o){
    const isModel=o?.kind==='model';
    $('modelPanel').hidden=!isModel;
    $('color').parentElement.hidden=isModel;
    if(!isModel)return;
    $('material').replaceChildren(...o.model.materials.map((m,i)=>new Option(m.name,i)));
    $('material').value=o.material;
    $('modelColor').value=o.color;
    $('modelColor').onchange=e=>edit({color:e.target.value});
    for(const b of $('finishes').children)b.setAttribute('aria-pressed',b.title===o.color);
    $('motionClip').replaceChildren(new Option('关闭',-1),...o.model.animations.map((a,i)=>new Option(a,i)));
    $('motionClip').value=o.animation;
    $('motionClip').parentElement.hidden=!o.model.animations.length;
    for(const k of fields)show(k,o[k]);
    for(const input of $('modelPanel').querySelectorAll('select,input,#viewKey,#resetFinish,#finishes button'))
      input.disabled=!!o.locked;
    $('viewKeys').replaceChildren(...o.orbit.map(k=>button('◆ '+k.frame,()=>seek(k.frame))));
  }
  function clock(o,frame){
    if(o?.kind!=='model'||active!=='cameraProps')return;
    const view=viewAt(o,frame);
    for(const k of viewFields)show(k,view[k]);
    $('viewKey').textContent=o.orbit.some(k=>k.frame===frame)?'◆　删除镜头关键帧':'◇　添加镜头关键帧';
    for(const [i,b] of [...$('viewKeys').children].entries())
      b.setAttribute('aria-current',String(o.orbit[i]?.frame===frame));
  }
  for(const b of $('modelTabs').children)b.addEventListener('click',()=>clock(get().o,get().frame));
  return {sync,inspect,clock,ready:()=>!pending,hasModels:()=>!!signature};
}
