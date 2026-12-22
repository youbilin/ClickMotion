import { openProject, layer, at, move, paint, project, frames, fps, width, height } from './scene.js';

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
function picture(){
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
let studio,scene,selected,boxes,frame=0,saved=null,anim,drag;
const objects=()=>scene.shots[0].objects;
const target=()=>objects().find(o=>o.id===selected);
const title=o=>o.label||(o.kind==='text'?o.text||'空文字':'圆形 · '+o.size+' px');
const dirty=() => saved!==scene.revision && (saved!==null||scene.revision>1);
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
  video.pause();
  cancelAnimationFrame(anim);
  anim=null;
  $('play').textContent='▶';
}
function load(data,revision=null){
  if(studio && dirty() && !confirm('放弃未保存的修改？')) return;
  const next=openProject(data);
  stop();
  studio=next;
  saved=revision;
  frame=0;
  selected=null;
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
  boxes=paint(ctx,scene,frame,picture());
  const box=boxes.find(b=>b.id===selected);
  if(box&&!anim){
    ctx.strokeStyle='#c9bcff';
    ctx.lineWidth=2;
    ctx.strokeRect(box.x-6,box.y-6,box.w+12,box.h+12);
    ctx.fillStyle='white';
    for(const x of [box.x-6,box.x+box.w+6]) for(const y of [box.y-6,box.y+box.h+6]) ctx.fillRect(x-4,y-4,8,8);
  }
  $('seek').value=$('frame').value=frame;
  $('clock').textContent=(frame/fps).toFixed(2)+' s';
  $('head').style.setProperty('--pct',frame/(frames-1));
  const o=target();
  if(o){
    const {x,y}=at(o,frame);
    $('x').value=Math.round(x);
    $('y').value=Math.round(y);
    $('key').textContent=o.keys.some(k=>k.frame===frame)?'◆　删除当前关键帧':'◇　添加位置关键帧';
  }
}
function seek(f){
  stop();
  frame=Math.max(0,Math.min(frames-1,Math.round(f)||0));
  draw();
}
function select(id){
  stop();
  selected=id;
  refresh();
}
function refresh(){
  const data=studio.getState(), history=studio.historyStatus();
  if(scene?.revision!==data.revision)$('result').hidden=true;
  scene=data.timeline;
  $('undo').disabled=!history.canUndo;
  $('redo').disabled=!history.canRedo;
  $('state').textContent=dirty()?'未保存':saved?'已保存':'本地工程';
  $('name').value=scene.name;
  $('count').textContent=objects().length+Number(!!scene.clip);
  $('bg').value=scene.background;
  $('layers').replaceChildren();
  $('rows').replaceChildren();
  for(const item of [...objects()].reverse()){
    const pick=()=>select(item.id);
    const b=button(title(item),pick);
    const swatch=document.createElement('i');
    swatch.style.background=item.color;
    b.prepend(swatch);
    $('layers').append(b);
    const row=document.createElement('div');
    const clip=document.createElement('div');
    row.className='track';
    if(item.id===selected){b.className='selected';row.classList.add('active');}
    clip.className='clip';
    clip.onclick=e=>{pick();seek((frames-1)*e.offsetX/clip.clientWidth);};
    for(const k of item.keys){
      const dot=button('',e=>{e.stopPropagation();pick();seek(k.frame);});
      dot.title='第 '+k.frame+' 帧';
      dot.style.left=(100*k.frame/(frames-1))+'%';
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
  $('inspector').hidden=!o;
  $('hint').hidden=!!o;
  $('kind').textContent=o?(o.kind==='text'?'文字':'圆形'):'对象属性';
  if(o){
    $('layerName').value=o.label??'';
    $('layerName').placeholder=title(o)+'（图层名称）';
    $('copy').hidden=o.kind!=='text';
    $('copy').value=o.text??'';
    $('unit').textContent=o.kind==='text'?'字号':'半径';
    for(const field of ['size','color']) $(field).value=o[field];
    $('up').disabled=o===objects().at(-1);
    $('down').disabled=o===objects()[0];
    $('keys').replaceChildren(...o.keys.map(k=>button('◆ '+k.frame,()=>seek(k.frame))));
  }
  draw();
}
for(let i=0;i<=6;i++){
  const tick=document.createElement('span');
  tick.textContent=i+'s';
  $('ticks').append(tick);
}
$('new').onclick=()=>load(project());
$('example').onclick=()=>load(project(true));
$('open').onclick=run(async()=>{
  stop();
  const entries=await api('list');
  $('files').replaceChildren(...entries.map(e=>button(e.name+'　'+new Date(e.modified).toLocaleString(),
    run(async()=>{const doc=await api(e.file);
      if(doc.timeline.clip)await api('verify',{data:doc});
      load(doc,doc.revision);}))));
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
  $('export').disabled=true;
  $('result').hidden=true;
  try{
    await save();
    if(current!==studio || dirty()) throw new Error('作品已变化，请重新导出');
    const revision=scene.revision;
    notice('正在导出 180 帧…');
    const {key}=await api('export',{data:studio.serialize()});
    if(current!==studio)return;
    if(scene.revision!==revision)return notice('旧版本已导出至工程目录，请重新导出当前作品');
    $('result').href=key;
    $('result').download=scene.name+'.mp4';
    $('result').hidden=false;
    notice('已导出至工程目录');
  }finally{$('export').disabled=false;}
});
$('undo').onclick=()=>update(()=>studio.undo());
$('redo').onclick=()=>update(()=>studio.redo());
$('bg').onchange=e=>modify(t=>t.background=e.target.value);
$('name').onchange=e=>modify(t=>t.name=e.target.value.trim());
for(const type of ['text','circle']) $(type).onclick=()=>{
  const o=layer(type);
  selected=o.id;
  modify(t=>t.shots[0].objects.push(o));
};
for(const [id,d] of [['up',1],['down',-1],['delete',0]]){
  $(id).onclick=()=>modify(t=>{
    const arr=t.shots[0].objects,i=arr.findIndex(o=>o.id===selected);
    const [o]=arr.splice(i,1);
    if(d) arr.splice(i+d,0,o);
  });
}
$('layerName').onchange=e=>edit({label:e.target.value.trim()});
$('copy').onchange=e=>edit({text:e.target.value});
$('color').onchange=e=>edit({color:e.target.value});
$('size').onchange=e=>edit({size:+e.target.value});
$('x').onchange=$('y').onchange=()=>edit(move(target(),frame,+$('x').value,+$('y').value));
$('key').onclick=()=>{
  const o=target(),{x,y}=at(o,frame);
  const keys=o.keys.filter(k=>k.frame!==frame);
  edit(keys.length===o.keys.length?move(o,frame,x,y,true):keys.length?{keys}:{x,y,keys});
};
$('seek').oninput=$('frame').onchange=e=>seek(+e.target.value);
$('back').onclick=()=>seek(0);
$('next').onclick=()=>seek(frame+1);
$('play').onclick=()=>{
  if(anim){stop();draw();return;}
  const start=performance.now()-(frame===frames-1?0:frame)*1000/fps;
  $('play').textContent='Ⅱ';
  function tick(now){
    frame=Math.max(0,Math.floor((now-start)*fps/1000));
    if(frame>=frames) return seek(frames-1);
    draw();
    anim=requestAnimationFrame(tick);
  }
  anim=requestAnimationFrame(tick);
};
function point(e){
  const b=canvas.getBoundingClientRect();
  return [(e.clientX-b.left)*width/b.width,(e.clientY-b.top)*height/b.height];
}
canvas.onpointerdown=e=>{
  const [x,y]=point(e);
  const hit=boxes.findLast((b,i)=>objects()[i].kind==='circle'?
    Math.hypot(x-b.x-b.w/2,y-b.y-b.h/2)<=b.w/2:x>=b.x&&y>=b.y&&x<b.x+b.w&&y<b.y+b.h);
  select(hit?.id);
  if(!hit)return;
  canvas.setPointerCapture(e.pointerId);
  const o=target(),p=at(o,frame);
  drag={original:structuredClone(o),dx:p.x-x,dy:p.y-y};
};
canvas.onpointermove=e=>{
  if(!drag)return;
  const [x,y]=point(e);
  drag.patch=move(drag.original,frame,Math.round(x+drag.dx),Math.round(y+drag.dy));
  Object.assign(target(),drag.patch);
  draw();
};
canvas.onpointerup=()=>{const patch=drag?.patch;drag=null;if(patch)edit(patch);};
canvas.onpointercancel=()=>{drag=null;refresh();};
window.onkeydown=e=>{
  if(dialog.open||$('media').open||e.target.tagName==='INPUT')return;
  if(e.ctrlKey||e.metaKey){
    const action={s:'save',z:e.shiftKey?'redo':'undo',y:'redo'}[e.key.toLowerCase()];
    if(action){e.preventDefault();$(action).click();}
  } else if(e.code==='Space'){e.preventDefault();$('play').click();}
  else if(e.key==='ArrowRight') seek(frame+1);
  else if(e.key==='ArrowLeft') seek(frame-1);
  else if(e.key==='Delete'&&target()) $('delete').click();
};
window.onbeforeunload=e=>{if(dirty())e.preventDefault();};
const editClip=setupMedia({api,notice,run,stop,now:()=>frame,hasClip:()=>!!scene.clip,place:clip=>{
  modify(t=>t.clip=clip);
  seek(clip.atFrame);
}});
load(project());
