import {assetFor,includesFrame} from './sequence.js';
import {grid,kinds,regionAt} from './regions.js';
import {trackBounds,runTracking} from './tracking.js';
import {automatic,causes,gapAt,markRange,syncMarks,visibleGaps} from './track-marks.js';
import {cameraEditor} from './camera-ui.js';

const $=id=>document.getElementById(id);
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
const fields=['x','y','w','h'];
const input=k=>$('region'+k.toUpperCase());
const rounded=({x,y,w,h})=>{
  x=clamp(Math.round(x),0,grid-1);y=clamp(Math.round(y),0,grid-1);
  return {x,y,w:clamp(Math.round(w),1,grid-x),h:clamp(Math.round(h),1,grid-y)};
};

// A private, muted decoder keeps draft scrubbing off the timeline. All
// coordinates are on the complete upright frame, including cropped pixels.
export function setupRegions({get,modify,seek,stop,button}){
  const lab=$('regionLab'),canvas=$('regionCanvas'),ctx=canvas.getContext('2d');
  const time=$('regionTime'),kind=$('regionKind'),help=$('regionHelp');
  let job,revert,playing;
  const camera=cameraEditor(draw,()=>{editable();show();}),play=$('cameraPlay');
  let scene,clip,video,size,regions,index,drag,mode;
  const cursor=()=>clip.from+Number(time.value);
  const current=()=>regions[index];
  const track=()=>current()&&regionAt(current(),cursor());
  const ready=()=>video?.readyState>=2&&!video.seeking&&video.videoWidth>0;
  const protect=()=>regions.length?{size:size??clip.protect?.size,regions}:undefined;
  function draw(){
    if(!lab.open||!size)return;
    const w=canvas.width,h=canvas.height;
    if(!ready()){ctx.clearRect(0,0,w,h);return;}
    ctx.drawImage(video,0,0,w,h);
    const scale=w/(canvas.clientWidth||w);
    if(mode!=='full'){
      camera.preview(ctx,video,+time.value,size,scale);
    }else $('regionCrop').textContent='显示完整原片 · 切换画幅设置运镜';
    function mark(rect,i){
      const {x,y,w:bw,h:bh}=rect;
      const l=x*w/grid,t=y*h/grid,r=l+bw*w/grid,b=t+bh*h/grid;
      ctx.save();
      const active=i===index,uncertain=regions[i]&&gapAt(regions[i],cursor())&&!(active&&drag?.box);
      const color=uncertain?'#ffbe81':active?'#66e4ff':'#fcfaff';
      ctx.fillStyle=active?'#53dcff1f':'#ffffff08';
      ctx.fillRect(l,t,r-l,b-t);
      ctx.strokeStyle=color;ctx.lineWidth=scale;
      ctx.strokeRect(l,t,r-l,b-t);
      if(active){
        const reach=Math.min(14*scale,(r-l)/3,(b-t)/3);
        ctx.lineWidth=3*scale;ctx.beginPath();
        for(const px of [l,r])for(const py of [t,b]){
          ctx.moveTo(px+(px===l?reach:-reach),py);
          ctx.lineTo(px,py);ctx.lineTo(px,py+(py===t?reach:-reach));
        }
        ctx.stroke();
      }
      const tag=kinds[regions[i]?.kind??kind.value]+' '+(i+1)+(uncertain?' · 待核对':'');
      ctx.font='600 '+(12*scale)+'px "Microsoft YaHei UI",sans-serif';
      const tw=ctx.measureText(tag).width+12*scale;
      const tx=Math.max(0,Math.min(l,w-tw)),ty=t>23*scale?t-22*scale:t;
      ctx.fillStyle=color;ctx.fillRect(tx,ty,tw,21*scale);
      ctx.fillStyle='#10222e';ctx.fillText(tag,tx+6*scale,ty+15*scale);
      ctx.restore();
    }
    regions.forEach((r,i)=>{
      const box=regionAt(r,cursor());
      if(box&&i!==index)mark(box,i);
    });
    const box=drag?.box??track();
    if(box)mark(box,index);
  }
  const editable=()=>{revert=null;$('regionRevert').hidden=true;};
  function review(r,frame){
    $('trackInfo').hidden=!r;
    $('regionGaps').replaceChildren();
    if(!r)return;
    const gaps=visibleGaps(r,clip);
    const count=r.auto?.length??0;
    $('trackManual').textContent='手动 '+(r.keys.length-count);
    $('trackAuto').textContent='跟踪 '+count;
    const place=f=>clip.at+f-clip.from;
    const here=g=>frame>=g.from&&frame<g.from+g.count;
    const active=gaps.find(here);
    for(const g of gaps){
      const b=button('',()=>scrub(g.from-clip.from));
      b.title=causes[g.reason]+' · 第 '+place(g.from)+'–'+place(g.from+g.count-1)+' 帧';
      b.setAttribute('aria-label',b.title);
      b.setAttribute('aria-pressed',here(g));
      b.dataset.reason=g.reason;
      b.style.left=(100*(g.from-clip.from)/clip.count)+'%';
      b.style.width=(100*g.count/clip.count)+'%';
      $('regionGaps').append(b);
    }
    const locate=$('regionIssue'),accept=$('regionAccept');
    locate.hidden=!gaps.length;
    locate.textContent=active?causes[active.reason]+' · '+place(active.from)+'–'+place(active.from+active.count-1)+' 帧':
      gaps.length+' 段待核对　›';
    locate.onclick=()=>scrub((gaps.find(g=>g.from>frame)??gaps[0]).from-clip.from);
    accept.hidden=!active;
    accept.onclick=()=>{
      try{markRange(r,active.from,active.from+active.count);}
      catch(e){help.textContent=e.message;return;}
      editable();show();
    };
  }
  function show(){
    if(!lab.open||job||playing)return;
    camera.sync({...clip,protect:protect()},mode);
    play.disabled=!ready()||!video.requestVideoFrameCallback;
    const r=current(),box=track(),frame=cursor(),active=r?.keys.some(k=>k.frame===frame);
    $('regionFrame').textContent='第 '+(clip.at+frame-clip.from)+' 帧';
    $('regionPrev').disabled=frame===clip.from;
    $('regionNext').disabled=frame===clip.from+clip.count-1;
    $('regionAdd').disabled=!r||regions.length>=8;
    $('regionSettings').hidden=!r;
    $('regionRevert').hidden=!revert||revert.index!==index;
    $('regionPlan').disabled=$('regionSave').disabled=!size;
    $('regionList').replaceChildren(...regions.map((v,i)=>{
      const b=button(kinds[v.kind]+' '+(i+1),()=>{index=i;show();});
      const meta=document.createElement('small');
      const pending=visibleGaps(v,clip).length;
      meta.textContent=pending?pending+' 段待核对':v.keys.length+' 个关键帧';
      b.append(meta);b.setAttribute('aria-pressed',i===index);
      return b;
    }));
    help.textContent=!size?'正在载入原片预览…':!r?'在左侧拖出一个框，标记需要保留的区域。':
      gapAt(r,frame)?.reason==='cut'?'疑似切镜。请先核对两侧画面，确有切换时分镜头标记。':
      gapAt(r,frame)?'框的位置未经确认。请在目标清晰时补框，再点「双向修复」。':
      box?'拖动或重新框选后，可从当前关键帧向两侧修复。':'当前帧在标记范围外。可调整起止帧或覆盖整个镜头。';
    review(r,frame);
    $('regionDots').replaceChildren();
    if(r){
      kind.value=r.kind;
      const nodes=r.keys.filter(k=>k.frame>=clip.from&&k.frame<clip.from+clip.count);
      for(const k of nodes){
        const b=button('',()=>scrub(k.frame-clip.from));
        b.dataset.auto=automatic(r,k.frame);
        b.title='第 '+(clip.at+k.frame-clip.from)+' 帧 · '+(automatic(r,k.frame)?'跟踪':'手动');
        b.setAttribute('aria-label',b.title);
        b.setAttribute('aria-pressed',k.frame===frame);
        b.style.left=(100*(k.frame-clip.from)/Math.max(1,clip.count-1))+'%';
        $('regionDots').append(b);
      }
      for(const field of fields){
        input(field).disabled=!box;
        input(field).value=box?Math.round(box[field])/100:'';
      }
      const {lo,hi}=trackBounds(r,clip,frame,true);
      $('regionRepair').disabled=!active||!ready()||lo===hi;
      $('regionTrack').disabled=!active||!ready()||r.keys.length>=30||frame>=trackBounds(r,clip,frame,false).hi;
      $('regionTrack').textContent='向后跟踪';
      $('regionKey').disabled=!box||active&&r.keys.length===1;
      $('regionKey').textContent=active?'删除关键帧':'插入关键帧';
      const first=Math.max(clip.from,r.from),last=Math.min(clip.from+clip.count,r.from+r.count)-1;
      const placed=f=>clip.at+f-clip.from;
      $('regionRange').textContent=last<first?'已在剪口之外':placed(first)+' – '+placed(last)+' 帧';
      $('regionStart').disabled=frame>=r.from+r.count;
      $('regionEnd').disabled=frame<r.from;
    }
    draw();
  }
  // Play the same muted proxy used for marking, with the decoder's media
  // time as the clock. Seek back to the exact displayed frame on pause.
  function pause(){
    if(!playing)return;
    video.pause();video.cancelVideoFrameCallback(playing.id);
    for(const control of playing.controls)control.disabled=false;
    playing=null;
    play.textContent='▶';play.setAttribute('aria-label','播放镜头');
  }
  play.onclick=async()=>{
    if(playing)return scrub(+time.value);
    if(job||!ready())return;
    if(+time.value===clip.count-1)video.currentTime=(clip.from+.2)/30;
    const controls=[...lab.querySelectorAll('button:enabled,input:enabled,select:enabled')]
      .filter(e=>!['cameraPlay','regionCancel','regionTime'].includes(e.id));
    for(const control of controls)control.disabled=true;
    const run=playing={controls};
    play.textContent='Ⅱ';play.setAttribute('aria-label','暂停镜头');
    const tick=(_,data)=>{
      if(run!==playing)return;
      const i=Math.round(data.mediaTime*30)-clip.from;
      if(i>=clip.count-1)return scrub(clip.count-1);
      if(i>=0){
        time.value=i;
        $('regionFrame').textContent='第 '+(clip.at+i)+' 帧';
        draw();
      }
      run.id=video.requestVideoFrameCallback(tick);
    };
    run.id=video.requestVideoFrameCallback(tick);
    try{await video.play();}
    catch{if(playing===run){pause();show();help.textContent='无法播放，请逐帧检查。';}}
  };
  function scrub(n){
    pause();
    drag=null;
    time.value=clamp(n,0,clip.count-1);
    if(size)video.currentTime=(cursor()+.2)/30;
    show();
  }
  function put(box){
    editable();
    const frame=cursor(),key={frame,...rounded(box)};
    if(!current()){
      regions.push({kind:kind.value,from:clip.from,count:clip.count,keys:[key]});
    }else{
      const r=current(),keys=r.keys.filter(k=>k.frame!==frame);
      if(keys.length>=32){show();help.textContent='每个区域最多 32 个关键帧。';return;}
      const next={...r,keys:[...keys,key].sort((a,b)=>a.frame-b.frame)};
      try{syncMarks(next,frame);regions[index]=next;}
      catch(e){help.textContent=e.message;return;}
    }
    show();
  }
  function range(from,end){
    editable();
    const r=current(),keys=r.keys.filter(k=>k.frame>=from&&k.frame<end);
    for(const frame of new Set([from,end-1])){
      const p=regionAt(r,frame);
      if(p&&frame>r.keys[0].frame&&frame<r.keys.at(-1).frame&&!keys.some(k=>k.frame===frame))
        keys.push({frame,...rounded(p)});
    }
    if(!keys.length){
      const p=regionAt(r,clamp(from,r.from,r.from+r.count-1));
      keys.push({frame:from,...rounded(p)});
    }
    Object.assign(r,{from,count:end-from,keys:keys.sort((a,b)=>a.frame-b.frame)});
    syncMarks(r);
    show();
  }
  $('regionStart').onclick=()=>range(cursor(),current().from+current().count);
  $('regionEnd').onclick=()=>range(current().from,cursor()+1);
  $('regionAll').onclick=()=>range(clip.from,clip.from+clip.count);
  $('regionKey').onclick=()=>{
    editable();
    const r=current(),keys=r.keys.filter(k=>k.frame!==cursor());
    if(r.keys.length===keys.length)return put(track());
    if(keys.length){r.keys=keys;syncMarks(r);}
    show();
  };
  $('regionDelete').onclick=()=>{editable();camera.remove(index+1);regions.splice(index,1);index=Math.max(0,Math.min(index,regions.length-1));show();};
  $('regionAdd').onclick=()=>{index=regions.length;kind.value='subject';show();};
  kind.onchange=()=>{if(current()){editable();current().kind=kind.value;show();}};
  for(const field of fields)input(field).onchange=()=>{
    const n=input(field).valueAsNumber;
    if(Number.isFinite(n)&&track())put({...track(),[field]:n*100});
    else show();
  };
  function point(e){
    const b=canvas.getBoundingClientRect();
    return [clamp((e.clientX-b.left)/b.width,0,1)*grid,clamp((e.clientY-b.top)/b.height,0,1)*grid];
  }
  canvas.onpointerdown=e=>{
    if(job||playing||!ready()||e.button||drag||current()&&!track())return;
    const [x,y]=point(e),p=track();
    const move=p&&x>=p.x&&x<=p.x+p.w&&y>=p.y&&y<=p.y+p.h;
    drag={x,y,p,move};
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove=e=>{
    if(!drag)return;
    const [x,y]=point(e),{x:l,y:t,p,move}=drag;
    drag.box=move?{...p,x:clamp(p.x+x-l,0,grid-p.w),y:clamp(p.y+y-t,0,grid-p.h)}:
      {x:Math.min(l,x),y:Math.min(t,y),w:Math.abs(x-l),h:Math.abs(y-t)};
    draw();
  };
  canvas.onpointerup=()=>{
    const box=drag?.box,moved=drag?.move;
    drag=null;
    if(box&&(moved||box.w>=30&&box.h>=30))put(box);
    else draw();
  };
  canvas.onpointercancel=()=>{drag=null;draw();};
  function setMode(next){
    mode=next;camera.reset();
    for(const b of $('regionModes').children)b.setAttribute('aria-pressed',b.dataset.mode===mode);
    show();
  }
  for(const b of $('regionModes').children)b.onclick=()=>setMode(b.dataset.mode);
  time.oninput=()=>scrub(+time.value);
  $('regionPrev').onclick=()=>scrub(+time.value-1);
  $('regionNext').onclick=()=>scrub(+time.value+1);
  // The generator owns a private copy. Seeking, cancelling and errors must
  // never publish one half of a repair or overwrite an earlier undo point.
  function finish(message,result){
    const batch=job;
    clearTimeout(batch.timer);
    job=null;
    for(const control of batch.controls)control.disabled=false;
    delete $('regionTrack').dataset.busy;
    if(result){
      const {back,forward,errors,limited,region}=result;
      if(back||forward||errors.length){
        revert={index,region:current(),frame:batch.start};
        regions[index]=region;
      }
      message=(batch.repair?'向前 '+back+'，向后 '+forward:'已跟踪 '+forward)+' 个采样点。'+
        (limited?'已达自动采样上限。':'')+
        (errors[0]??'请复核轨迹后再保存。');
    }
    if(!result&&lab.open&&cursor()!==batch.start)scrub(batch.start-clip.from);
    else show();
    help.textContent=message;
  }
  function advance(image){
    const batch=job;
    try{
      const step=batch.scan.next(image);
      if(step.done)return finish('',step.value);
      const {frame,dir}=step.value;
      time.value=frame-clip.from;
      help.textContent=(dir<0?'向前':'向后')+'跟踪 · 第 '+(clip.at+frame-clip.from)+' 帧…';
      batch.timer=setTimeout(()=>{
        if(batch!==job)return;
        // Do not start a new seek on a stalled decoder.
        let step;
        try{step=batch.scan.next(null);}catch(e){finish(e.message);return;}
        if(step.done)finish('',step.value);
        else finish('预览超时，已丢弃本次跟踪。');
      },4000);
      video.currentTime=(frame+.2)/30;
    }catch(e){finish(e.message);}
  }
  function decoded(){
    if(!job)return show();
    clearTimeout(job.timer);
    try{advance(ready()?job.read():null);}
    catch(e){finish(e.message);}
  }
  function begin(repair){
    if(job)return finish('已丢弃本次跟踪。');
    if(!ready()||!track())return;
    const tile=document.createElement('canvas');
    const scale=Math.min(1,320/Math.max(video.videoWidth,video.videoHeight));
    tile.width=Math.max(1,Math.round(video.videoWidth*scale));
    tile.height=Math.max(1,Math.round(video.videoHeight*scale));
    const ctx=tile.getContext('2d');
    const read=()=>{
      ctx.drawImage(video,0,0,tile.width,tile.height);
      return ctx.getImageData(0,0,tile.width,tile.height);
    };
    const scan=runTracking(current(),clip,cursor(),read(),repair);
    const controls=[...lab.querySelectorAll('button:enabled,input:enabled,select:enabled')]
      .filter(e=>!['regionTrack','regionCancel'].includes(e.id));
    job={read,scan,controls,start:cursor(),repair};
    for(const control of controls)control.disabled=true;
    $('regionTrack').disabled=false;
    $('regionTrack').dataset.busy='true';
    $('regionTrack').textContent='停止并丢弃本次跟踪';
    advance();
  }
  $('regionTrack').onclick=()=>begin(false);
  $('regionRepair').onclick=()=>begin(true);
  $('regionRevert').onclick=()=>{
    regions[index]=revert.region;
    const frame=revert.frame;
    editable();scrub(frame-clip.from);
  };
  $('regionCancel').onclick=()=>lab.close();
  function save(plan){
    if(get().scene.revision!==scene.revision||get().scene.id!==scene.id){
      help.textContent='作品已变化，请重新打开标记。';return;
    }
    const next=protect(),i=scene.sequence.clips.findIndex(c=>c.id===clip.id);
    const settings=camera.draft();
    if(JSON.stringify(clip.protect)!==JSON.stringify(next)||JSON.stringify(clip.camera)!==JSON.stringify(settings)){
      modify(t=>{
        if(settings)t.sequence.clips[i].camera=structuredClone(settings);
        else delete t.sequence.clips[i].camera;
        if(next)t.sequence.clips[i].protect=structuredClone(next);
        else delete t.sequence.clips[i].protect;
      });
      if(get().scene.revision===scene.revision){help.textContent='无法保存，请检查标记和锁定状态。';return;}
    }
    lab.close();seek(clip.at+Number(time.value));
    if(plan){$('layoutOpen').click();if($('layoutLab').open)$('layoutAfter').click();}
  }
  $('regionSave').onclick=()=>save(false);
  $('regionPlan').onclick=()=>save(true);
  lab.onclose=()=>{
    if(lab.open)return;
    if(job)finish('');
    pause();camera.clear();editable();
    video.onended=video.onloadedmetadata=video.onseeked=video.onerror=null;
    video.removeAttribute('src');video.load();
    video=scene=clip=regions=drag=size=null;
    ctx.clearRect(0,0,canvas.width,canvas.height);
  };
  return (c,view='full')=>{
    stop();
    const state=get();
    clip=c;scene=state.scene;camera.init(c);
    const a=assetFor(scene.sequence,c);
    regions=structuredClone(c.protect?.regions??[]);
    index=0;kind.value='subject';size=null;drag=null;
    time.max=c.count-1;time.value=includesFrame(c,state.frame)?state.frame-c.at:0;
    $('regionSource').textContent=a.name;
    $('regionCrop').textContent='';
    video=document.createElement('video');video.muted=true;
    video.onended=()=>{if(playing)scrub(clip.count-1);};
    lab.showModal();setMode(view);
    video.onloadedmetadata=()=>{
      size=c.protect?.size??a.size??[video.videoWidth,video.videoHeight];
      canvas.width=video.videoWidth;canvas.height=video.videoHeight;
      canvas.style.aspectRatio=canvas.width+'/'+canvas.height;
      canvas.style.width='min(100cqw,'+100*canvas.width/canvas.height+'cqh)';
      scrub(+time.value);
    };
    video.onseeked=decoded;
    video.onerror=()=>{
      pause();
      if(job)finish('预览中断。');
      size=null;show();help.textContent='无法解码预览，请检查素材。';
    };
    video.src=a.media;
  };
}
