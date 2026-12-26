import {forFormat,definition,instances,defineMotion,drawMotion,partFields,partDefault,sampleField,sampleMotion} from './motion.js';
import {identifyParts,extractMotion,publishDraft,expose,bound,pruneInputs,references,bindingCounts,setPartField,toggleKey,moveKey} from './motion-author.js';

const $=id=>document.getElementById(id);
const labels={weight:'字重',x:'水平 X',y:'垂直 Y',scale:'缩放',angle:'旋转 °',opacity:'透明度',size:'字号',width:'宽度',height:'高度',stroke:'描边',radius:'圆角',text:'内容',color:'颜色'};
const kinds={ellipse:'椭圆',text:'文字',rect:'矩形'};
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const round=v=>Math.round(v*1000)/1000;
const base={span:{at:0},params:{}};
const raw=(p,k)=>p[k]??partDefault(k);
const currentKey=(v,f)=>Array.isArray(v)?v.find(a=>a[0]===f):undefined;
const measureCtx=document.createElement('canvas').getContext('2d');
function measure({text,size,weight=700}){
  measureCtx.font=weight+' '+size+'px "Segoe UI","Microsoft YaHei",sans-serif';
  measureCtx.textAlign='center';
  measureCtx.textBaseline='middle';
  const m=measureCtx.measureText(text);
  return {width:m.width,left:m.actualBoundingBoxLeft,right:m.actualBoundingBoxRight,
    top:m.actualBoundingBoxAscent,bottom:m.actualBoundingBoxDescent};
}
function bounds(p){
  const s=p.scale??1;
  return [p.x??0,p.y??0,(p.angle??0)*Math.PI/180,
    (p.kind==='text'?Math.min(p.width,measure(p).width):p.width)*s/2,
    (p.kind==='text'?p.size*1.2:p.height)*s/2];
}
function hit(p,x,y){
  const [cx,cy,a,w,h]=bounds(p);
  const dx=x-cx,dy=y-cy;
  if(!w||!h||p.opacity===0)return false;
  const u=Math.abs(dx*Math.cos(a)+dy*Math.sin(a)),v=Math.abs(dy*Math.cos(a)-dx*Math.sin(a));
  const inside=(rx,ry)=>rx>0&&ry>0&&(p.kind==='ellipse'?(u/rx)**2+(v/ry)**2<=1:u<=rx&&v<=ry);
  const pad=2+(p.stroke??0)*(p.scale??1)/2;
  return inside(w+pad,h+pad)&&(!p.stroke||!inside(w-pad,h-pad));
}

export function setupAuthor({get,commit,button,stop,notice}){
  const dialog=$('author'),stage=$('partStage'),curve=$('curve'),list=$('parts');
  let source,d,layer,siblings,selected,axis,frame,last,grouping,history,future,anim,drag,chart;
  const part=()=>d.parts.find(p=>p.id===selected);
  const sample=()=>{
    const o=siblings.find(o=>o.id===$('draftSample').value);
    return o?forFormat({...o,params:{...o.authored,...o.params}},source.sequence?.aspect??source.aspect??'landscape'):base;
  };
  const at=(p,k,f=frame)=>sampleField(d,sample(),raw(p,k),f);
  const warn=(message='')=>{
    $('draftStatus').textContent=message||($('draftSample').value?'已覆盖的值请在工作台调整，切换到「预览默认值」可改定义':'编辑组件默认值，保留实例的单独调整');
    $('draftStatus').className=message?'problem':'';
    $('draftStatus').title=message;
  };
  function pause(){
    cancelAnimationFrame(anim);anim=null;
    $('draftPlay').textContent='▶';
  }
  const snap=()=>({d,selected,axis,frame});
  function restore(state){
    ({d,selected,axis,frame}=state);
    refresh();
  }
  function change(fn){
    pause();
    const prior=snap();
    d=structuredClone(d);
    try{
      fn(part());
      pruneInputs(d,siblings);
      defineMotion(d);
      if(JSON.stringify(prior.d)!==JSON.stringify(d)){
        history.push(prior);
        if(history.length>60)history.shift();
        future=[];
      }
    }catch(e){restore(prior);warn(e.message);return;}
    refresh();
  }
  function travel(a,b){
    if(!a.length)return;
    pause();b.push(snap());restore(a.pop());
  }
  $('draftUndo').onclick=()=>travel(history,future);
  $('draftRedo').onclick=()=>travel(future,history);

  function open(create){
    stop();
    const {scene,frame:now,o,ids}=get();
    if(create&&!ids.length||!create&&(o?.kind!=='component'||o.locked))return;
    grouping=create;
    source=structuredClone(scene);
    try{
      const id=grouping?extractMotion(source,ids,measure):o.id;
      layer=source.shots[0].objects.find(v=>v.id===id);
      d=identifyParts(definition(source,layer));
      defineMotion(d);
    }catch(e){notice(e.message);return;}
    siblings=instances(source,d.id);
    frame=clamp(now-layer.span.at,0,layer.span.count-1);
    history=[];future=[];drag=null;
    const initial=d.parts.find(p=>p.kind==='text')||d.parts.at(-1);
    selected=initial.id;
    axis=Object.keys(labels).find(k=>Array.isArray(initial[k]))||'x';
    const scope=$('draftScope');
    scope.hidden=grouping;
    const shared=new Option('更新全部 '+siblings.length+' 处','shared');
    shared.disabled=siblings.some(o=>o.locked);
    scope.replaceChildren(shared,new Option('独立为新组件','single'));
    scope.value=siblings.length===1?'shared':'single';
    $('commitDraft').textContent=grouping?'创建组件':'应用';
    $('draftSample').replaceChildren(new Option('预览默认值',''),...siblings.map((o,i)=>
      new Option((o.label||'实例 '+(i+1))+' · '+Object.keys(o.params).length+' 项覆盖',o.id)));
    $('draftSample').hidden=grouping;
    $('draftSample').value=layer.byFormat||layer.authored||Object.keys(layer.params).length?layer.id:'';
    dialog.showModal();
    refresh();
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
    if(grouping)$('draftName').select();
  }
  $('groupMotion').onclick=()=>open(true);
  $('editMotion').onclick=()=>open(false);
  $('commitDraft').onclick=()=>{
    pause();
    try{
      commit(source.revision,layer.id,next=>{
        if(grouping){
          const created=structuredClone(source);
          created.motions[created.motions.findIndex(m=>m.id===d.id)]=structuredClone(d);
          Object.assign(next,created);
        }else publishDraft(next,layer.id,d,$('draftScope').value);
      });
      dialog.close();
    }catch(e){warn(e.message);}
  };
  $('discardDraft').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    if(dialog.open)return;
    pause();drag=null;source=d=layer=siblings=history=future=null;
  };
  dialog.oncancel=e=>{if(history.length&&!confirm('放弃本次组件修改？'))e.preventDefault();};
  $('draftScope').onchange=()=>{refresh();};
  $('draftSample').onchange=()=>{pause();refresh();};
  for(const k of ['name','width','height']){
    const input=$('draft'+k[0].toUpperCase()+k.slice(1));
    input.onchange=()=>change(()=>{d[k]=k==='name'?input.value.trim():input.valueAsNumber;});
  }

  function choose(id){
    pause();
    selected=id;
    const p=part();
    axis=Object.keys(labels).find(k=>Array.isArray(p[k]))||'x';
    refresh();
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
  }
  for(const b of $('partTools').children)b.onclick=()=>change(()=>{
    const kind=b.dataset.add;
    const p={id:'p-'+crypto.randomUUID().slice(0,12),kind,color:'#83dfd5',width:Math.min(120,d.width)};
    if(kind==='text')Object.assign(p,{text:'Title',size:36,width:Math.min(320,d.width),color:'#ffffff'});
    else p.height=Math.min(120,d.height);
    d.parts.push(p);
    selected=p.id;axis='x';list.scrollTop=0;
  });
  for(const [id,step] of [['partUp',1],['partDown',-1],['dropPart',0]])$(id).onclick=()=>change(p=>{
    const index=d.parts.indexOf(p);
    d.parts.splice(index,1);
    if(step)d.parts.splice(index+step,0,p);
    else{
      selected=d.parts[Math.min(index,d.parts.length-1)].id;
      axis='x';
    }
  });

  function refresh(){
    warn();
    const p=part(),i=d.parts.indexOf(p);
    const scope=$('draftScope').value;
    $('draftTip').textContent=grouping?'创建后可用一次撤销还原图层':scope==='shared'?
      'v'+d.version+' → v'+(d.version+1)+'　更新 '+siblings.length+' 处':
      (siblings.some(o=>o.locked)?'有关联图层锁定，仅修改当前实例':'仅修改当前实例，原定义保留在组件库');
    $('draftUndo').disabled=!history.length;
    $('draftRedo').disabled=!future.length;
    $('draftName').value=d.name;
    $('draftWidth').value=d.width;
    $('draftHeight').value=d.height;
    $('draftInfo').textContent=d.width+' × '+d.height+'　30 fps';
    last=Math.max(($('draftSample').value?sample():layer).span.count-1,...d.parts.flatMap(v=>Object.values(v).filter(Array.isArray).map(a=>a.at(-1)[0])));
    frame=clamp(frame,0,last);
    $('draftSeek').max=$('draftFrame').max=$('keyTime').max=last;
    $('draftEnd').textContent='/ '+last;
    $('partCount').textContent=d.parts.length;
    $('partName').textContent=kinds[p.kind]+'　'+p.id;
    $('partUp').disabled=i===d.parts.length-1;
    $('partDown').disabled=i===0;
    $('dropPart').disabled=d.parts.length===1;
    const pos=list.scrollTop;
    list.replaceChildren(...d.parts.map((v,index)=>{
      const b=button('',()=>choose(v.id)),icon=document.createElement('i'),name=document.createElement('span');
      icon.style.background=at(v,'color');
      name.textContent=v.kind==='text'?at(v,'text'):kinds[v.kind]+' '+(index+1);
      b.dataset.part=v.id;b.dataset.kind=v.kind;b.title=v.id+' · '+name.textContent;
      b.setAttribute('aria-pressed',String(v.id===selected));
      b.append(icon,name);
      return b;
    }).reverse());
    list.scrollTop=pos;
    const types=partFields(p.kind);
    const keys=Object.keys(labels).filter(k=>Array.isArray(types[k]));
    if(!keys.includes(axis))axis='x';
    $('curveField').replaceChildren(...keys.map(k=>new Option(labels[k]+(Array.isArray(p[k])?'  ◆':''),k)));
    const uses=bindingCounts(d);
    const rows=[];
    for(const k of ['text','color',...keys]){
      if(!types[k])continue;
      const row=document.createElement('div'),input=document.createElement('input'),v=raw(p,k);
      const name=button(labels[k],()=>{pause();axis=k;draw();});
      name.disabled=!keys.includes(k);
      name.title=name.disabled?labels[k]:'查看'+labels[k]+'曲线';
      input.id='part-'+k;
      input.type=keys.includes(k)?'number':types[k];
      input.setAttribute('aria-label',labels[k]);
      if(input.type==='number'){
        [input.min,input.max]=types[k];input.step='any';
      }else if(k==='text')input.maxLength=64;
      input.onfocus=pause;
      input.onchange=()=>change(target=>{
        const value=input.type==='number'?input.valueAsNumber:input.value;
        if(bound(v))d.inputs[v.slice(1)].default=value;
        else setPartField(target,k,frame,value);
        if(keys.includes(k))axis=k;
      });
      const toggle=button(bound(v)?'−':'＋',()=>change(target=>{
        if(bound(v)){
          const key=v.slice(1);
          if(siblings.some(o=>Object.hasOwn(o.params,key)))throw new Error('请先还原参数 '+v+' 的单独调整');
          target[k]=d.inputs[key].default;
        }else expose(d,target,k,labels[k]+' '+(i+1));
      }));
      toggle.title=bound(v)?'取消绑定，保留默认值 '+v:'公开'+labels[k]+'给实例';
      toggle.setAttribute('aria-label',toggle.title);
      toggle.dataset.expose=k;
      toggle.disabled=Array.isArray(v);
      row.append(name,input,toggle);
      const names=references(v);
      if(names.length){
        const hint=document.createElement('small');
        hint.textContent=names.map(name=>{
          const n=uses.get(name);
          return name+(n>1?' · 共用 '+n+' 处':'');
        }).join(' / ')+(names.some(t=>Object.hasOwn(sample().params,t.slice(1)))?' · 已覆盖':'');
        hint.title=hint.textContent;
        row.append(hint);
      }
      rows.push(row);
    }
    $('partFields').replaceChildren(...rows);
    draw();
  }

  function drawStage(){
    stage.style.setProperty('--ratio',d.width/d.height);
    const scale=Math.min(2048/Math.max(d.width,d.height),Math.max(1,2*stage.clientWidth/d.width));
    const width=Math.round(d.width*scale),height=Math.round(d.height*scale);
    if(stage.width!==width||stage.height!==height){
      stage.width=width;stage.height=height;
    }
    const ctx=stage.getContext('2d'),x=d.width/2,y=d.height/2;
    ctx.clearRect(0,0,width,height);
    ctx.save();ctx.scale(width/d.width,height/d.height);
    drawMotion(ctx,d,{...sample(),size:100,span:{at:0}},frame,x,y);
    ctx.restore();
    if(anim)return;
    const p=part(),[cx,cy,a,w,h]=bounds(sampleMotion(d,{params:sample().params,span:{at:0}},frame)[d.parts.indexOf(p)]);
    const u=d.width/Math.max(1,stage.clientWidth);
    ctx.save();ctx.scale(width/d.width,height/d.height);ctx.translate(x,y);
    ctx.strokeStyle='#83dfd5';ctx.lineWidth=1.5*u;
    if((Array.isArray(p.x)||Array.isArray(p.y))&&!drag){
      ctx.beginPath();ctx.setLineDash([3*u,4*u]);
      for(let f=0;f<=last;f++)ctx.lineTo(at(p,'x',f),at(p,'y',f));
      ctx.stroke();ctx.setLineDash([]);
    }
    ctx.translate(cx,cy);ctx.rotate(a);
    ctx.strokeRect(-w-3*u,-h-3*u,2*w+6*u,2*h+6*u);
    ctx.fillStyle='#83dfd5';
    for(const dx of [-1,1])for(const dy of [-1,1])
      ctx.fillRect(dx*(w+3*u)-3*u,dy*(h+3*u)-3*u,6*u,6*u);
    ctx.restore();
  }

  function drawChart(){
    const p=part(),v=raw(p,axis),keys=Array.isArray(v)?v:[],key=currentKey(v,frame);
    const prev=keys.findLast(a=>a[0]<frame),next=keys.find(a=>a[0]>frame);
    $('togglePartKey').textContent=key?'◆ 删除关键帧':'◇ 添加关键帧';
    $('togglePartKey').disabled=bound(v)||!last;
    $('keyEase').disabled=!key||!prev;
    $('keyEase').value=key?.[2]??'linear';
    $('keyTime').disabled=!key;
    $('keyTime').value=key?frame:'';
    $('keyHint').textContent=bound(v)?'当前值绑定到 '+v:key?!prev?'起点无需缓动':'缓动作用于前一段曲线':
      !keys.length?'添加后将创建起点与终点':'点选曲线上的关键帧';
    $('keyPrev').disabled=!prev;$('keyNext').disabled=!next;
    $('keyPrev').onclick=()=>seek(prev[0]);$('keyNext').onclick=()=>seek(next[0]);
    $('curveHint').textContent=keys.length?keys.length+' 个关键帧，拖动圆点可调整时间':'点击曲线定位帧';
    const w=Math.max(130,curve.clientWidth),h=Math.max(64,curve.clientHeight);
    if(curve.width!==2*w||curve.height!==2*h){curve.width=2*w;curve.height=2*h;}
    const ctx=curve.getContext('2d');
    const values=keys.length?keys.map(a=>at(p,axis,a[0])):[at(p,axis)];
    const lo=Math.min(...values),hi=Math.max(...values);
    const x=f=>54+(w-70)*f/Math.max(1,last);
    const y=v=>hi===lo?h/2:15+(h-30)*(hi-v)/(hi-lo);
    ctx.save();ctx.scale(2,2);ctx.clearRect(0,0,w,h);
    ctx.font='11px "Segoe UI",sans-serif';ctx.textBaseline='middle';
    ctx.strokeStyle='#31333c';ctx.fillStyle='#adaebe';
    for(let i=0;i<=4;i++){
      const row=15+i*(h-30)/4;
      ctx.beginPath();ctx.moveTo(x(0),row);ctx.lineTo(w-16,row);ctx.stroke();
      if(i%2===0&&(hi!==lo||i===2))ctx.fillText(String(round(hi-(hi-lo)*i/4)),8,row,42);
    }
    ctx.beginPath();ctx.strokeStyle='#83dfd5';ctx.lineWidth=2;
    for(let f=0;f<=last;f++)ctx.lineTo(x(f),y(at(p,axis,f)));
    ctx.stroke();
    ctx.fillStyle='#ffbb8b';ctx.fillRect(x(frame)-.75,3,1.5,h-6);
    const nodes=keys.map(([time],i)=>({x:x(time),y:y(values[i]),time}));
    for(const node of nodes){
      ctx.fillStyle=node.time===frame?'#ffbb8b':'#eaf9fa';
      ctx.beginPath();ctx.arc(node.x,node.y,node.time===frame?5:4,0,Math.PI*2);ctx.fill();
    }
    ctx.restore();
    chart={nodes,frameAt:px=>clamp(Math.round((px-54)*last/(w-70)),0,last)};
  }
  function draw(){
    $('draftFrame').value=$('draftSeek').value=frame;
    $('curveField').value=axis;
    const p=part();
    for(const input of $('partFields').querySelectorAll('input')){
      const k=input.id.slice(5),v=raw(p,k),value=at(p,k);
      input.value=typeof value==='number'?round(value):value;
      input.disabled=bound(currentKey(v,frame)?.[1])||
        (bound(v)&&Object.hasOwn(sample().params,v.slice(1)));
      input.parentElement.firstChild.setAttribute('aria-pressed',String(k===axis));
    }
    drawStage();drawChart();
  }
  function seek(f){pause();frame=clamp(Math.round(f)||0,0,last);draw();}
  $('draftFrame').onfocus=pause;
  $('draftSeek').oninput=$('draftFrame').onchange=e=>seek(+e.target.value);
  $('draftPlay').onclick=()=>{
    if(anim){seek(frame);return;}
    const start=performance.now(),from=frame;
    $('draftPlay').textContent='Ⅱ';
    function play(){
      const f=(from+Math.floor(.03*(performance.now()-start)))%(last+1);
      if(frame!==f){frame=f;draw();}
      anim=requestAnimationFrame(play);
    }
    anim=requestAnimationFrame(play);
  };
  $('curveField').onchange=e=>{pause();axis=e.target.value;draw();};
  $('togglePartKey').onclick=()=>change(p=>toggleKey(d,p,axis,frame,last));
  $('keyEase').onchange=e=>change(p=>{currentKey(p[axis],frame)[2]=e.target.value;});
  function retime(from,to){
    change(p=>{
      if(to>last)throw new Error('关键帧位置超出预览时长');
      moveKey(p[axis],from,to);frame=to;
    });
  }
  $('keyTime').onchange=e=>retime(frame,e.target.valueAsNumber);
  curve.onpointerdown=e=>{
    const rect=curve.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top;
    const node=chart.nodes.find(a=>Math.hypot(a.x-x,a.y-y)<9);
    drag={time:node?.time};
    curve.setPointerCapture(e.pointerId);
    seek(node?.time??chart.frameAt(x));
  };
  curve.onpointermove=e=>{
    if(!drag||drag.p)return;
    seek(chart.frameAt(e.clientX-curve.getBoundingClientRect().left));
  };
  curve.onpointerup=()=>{
    const time=drag?.time;drag=null;
    if(time!==undefined&&time!==frame){
      const dest=frame;frame=time;retime(time,dest);
    }
  };
  curve.onpointercancel=()=>{const f=drag?.time??frame;drag=null;seek(f);};
  function point(e){
    const rect=stage.getBoundingClientRect();
    return [((e.clientX-rect.left)/rect.width-.5)*d.width,((e.clientY-rect.top)/rect.height-.5)*d.height];
  }
  stage.onpointerdown=e=>{
    pause();
    const [x,y]=point(e);
    const parts=sampleMotion(d,{params:sample().params,span:{at:0}},frame);
    const item=parts.find(v=>v.id===selected&&hit(v,x,y))||parts.findLast(v=>hit(v,x,y));
    if(!item){draw();return;}
    if(item.id!==selected)choose(item.id);
    const p=part();
    draw();
    if(['x','y'].some(k=>bound(p[k])||bound(currentKey(p[k],frame)?.[1]))){
      warn('当前位置使用公开参数，请在属性栏调整');return;
    }
    drag={p,x,y,ox:at(p,'x'),oy:at(p,'y'),prior:d};
    stage.setPointerCapture(e.pointerId);
  };
  stage.onpointermove=e=>{
    if(!drag?.p)return;
    const [x,y]=point(e),{ox,oy,prior}=drag;
    const dx=Math.round(x-drag.x),dy=Math.round(y-drag.y);
    d=structuredClone(prior);
    if(dx)setPartField(part(),'x',frame,clamp(round(ox+dx),-4096,4096));
    if(dy)setPartField(part(),'y',frame,clamp(round(oy+dy),-4096,4096));
    draw();
  };
  stage.onpointerup=()=>{
    if(!drag?.p)return;
    const moved=d;
    d=drag.prior;drag=null;
    change(()=>{d=moved;});
  };
  stage.onpointercancel=()=>{if(drag?.p)d=drag.prior;drag=null;draw();};
  dialog.onkeydown=e=>{
    if(['INPUT','SELECT'].includes(e.target.tagName))return;
    if(e.ctrlKey||e.metaKey){
      const action={z:e.shiftKey?'draftRedo':'draftUndo',y:'draftRedo'}[e.key.toLowerCase()];
      if(action){e.preventDefault();$(action).click();}
    }else if(e.code==='Space'){e.preventDefault();$('draftPlay').click();}
    else if(e.key==='ArrowRight')seek(frame+1);
    else if(e.key==='ArrowLeft')seek(frame-1);
  };
  window.addEventListener('resize',()=>{if(dialog.open)draw();});
}
