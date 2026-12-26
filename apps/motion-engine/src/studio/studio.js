import {setupDelivery} from './delivery-ui.js';
import {setupBlocks} from './blocks-ui.js';
import {repositionBlock} from './blocks.js';
import {setupFocus} from './focus-ui.js';
import { openProject, layer, at, move, paint, project, fps } from './scene.js';

import {splitPicture,duration,dimensions,projectPoint,includesFrame,pictures} from './sequence.js';
import {setupLayout,formatMove,positionAt} from './layout-ui.js';
import {asFormat,formats,safeArea,placement,styleOf,arrange,offsetAt} from './layout.js';
import {setupSequence} from './sequence-ui.js';
import {setupCutReview} from './cut-ui.js';
import {setupRough} from './rough-ui.js';
import {setupDialogue} from './dialogue-ui.js';
import {setupCaptions} from './caption-ui.js';
import {invalidateCaptionLayout} from './caption-layout.js';
import {sequencePlayer} from './sequence-player.js';
import {setupSeries} from './series-ui.js';
import {visible,member} from './components.js';
import {setupAuthor} from './author-ui.js';
import {setupMotions} from './motion-ui.js';
import {definition} from './motion.js';
import {setupModels} from './model-ui.js';
import {modelLayers} from './model.js';
import { setupMedia } from './media-ui.js';

const $=id=>document.getElementById(id);
const canvas=document.querySelector('canvas'), ctx=canvas.getContext('2d');
const dialog=document.querySelector('dialog');
const video=document.createElement('video');
let videoKey;
video.preload='auto';
video.onseeked=()=>{if(!anim)draw();};
video.onloadeddata=()=>draw();
video.onerror=()=>notice('片段读取失败，请重新导入');
let frames=180,playToken=0;
function picture(){
  if(scene.sequence)return player.picture(scene.sequence,frame);
  const c=scene.clip;
  if(c?.media!==videoKey){
    video.pause();
    videoKey=c?.media;
    if(videoKey)video.src=videoKey;
  }
  if(!c||frame<c.atFrame||frame>=c.atFrame+c.nbFrames){video.pause();return;}
  const seconds=(frame-c.atFrame+.25)/fps;
  if(!anim){
    video.pause();
    if(Math.abs(video.currentTime-seconds)>.001)video.currentTime=seconds;
  }else if(video.paused && (!video.ended || seconds<video.duration-.08)){
    video.currentTime=seconds;
    video.play().catch(e=>{if(e.name!=='AbortError')notice('请点击播放以允许声音');});
  }else if(Math.abs(video.currentTime-seconds)>.12){
    video.currentTime=seconds;
  }
  if(video.readyState>=2 && video.videoWidth)return video;
}
let studio,scene,instanceId,selected,boxes,frame=0,saved=null,anim,drag;
const marked=new Set();
const canGroup=o=>!scene.series&&!!o&&!o.locked&&!o.instance;
const selection=()=>{
  if(!canGroup(target()))return [];
  const group=!marked.size&&target().block?.id;
  return objects().filter(o=>o.id===selected||marked.has(o.id)||(group&&o.block?.id===group));
};
const groupIds=()=>canGroup(target())?objects().filter(o=>canGroup(o)&&(o.id===selected||marked.has(o.id))).map(o=>o.id):[];
const objects=()=>visible(scene,instanceId);
const preferred=()=>objects().find(o=>o.slot==='title'||o.kind==='model'||o.kind==='component')?.id;
const allowed=(o,k)=>!o.locked&&(!o.instance||o.editable.includes(k));
const target=()=>objects().find(o=>o.id===selected);
const title=o=>o.label||(o.kind==='component'&&definition(scene,o).name)||(o.kind==='model'?'3D 模型':o.kind==='text'?o.text||'空文字':'圆形 · '+o.size+' px');
const dirty=() => saved!==scene.revision && (saved!==null||scene.revision>1||!!scene.sequence);
const notice=m=>$('notice').textContent=m;
const button=(text,fn)=>{
  const b=document.createElement('button');
  b.textContent=text;
  b.onclick=fn;
  return b;
};
async function api(name,body) {
  const response=await fetch(name,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const result=await response.json();
  if(!response.ok) throw new Error(result.error||'请求失败');
  return result;
}
const run=fn=>async()=>{try{await fn();}catch(e){notice(e.message);refresh();}};
function stop(){
  playToken++;
  player.pause();
  video.pause();
  cancelAnimationFrame(anim);
  anim=null;
  $('play').textContent='▶';
}
function load(data,revision=null){
  if(studio && dirty() && !confirm('放弃未保存的修改？')) return;
  const next=openProject(data);
  stop();
  marked.clear();
  studio=next;
  saved=revision;
  scene=next.getState().timeline;
  instanceId=scene.series?.instances[0].id;
  frame=instanceId?60:0;
  if(!scene.sequence)frame=objects().find(o=>o.id===preferred())?.span?.at??frame;
  if(scene.sequence){
    const s=scene.sequence;
    frame=[...pictures(s),...s.sounds].find(v=>v.id===s.focus)?.at??
      scene.shots[0].objects.find(o=>o.id===s.focus)?.span?.at??0;
  }
  $('tracks').parentElement.scrollTop=0;
  zoom=1;$('timelineScroll').scrollLeft=0;
  selected=preferred();
  $('result').hidden=true;
  dialog.close();
  notice('');
  refresh();
}
function update(fn){
  stop();
  try{fn();notice('');}catch(e){notice(e.message);}
  refresh();
}
const edit=patch=>update(()=>studio.editObject('main',selected,patch));
const modify=fn=>update(()=>studio.change(fn));
function draw(){
  sequenceUI.clock(scene,frame);
  models.clock(target(),frame);
  // While playing, resolve only the model pass at the displayed size.
  // Paused inspection, comparisons and exports always use the full canvas.
  const scale=anim&&models.hasModels()?Math.min(1,Math.max(.5,canvas.clientWidth/canvas.width)):1;
  const image=models.ready()?picture():undefined;
  if(models.ready())boxes=paint(ctx,scene,frame,image,instanceId,false,scale);
  else{ctx.clearRect(0,0,canvas.width,canvas.height);boxes=[];}
  if(!anim&&canGroup(target()))for(const b of boxes){
    if(marked.has(b.id)||target()?.block&&objects().find(o=>o.id===b.id)?.block?.id===target().block.id){
      ctx.lineWidth=2;ctx.strokeStyle='#83dfd5';
      ctx.strokeRect(b.x-5,b.y-5,b.w+10,b.h+10);
    }
  }
  const box=boxes.find(b=>b.id===selected);
  if(box&&!anim&&target()?.kind!=='vector'){
    ctx.strokeStyle='#c9bcff';
    ctx.lineWidth=2;
    if(['model','component'].includes(target().kind)){
      ctx.beginPath();
      for(const sx of [-1,1])for(const sy of [-1,1]){
        const x=box.x+(sx>0?box.w:0),y=box.y+(sy>0?box.h:0);
        ctx.moveTo(x-sx*16,y);ctx.lineTo(x,y);ctx.lineTo(x,y-sy*16);
      }
      ctx.stroke();
    }else ctx.strokeRect(box.x-6,box.y-6,box.w+12,box.h+12);
    ctx.fillStyle='white';
    if(!['model','component'].includes(target().kind))for(const x of [box.x-6,box.x+box.w+6]) for(const y of [box.y-6,box.y+box.h+6]) ctx.fillRect(x-4,y-4,8,8);
  }
  $('seek').value=$('frame').value=frame;
  $('clock').textContent=(frame/fps).toFixed(2)+' s';
  $('head').style.setProperty('--pct',frame/Math.max(1,frames-1));
  if(anim&&zoom>1)followPointer();
  const o=target();
  layout.clock(scene,o,frame,image,!!anim);
  if(o){
    const {x,y}=positionAt(scene,o,frame);
    $('x').value=Math.round(x);
    $('y').value=Math.round(y);
    $('key').textContent=o.keys.some(k=>k.frame===frame)?'◆　删除当前关键帧':'◇　添加位置关键帧';
  }
}
let zoom=1;
function followPointer(center=false){
  const box=$('timelineScroll'),x=$('head').offsetLeft,l=$('seek').offsetLeft;
  if(center||x<box.scrollLeft+l||x>box.scrollLeft+box.clientWidth-14)
    box.scrollLeft=Math.max(0,x-(box.clientWidth+l)/2);
}
function zoomTo(value,center=true){
  zoom=Math.max(1,Math.min(16,value));
  $('zoomFit').textContent=zoom+'×';
  $('zoomIn').disabled=zoom===16;$('zoomOut').disabled=zoom===1;
  $('tracks').style.width=zoom*100+'%';
  const n=6*zoom;
  $('ticks').replaceChildren(...Array.from({length:n+1},(_,i)=>{
    const label=document.createElement('span');label.textContent=+(i*frames/30/n).toFixed(2)+'s';return label;
  }));
  if(center)followPointer(true);
}
function boundary(dir){
  const spans=[...(scene.sequence?pictures(scene.sequence):[]),...objects().map(o=>o.span).filter(Boolean)];
  const framesList=[0,frames-1,...spans.flatMap(c=>[c.at,c.at+c.count])].filter(n=>n>=0&&n<frames);
  const next=framesList.filter(n=>(n-frame)*dir>0);
  if(next.length)seek(dir===1?Math.min(...next):Math.max(...next));
}
$('zoomFit').onclick=()=>zoomTo(1);
$('zoomIn').onclick=()=>zoomTo(zoom*2);
$('zoomOut').onclick=()=>zoomTo(zoom/2);
$('prevBoundary').onclick=()=>boundary(-1);
$('nextBoundary').onclick=()=>boundary(1);
$('splitPicture').onclick=()=>modify(t=>splitPicture(t,frame));
$('canvasLength').onchange=()=>modify(t=>{
  const next=Math.round($('canvasLength').valueAsNumber*30);
  if(!Number.isInteger(next)||next<1||next>5400)throw new Error('画布最长 180 秒');
  if(t.clip&&t.clip.atFrame+t.clip.nbFrames>next)throw new Error('请先缩短视频片段');
  const old=duration(t);
  for(const o of t.shots[0].objects){
    if(!o.locked&&o.span?.at===0&&o.span.count===old)o.span.count=next;
    if(o.span&&o.span.at+o.span.count>next||[...o.keys,...(o.orbit??[])].some(k=>k.frame>=next))
      throw new Error('请先调整超出新时长的图层或关键帧');
  }
  t.canvasFrames=next;
});
function seek(f){
  stop();
  frame=Math.max(0,Math.min(frames-1,Math.round(f)||0));
  draw();if(zoom>1)followPointer();
}
function select(id,extend=false){
  stop();
  if(extend&&canGroup(target())&&canGroup(objects().find(o=>o.id===id))){
    if(marked.has(id)){marked.delete(id);refresh();return;}
    if(selected===id&&marked.size){
      id=[...marked].at(-1);
      marked.delete(id);
    }else if(id!==selected)marked.add(selected);
  }else marked.clear();
  selected=id;
  studio.focus(id);
  refresh();
}
function refresh(){
  const data=studio.getState(), history=studio.historyStatus();
  if(scene?.revision!==data.revision){
    $('result').hidden=true;
    if(!data.timeline.sequence||data.timeline.sequence.focus!==selected)marked.clear();
  }
  scene=data.timeline;
  frames=duration(scene);
  models.sync(scene);
  frame=Math.min(frames-1,frame);
  if(scene.sequence)selected=scene.sequence.focus;
  const [w,h]=dimensions(scene);
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  $('example').hidden=$('kind').hidden=false;
  if(!member(scene,instanceId))instanceId=scene.series?.instances[0].id;
  refreshSeries(scene,instanceId);
  $('import').hidden=scene.series?.type==='city';
  $('undo').disabled=!history.canUndo;
  $('redo').disabled=!history.canRedo;
  $('state').textContent=dirty()?'未保存':saved?'已保存':'本地工程';
  $('name').value=scene.name;
  $('count').textContent=objects().length+Number(!!scene.clip);
  $('bg').value=scene.background;
  for(const id of marked)if(!canGroup(objects().find(o=>o.id===id)))marked.delete(id);
  const ids=groupIds();
  if(!ids.length)marked.clear();
  $('blocksOpen').hidden=!!scene.series;
  $('groupTools').hidden=!ids.length||objects().some(o=>ids.includes(o.id)&&!['circle','text'].includes(o.kind));
  $('groupMotion').textContent='创建组件 · '+ids.length+' 层';
  $('layers').replaceChildren();
  $('rows').replaceChildren();
  for(const item of [...objects()].reverse()){
    const pick=e=>{
      select(item.id,e?.shiftKey);
      if(item.span&&!includesFrame(item.span,frame))seek(item.span.at);
    };
    const b=button((item.block?'◇ ':'')+(item.locked?'▣ ':'')+title(item),pick);
    if(item.block)b.title=item.block.name+" · 拖动整体，按住 Alt 可单独移动";
    const swatch=document.createElement('i');
    if(item.kind==='component')swatch.className='motionSymbol';
    else swatch.style.background=item.color;
    b.prepend(swatch);
    $('layers').append(b);
    const row=document.createElement('div');
    const clip=document.createElement('div');
    row.className='track';
    if(marked.has(item.id)||item.block&&item.block.id===target()?.block?.id)b.className='marked';
    if(item.id===selected){b.className='selected';row.classList.add('active');}
    clip.className=item.kind==='model'?'clip modelTrack':item.kind==='component'?'clip motionTrack':'clip';
    const span=item.span||{at:0,count:frames};
    clip.style.marginLeft=100*span.at/frames+'%';
    clip.style.width=100*span.count/frames+'%';
    clip.onclick=e=>{
      const f=span.at+Math.min(span.count-1,Math.floor(span.count*e.offsetX/clip.clientWidth));
      pick();seek(f);
    };
    const orbit=item.kind==='model'?item.orbit:[];
    for(const k of [...item.keys,...orbit].filter(k=>includesFrame(span,k.frame))){
      const dot=button('',e=>{e.stopPropagation();pick();seek(k.frame);});
      dot.title=(orbit.includes(k)?'镜头 · ':'')+'第 '+k.frame+' 帧';
      if(orbit.includes(k))dot.className='orbitKey';
      dot.style.left=(100*(k.frame-span.at)/Math.max(1,span.count-1))+'%';
      clip.append(dot);
    }
    row.append(button(title(item),pick),clip);
    $('rows').append(row);
  }
  if(scene.clip){
    const c=scene.clip;
    const label='视频 · '+(c.hasAudio?'声轨 '+c.audioStream:'静音');
    const show=()=>{select(null);seek(c.atFrame);};
    const b=button(label,show);
    b.className='video';
    const remove=button('移除片段',()=>modify(t=>delete t.clip));
    remove.className='remove';
    $('layers').append(b,button('调整剪口与声音',run(()=>editClip(c))),remove);
    const row=document.createElement('div'),track=document.createElement('div');
    row.className='track';
    track.className='mediaClip';
    track.style.left=100*c.atFrame/frames+'%';
    track.style.width=100*c.nbFrames/frames+'%';
    track.onclick=run(()=>editClip(c));
    row.append(button(label,show),track);
    $('rows').append(row);
  }
  const o=target();
  models.inspect(o);
  motions.inspect(scene,o);
  inspectFocus(scene,o);
  $('editMotion').disabled=!!o?.locked;
  $('inspector').hidden=!o;
  $('hint').hidden=!!o;
  $('kind').textContent=o?(o.instance?title(o):o.kind==='component'?'动效组件':o.kind==='model'?'3D 模型':o.kind==='text'?'文字':'圆形'):'对象属性';
  $('lock').hidden=!o;
  $('hint').textContent=scene.series?'选择当前版本的标题或路线，拖动调整位置。':'添加文字或圆形，拖动画布上的对象来定位。';
  if(o){
    $('lock').textContent=o.locked?'解锁图层':'锁定图层';
    $('animation').hidden=!!o.instance;
    $('layerName').hidden=!!o.instance;
    $('layerName').value=o.label??'';
    for(const [id,k] of [['copy','text'],['size','size'],['color','color'],['x','x'],['y','y'],['key','keys'],['layerName','label'],['delete','id']])
      $(id).disabled=!allowed(o,k);
    $('inspector').hidden=!!o.instance&&!o.editable.length;
    $('hint').hidden=!$('inspector').hidden;
    if($('inspector').hidden)$('hint').textContent='图形由组件生成，可通过上方参数调整。';
    $('layerName').placeholder=title(o)+'（图层名称）';
    $('copy').hidden=o.kind!=='text'||!!o.bind?.text;
    $('copy').value=o.text??'';
    $('unit').textContent=o.kind==='component'?'缩放 %':o.kind==='model'?'模型尺寸':o.kind==='text'?'字号':'半径';
    for(const field of ['size','color']) $(field).value=o[field];
    $('up').disabled=o.locked||o===objects().at(-1);
    $('down').disabled=o.locked||o===objects()[0]||!!objects()[objects().indexOf(o)-1]?.instance;
    $('keys').replaceChildren(...o.keys.map(k=>button('◆ '+k.frame,()=>seek(k.frame))));
  }
  layout.inspect(scene,o);
  sequenceUI.refresh(scene,selected,o);
  captions.timeline(scene);
  $('lengthLabel').hidden=!!scene.series||!!scene.sequence;
  $('canvasLength').value=+(frames/30).toFixed(3);
  $('splitPicture').hidden=!scene.sequence;
  zoomTo(zoom,false);
  draw();
}
$('new').onclick=()=>load(project());
// Example projects are independent documents.
$('example').onclick=()=>load(project(true));
async function openSaved(file){
  const doc=await api(file);
  if(doc.timeline.clip||doc.timeline.sequence||modelLayers(doc.timeline).length){
    try{await api('verify',{data:doc});}
    catch(e){
      if(!doc.timeline.sequence||!/(原片缺失|预览副本缺失)/.test(e.message)){dialog.close();throw e;}
      const list=$('files'),msg=document.createElement('p'),input=document.createElement('input');
      input.type='file';input.accept='.mp4,video/mp4';input.hidden=true;
      const retry=button('重建缺失的预览并重连素材',()=>recover());
      if(!dialog.open)dialog.showModal();
      msg.textContent=e.message+'。只恢复摘要相同的文件，保留现有工程和历史。';
      list.replaceChildren(msg,retry,input);
      const recover=async()=>{
        retry.disabled=input.disabled=true;
        try{
          let source;
          const picked=input.files[0];
          if(picked){
            msg.textContent='正在比对原始文件…';
            const res=await fetch('import',{method:'POST',headers:{'Content-Type':'video/mp4'},body:picked});
            const data=await res.json();
            if(!res.ok)throw new Error(data.error);
            source=data.source;
          }
          const r=await api('recover',{data:{file,source}});
          if(!dialog.open||!msg.isConnected)return;
          if(!r.missing.length)return await openSaved(file);
          msg.textContent=(picked&&!r.repaired.length?'文件不匹配。':'')+'请逐个选择 '+r.missing.map(m=>m.name+' · '+m.digest.slice(0,12)).join('，');
          input.hidden=false;
          retry.hidden=true;
        }catch(err){msg.textContent=err.message;}
        finally{retry.disabled=input.disabled=false;input.value='';}
      };
      input.onchange=()=>{if(input.files.length)recover();};
      return;
    }
  }
  load(doc,doc.revision);
}
$('open').onclick=run(async()=>{
  stop();
  const entries=await api('list');
  $('files').replaceChildren(...entries.map(e=>button(e.name+'　'+new Date(e.modified).toLocaleString(),
    run(()=>openSaved(e.file)))));
  if(!entries.length) $('files').textContent='保存作品后可以在这里重新打开。';
  dialog.showModal();
});
$('close').onclick=()=>dialog.close();
async function save(){
  if(!dirty() && saved) return;
  const current=studio;
  const {revision}=await api('save',{data:studio.serialize(),expected:saved});
  if(studio===current){saved=revision;refresh();notice('已保存到本地');}
}
$('save').onclick=run(save);
$('export').onclick=run(async()=>{
  stop();
  const current=studio;
  $('deliver').disabled=$('export').disabled=true;
  $('result').hidden=true;
  try{
    await save();
    if(current!==studio || dirty()) throw new Error('作品已变化，请重新导出');
    const revision=scene.revision, version=instanceId;
    notice('正在导出 '+frames+' 帧…');
    const {key,stats}=await api('export',{data:studio.serialize(),instanceId:version});
    if(current!==studio)return;
    if(instanceId!==version||scene.revision!==revision)return notice('旧版本已导出至工程目录，请重新导出当前作品');
    $('result').href=key;
    $('result').download=scene.name+(version?'-'+version:scene.sequence||scene.aspect?'-'+(scene.sequence?.aspect??scene.aspect):'')+'.mp4';
    $('result').hidden=false;
    notice('已导出至工程目录'+(stats?.reused?' · 复用 '+stats.reused+' 张图层画面':''));
  }finally{$('deliver').disabled=$('export').disabled=false;}
});
// Serialize repeated history clicks while the next snapshot's media is
// checked. A new edit or a different project invalidates the entire batch.
let pendingHistory;
for(const action of ['undo','redo'])$(action).onclick=run(async()=>{
  if(pendingHistory?.studio===studio&&pendingHistory.revision===scene.revision){
    pendingHistory.actions.push(action);return;
  }
  const batch=pendingHistory={studio,revision:scene.revision,actions:[action]};
  $('save').disabled=true;
  try{
    while(batch.actions.length){
      const op=batch.actions.shift(),next=studio.serialize()[op].at(-1);
      if(!next)continue;
      if(scene.sequence||modelLayers(next.timeline).length){
        stop();
        await api('verify',{data:next.timeline});
        if(batch!==pendingHistory||batch.studio!==studio||batch.revision!==scene.revision)return;
      }
      update(()=>studio[op]());
      batch.revision=scene.revision;
    }
  }finally{
    if(batch===pendingHistory){pendingHistory=null;$('save').disabled=false;}
  }
});
$('lock').onclick=()=>edit({locked:!target().locked});
$('bg').onchange=e=>modify(t=>t.background=e.target.value);
$('name').onchange=e=>modify(t=>t.name=e.target.value.trim());
function addLayer(o,prepare){
  update(()=>{
    studio.change(t=>{
      prepare?.(t);
      t.shots[0].objects.push(o);
      if(t.sequence)t.sequence.focus=o.id;
    });
    marked.clear();
    selected=o.id;
  });
}
for(const type of ['text','circle']) $(type).onclick=()=>addLayer(layer(type));
for(const [id,d] of [['up',1],['down',-1],['delete',0]]){
  $(id).onclick=()=>modify(t=>{
    const arr=t.shots[0].objects,i=arr.findIndex(o=>o.id===selected);
    if(i<0 || arr[i].instance || arr[i].locked)return;
    const [o]=arr.splice(i,1);
    if(d) arr.splice(i+d,0,o);
    else if(t.sequence)t.sequence.focus=t.sequence.clips[0].id;
  });
}
$('layerName').onchange=e=>edit({label:e.target.value.trim()});
function editType(patch){
  const o=target();
  if(scene.series||o.locked||!['text','component'].includes(o.kind))return edit(patch);
  const changed={...o,...patch};
  // A newly typed long title starts with a fitted layout in both formats.
  // Existing untouched projects retain their original single-line rendering.
  const needsFit=o.kind==='text'&&patch.text!==undefined&&!o.layout&&(
    /[\r\n]/.test(changed.text)||formats.some(mode=>{
      const view=asFormat(scene,mode),area=safeArea(view);
      return placement(ctx,view,changed,frame).type.w>area.right-area.left;
    }));
  const active=formats.filter(k=>needsFit||o.layout?.[k]&&!o.layout[k].manual);
  if(!active.length||patch.size!==undefined&&!(patch.size>=4&&patch.size<=720))return edit(patch);
  modify(t=>{
    Object.assign(t.shots[0].objects.find(l=>l.id===selected),patch);
    for(const mode of active)arrange(ctx,t,mode,selected);
  });
}
$('copy').onchange=e=>editType({text:e.target.value});
$('color').onchange=e=>edit({color:e.target.value});
$('size').onchange=e=>editType({size:+e.target.value});
function reposition(o,x,y){
  const s=styleOf(scene,o);
  if(!s)return move(o,frame,x,y);
  if(!$('editPath').checked)return formatMove(scene,o,frame,x,y);
  const shift=offsetAt(scene,s,frame);
  const [dx,dy]=projectPoint(scene,shift.dx,shift.dy,true);
  return move(o,frame,x-dx,y-dy);
}
$('x').onchange=$('y').onchange=()=>edit(reposition(target(),+$('x').value,+$('y').value));
$('key').onclick=()=>{
  const o=target(),{x,y}=at(o,frame);
  const keys=o.keys.filter(k=>k.frame!==frame);
  edit(keys.length===o.keys.length?move(o,frame,x,y,true):keys.length?{keys}:{x,y,keys});
};
$('seek').oninput=$('frame').onchange=e=>seek(+e.target.value);
$('back').onclick=()=>seek(0);
$('next').onclick=()=>seek(frame+1);
$('play').onclick=run(async()=>{
  if(anim){stop();draw();return;}
  if(!models.ready())return notice('请等待模型载入');
  const first=frame===frames-1?0:frame;
  const token=++playToken;
  const start=performance.now();
  const clock=scene.sequence?await player.play(scene.sequence,first):()=>first+(performance.now()-start)*fps/1000;
  if(token!==playToken||!clock)return;
  $('play').textContent='Ⅱ';
  let last=-1;
  function tick(){
    frame=Math.max(0,Math.floor(clock()));
    if(frame>=frames) return seek(frames-1);
    if(frame!==last||!models.hasModels())draw();
    last=frame;
    anim=requestAnimationFrame(tick);
  }
  anim=requestAnimationFrame(tick);
});
function point(e){
  const b=canvas.getBoundingClientRect();
  return [(e.clientX-b.left)*canvas.width/b.width,(e.clientY-b.top)*canvas.height/b.height];
}
canvas.onpointerdown=e=>{
  const [x,y]=point(e);
  const layers=objects().filter(o=>!o.span||includesFrame(o.span,frame));
  const hit=boxes.findLast((b,i)=>layers[i].kind!=='vector' && (layers[i].kind==='circle'?
    Math.hypot(x-b.x-b.w/2,y-b.y-b.h/2)<=b.w/2:x>=b.x&&y>=b.y&&x<b.x+b.w&&y<b.y+b.h));
  select(hit?.id,e.shiftKey);
  if(e.shiftKey)return;
  if(!hit||!allowed(target(),'x')||!allowed(target(),'y'))return;
  const o=target(),p=positionAt(scene,o,frame);
  const [px,py]=projectPoint(scene,x,y,true);
  const members=o.block&&!e.altKey?selection():[];
  if(members.some(v=>v.locked))return notice('请先解锁组合中的图层，或按 Alt 单独移动');
  canvas.setPointerCapture(e.pointerId);
  drag={original:structuredClone(o),dx:p.x-px,dy:p.y-py,px,py,
    members:members.length>1?structuredClone(members):null};
};
canvas.onpointermove=e=>{
  if(!drag)return;
  const [x,y]=projectPoint(scene,...point(e),true);
  if(drag.members){
    drag.offset={x:Math.round(x-drag.px),y:Math.round(y-drag.py)};
    const layers=structuredClone(drag.members);
    repositionBlock({...scene,shots:[{objects:layers}]},layers.map(o=>o.id),drag.offset);
    for(const v of layers)Object.assign(scene.shots[0].objects.find(o=>o.id===v.id),v);
    invalidateCaptionLayout(scene);draw();return;
  }
  drag.patch=reposition(drag.original,Math.round(x+drag.dx),Math.round(y+drag.dy));
  Object.assign(target(),drag.patch);
  invalidateCaptionLayout(scene);
  draw();
};
canvas.onpointerup=()=>{
  const d=drag;drag=null;
  if(d?.offset)return modify(t=>repositionBlock(t,d.members.map(o=>o.id),d.offset));
  if(d?.patch)edit(d.patch);
};
canvas.onpointercancel=()=>{drag=null;refresh();};
window.onkeydown=e=>{
  if(document.querySelector('dialog[open]')||['INPUT','SELECT','TEXTAREA'].includes(e.target.tagName))return;
  if(e.ctrlKey||e.metaKey){
    const action={s:'save',g:$('groupTools').hidden?'blocksOpen':'groupMotion',z:e.shiftKey?'redo':'undo',y:'redo'}[e.key.toLowerCase()];
    if(action){e.preventDefault();$(action).click();}
  } else if(e.code==='Space'){e.preventDefault();$('play').click();}
  else if(e.key==='['||e.key===']')boundary(e.key===']'?1:-1);
  else if(e.key.toLowerCase()==='s'&&scene.sequence)$('splitPicture').click();
  else if(e.key==='ArrowRight') seek(frame+1);
  else if(e.key==='ArrowLeft') seek(frame-1);
  else if(e.key==='Delete'&&target()) $('delete').click();
};
window.onbeforeunload=e=>{if(dirty())e.preventDefault();};
setupDelivery({get:()=>({scene,studio,instanceId}),api,save,stop});
setupBlocks({get:()=>({scene,frame,items:selection()}),api,stop,button,commit:fn=>{
  let created;
  studio.change(t=>{created=fn(t);});
  if(Array.isArray(created))selected=created[0];
  marked.clear();
  refresh();
  if(Array.isArray(created)&&target()?.span)seek(target().span.at);
}});
setupAuthor({get:()=>({scene,frame,o:target(),ids:groupIds()}),stop,button,notice,
  commit:(revision,id,transform)=>{
    if(scene.revision!==revision)throw new Error('作品已变化，请重新打开编辑器');
    studio.change(transform);
    selected=id;
    marked.clear();
    refresh();
    if(target()?.span&&!includesFrame(target().span,frame))seek(target().span.at);
  }
});
const inspectFocus=setupFocus({get:()=>({scene,frame,o:target(),items:selection()}),stop,save,notice,commit:fn=>{
  studio.change(fn);refresh();
}});
const motions=setupMotions({get:()=>({scene,frame,o:target()}),add:addLayer,draw,stop,modify,button,seek});
const models=setupModels({get:()=>({scene,frame,o:target()}),run,stop,edit,add:addLayer,draw,seek,notice,button});
const layout=setupLayout({get:()=>({scene,frame,o:target()}),modify,stop,seek,select,notice,ready:models.ready});
const player=sequencePlayer({draw,notice,playing:()=>!!anim});
const reviewCut=setupCutReview({api,stop,get:()=>({studio,scene,frame,saved}),accept:(doc,f)=>{
  studio=openProject(doc);
  saved=doc.revision;
  frame=f;
  refresh();
  notice('已保存，可撤销本次镜头修改');
}});
const sequenceUI=setupSequence({button,reselect:a=>run(()=>editClip(a,true))(),get:()=>({scene,frame}),modify,edit,select,seek,load,player,api,run,stop,reviewCut});
const editClip=setupMedia({getScene:()=>scene,append:sequenceUI.append,api,notice,run,stop,now:()=>frame,hasClip:()=>!!scene.clip,place:clip=>{
  modify(t=>t.clip=clip);
  seek(clip.atFrame);
}});
const reviewAssembly=setupRough({api,button,player,stop,get:()=>scene,commit:(transform,apply)=>{
  studio.change(transform);
  if(apply)frame=0;
  refresh();
  notice((apply?'已采用粗剪，可撤销':'草稿已保留，时间线没变')+'。请保存作品。');
}});
setupDialogue({api,button,stop,get:()=>scene,commit:(transform,apply)=>{
  studio.change(transform);
  if(apply)frame=0;
  refresh();
  notice((apply?'已采用对白剪辑，可撤销':'已保留两版草稿')+'。请保存作品。');
}});
const captions=setupCaptions({player,get:()=>({scene,frame}),ready:models.ready,stop,notice,commit:(transform,f)=>{
  studio.change(transform);
  frame=f;
  refresh();
  notice('已采用成片字幕，可撤销。请保存作品。');
}});
const refreshSeries=setupSeries({api,load,modify,button,refresh,stop,notice,reviewCut,reviewAssembly,reviewCaptions:captions.review,
  get:()=>({studio,scene,id:instanceId,frame,image:picture()}),
  pick:id=>{
    instanceId=id;
    $('result').hidden=true;
    select(preferred());
  }
});
load(project());
const demo=location.hash.match(/^#(dialogue|creator)\/([a-f0-9-]{36})$/);
if(demo)run(async()=>{
  await openSaved(demo[2]+'.motion.json');
  if(scene.id!==demo[2])return;
  if(demo[1]==='dialogue'&&scene.sequence?.dialogue?.lines.length)$('captionOpen').click();
  if(demo[1]==='creator'){
    const span=target()?.span;
    if(span)seek(span.at+Math.min(45,span.count-1));
    notice('可直接改题签，或选中相机修改材质与镜头。');
  }
})();
