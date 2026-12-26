import {motionLayer,validateScene} from './scene.js';
import {titleDefinition} from './creator.js';
import {aspectOf,duration,includesFrame} from './sequence.js';
import {forFormat,defineMotion,definition,instances,valueOf,installMotion,setInput,drawMotion} from './motion.js';
import {builtins} from './motion-presets.js';

const $=id=>document.getElementById(id);
const el=(tag,text='')=>{const v=document.createElement(tag);v.textContent=text;return v;};

function preview(canvas,d,frame,o={params:{},span:{at:0}}){
  const ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
  ctx.clearRect(0,0,w,h);
  const size=90*Math.min(w/d.width,h/d.height);
  ctx.save();
  drawMotion(ctx,d,{...o,size},frame+o.span.at,w/2,h/2);
  ctx.restore();
}

export function setupMotions({get,add,draw,stop,modify,button,seek}){
  const dialog=$('motionGallery'),slider=$('motionSeek'),list=$('motionList');
  let selected,anim,serial=0,scopeOwner;
  $('motionScope').onchange=()=>{const {scene,o}=get();inspect(scene,o);};
  function pause(){
    cancelAnimationFrame(anim);
    anim=null;
    $('motionPlay').textContent='▶';
  }
  function paint(){
    preview($('motionPreview'),selected.d,+slider.value,selected.sample&&forFormat(selected.sample,aspectOf(get().scene)));
    $('motionFrame').textContent=slider.value+' 帧';
  }
  function choose(item,d,importing,shared){
    pause();
    const {scene,frame,o}=get();
    const current=definition(scene,{motion:d.id});
    const affected=instances(scene,d.id);
    const upgrade=!!(importing&&current);
    const sample=upgrade?(o?.motion===d.id?o:affected[0]):undefined;
    const action=$('placeMotion');
    action.disabled=false;
    action.textContent=upgrade?'更新 '+affected.length+' 个实例':'添加到画布';
    $('motionInfo').textContent=d.name+'　v'+d.version;
    $('motionDescription').textContent=d.width+' × '+d.height+'　·　'+
      (Object.values(d.inputs).map(p=>p.label).join(' / ')||'固定图形');
    $('motionStatus').textContent=upgrade?'v'+current.version+' → v'+d.version+'，保留各实例的手动参数与位置。':
      '从第 '+frame+' 帧开始';
    for(const b of list.children)b.setAttribute('aria-pressed',String(b===item));
    selected={d,upgrade,sample};
    const target=$('motionTarget');
    target.hidden=true;
    try{
      const trial=structuredClone(scene);
      if(importing||!current)installMotion(trial,d);
      if(!upgrade)trial.shots[0].objects.push(motionLayer(trial,d.id));
      validateScene(trial);
      if(upgrade){
        target.hidden=false;
        const changes=Object.keys(d.inputs).filter(k=>d.inputs[k].default!==current.inputs[k]?.default);
        const changed=o=>changes.filter(k=>!Object.hasOwn(o.params,k));
        target.replaceChildren(new Option('默认值',''),...affected.map((v,i)=>
          new Option((v.label||'实例 '+(i+1))+' · 第 '+v.span.at+' 帧',v.id)));
        const next=shared?affected.find(v=>changed(v).length):sample;
        target.value=next?.id||'';
        selected.sample=next;
        const show=()=>{
          const v=selected.sample;
          const names=(v?changed(v):changes).map(k=>d.inputs[k].label);
          const hint=names.length?'默认值变化 · '+names.join('、'):'默认值未变';
          $('motionDescription').textContent=hint+(v?'　保留 '+Object.keys(v.params).length+' 项手动调整':'');
        };
        show();
        target.onchange=()=>{
          selected.sample=affected.find(v=>v.id===target.value);
          show();
          paint();
        };
      }
    }catch(e){
      action.disabled=true;
      $('motionStatus').textContent=e.message;
      selected.sample=undefined;
    }
    const last=Math.max(179,...d.parts.flatMap(p=>Object.values(p).filter(Array.isArray).map(v=>v.at(-1)[0])));
    slider.max=last;
    slider.value=selected.sample&&includesFrame(selected.sample.span,frame)?Math.min(last,frame-selected.sample.span.at):42;
    paint();
  }
  function entry(d,importing=false,shared=false){
    const item=button('',()=>choose(item,d,importing,shared));
    const image=el('canvas');
    image.width=128;image.height=84;
    preview(image,d,42);
    const desc=el('span',d.name);
    desc.append(el('small',(shared?'新默认值':importing?'待导入':definition(get().scene,{motion:d.id})?'工程':'内置')+'  ·  v'+d.version));
    item.dataset.motion=d.id;
    item.append(image,desc);
    list.append(item);
    return item;
  }
  $('addMotion').onclick=()=>{
    stop();
    const {scene,o}=get();
    list.replaceChildren();
    const options=[...(scene.motions??[]),...[...builtins(),titleDefinition()].filter(d=>!definition(scene,{motion:d.id}))];
    const items=options.map(d=>entry(d));
    dialog.showModal();
    (items.find(b=>b.dataset.motion===o?.motion)??items[0]).click();
  };
  $('shareMotion').onclick=()=>{
    const {scene,o}=get();
    const d=structuredClone(definition(scene,o));
    d.version++;
    for(const [k,v] of Object.entries(o.params))d.inputs[k].default=v;
    $('addMotion').click();
    const item=entry(d,true,true);
    item.click();item.scrollIntoView({block:'nearest'});
  };
  $('closeMotion').onclick=()=>dialog.close();
  dialog.onclose=()=>{pause();serial++;selected=null;};
  slider.oninput=()=>{pause();paint();};
  $('motionPlay').onclick=()=>{
    if(anim)return pause();
    const start=performance.now(),first=+slider.value;
    $('motionPlay').textContent='Ⅱ';
    function tick(){
      const f=(first+Math.floor((performance.now()-start)*.03))%(+slider.max+1);
      if(+slider.value!==f){slider.value=f;paint();}
      anim=requestAnimationFrame(tick);
    }
    anim=requestAnimationFrame(tick);
  };
  $('importMotion').onclick=()=>{pause();$('motionFile').click();};
  $('motionFile').onchange=async e=>{
    const file=e.target.files[0];
    e.target.value='';
    if(!file)return;
    const token=++serial;
    try{
      if(file.size>131072)throw new Error('请导入 128 KiB 以内的 JSON 文件');
      const data=await file.text();
      if(token!==serial||!dialog.open)return;
      const d=defineMotion(JSON.parse(data));
      list.querySelector('[data-import]')?.remove();
      const item=entry(d,true);
      item.dataset.import='';
      item.click();item.scrollIntoView({block:'nearest'});
    }catch(err){
      if(token!==serial)return;
      $('placeMotion').disabled=true;
      $('motionStatus').textContent=err instanceof SyntaxError?'组件 JSON 格式有误':err.message;
    }
  };
  $('placeMotion').onclick=()=>{
    const {d,upgrade}=selected,{scene,frame}=get();
    dialog.close();
    if(upgrade)return modify(t=>installMotion(t,d));
    const o=motionLayer(scene,d.id,{span:{at:frame,count:duration(scene)-frame}});
    if(d.id==='studio-title')o.layout={landscape:{role:'title',dx:0,dy:0,scale:100},portrait:{role:'title',dx:0,dy:0,scale:100}};
    add(o,t=>{if(!definition(t,o))installMotion(t,d);});
  };
  $('duplicateMotion').onclick=()=>{
    const {o,frame}=get();
    const clone=structuredClone(o);
    clone.id=crypto.randomUUID();
    delete clone.codeKey;
    clone.label=((o.label||definition(get().scene,o).name).slice(0,43)+' 副本');
    for(const p of [clone,...clone.keys]){
      p.x+=p.x>640?-36:36;
      p.y+=p.y>360?-36:36;
    }
    add(clone);
    if(!includesFrame(o.span,frame))seek(o.span.at);
  };
  $('downloadMotion').onclick=()=>{
    const {scene,o}=get(),d=definition(scene,o);
    const link=el('a');
    link.download=d.id+'-v'+d.version+'.component.json';
    link.href='data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(d));
    link.click();
  };
  function inspect(scene,o){
    $('addMotion').hidden=!!scene.series;
    $('motionPanel').hidden=o?.kind!=='component';
    if(o?.kind!=='component')return;
    $('color').parentElement.hidden=true;
    const d=definition(scene,o);
    const mode=aspectOf(scene),scope=$('motionScope');
    if(scopeOwner!==o.id){scopeOwner=o.id;scope.value=o.codeKey||o.byFormat?'here':'all';}
    const aspect=scope.value==='here'?mode:undefined;
    scope.options[1].textContent=mode==='portrait'?'仅竖版':'仅横版';
    scope.disabled=!!o.locked;
    $('motionName').textContent=d.name;
    $('scopeHint').textContent=(o.codeKey?'代码标识 '+o.codeKey+'。':'')+(aspect?
      '本版修改优先，↶ 恢复共用值。':'共用修改会保留各画幅已单独调整的值。');
    $('motionVersion').textContent='v'+d.version+'  ·  '+instances(scene,d.id).length+' 个实例';
    $('duplicateMotion').disabled=!!o.locked;
    $('shareMotion').hidden=!!aspect||o.locked||!Object.keys(o.params).some(k=>o.params[k]!==d.inputs[k].default);
    $('downloadMotion').title='导出共享定义和默认值，不含当前图层的单独调整';
    $('motionParams').replaceChildren();
    for(const [k,p] of Object.entries(d.inputs)){
      const label=el('label'),name=el('span',p.label),input=el('input');
      const commit=v=>modify(t=>setInput(t,instances(t,d.id).find(i=>i.id===o.id),k,v,aspect));
      const reset=button('↶',()=>commit(undefined));
      const local=Object.hasOwn(o.byFormat?.[mode]??{},k),custom=Object.hasOwn(o.params,k);
      const origin=aspect&&local?'本版':custom?'手改':Object.hasOwn(o.authored??{},k)?'代码':'默认';
      const badge=el('small',origin);
      badge.className=origin==='本版'||origin==='手改'?'custom':'';
      name.append(badge);
      reset.disabled=!!o.locked||!(aspect?local:custom);
      reset.title='还原'+p.label+' · '+(aspect?valueOf(d,o,k):o.authored?.[k]??p.default);
      reset.setAttribute('aria-label','还原'+p.label);
      name.title=p.label;
      input.type=p.type;
      input.id='motion-'+k;
      input.disabled=!!o.locked;
      if(p.type==='number'){
        input.min=p.min;input.max=p.max;input.step='any';input.title=p.min+' – '+p.max;
      }else if(p.type==='text')input.maxLength=64;
      input.required=true;
      input.value=valueOf(d,o,k,aspect);
      const read=()=>p.type==='number'?input.valueAsNumber:input.value;
      input.oninput=()=>{
        stop();
        const prior=o.params,formats=o.byFormat;
        o.params={...prior};
        if(formats)o.byFormat=structuredClone(formats);
        try{
          try{setInput(scene,o,k,read(),aspect);}
          catch{return;} // Incomplete typing is checked on commit.
          draw();
        }finally{o.params=prior;if(formats)o.byFormat=formats;else delete o.byFormat;}
      };
      input.onchange=()=>commit(read());
      const row=el('div');
      label.append(name,input);
      row.append(label,reset);
      $('motionParams').append(row);
    }
  }
  return {inspect};
}
