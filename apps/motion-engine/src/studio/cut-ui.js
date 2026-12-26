import {assetFor,dimensions,duration,includesFrame,pictures} from './sequence.js';
import {paint} from './scene.js';

const $=id=>document.getElementById(id);
const time=f=>(f/30).toFixed(2)+' s';
const interval=([a,b])=>a+'–'+(b-1)+' 帧';
const reasons={CLIP_LOCKED:'镜头已锁定',FOLLOWING_LOCKED:'锁定对象会移动或改变时长',TIME_LOCKED:'剪口将越过锁定起点',
  OUT_OF_BOUNDS:'超出成片范围',SOURCE_LIMIT:'原片余量不足',PROJECT_LIMIT:'超过当前时间线上限'};
const errors={PROJECT_MISMATCH:'提案来自其他作品',STALE_REVISION:'工程版本已变化，请重新生成提案',
  INVALID_PROPOSAL:'请单独提交一处换镜提案',INVALID_CUT:'请检查入点和时长，使用整帧数',
  ASSET_NOT_FOUND:'素材不存在',CLIP_NOT_FOUND:'镜头不存在',REVISION_CONFLICT:'工程已在另一窗口修改，请重新打开'};

// Each side has its own decoder, including two different times from one source.
function viewer(side,error){
  const canvas=$(side+'Cut'),video=document.createElement('video');
  video.muted=true;
  let current,media,frame,seconds;
  function draw(){
    if(!current)return;
    if(Math.abs(video.currentTime-seconds)>.002){video.currentTime=seconds;return;}
    if(video.readyState<2||video.seeking)return;
    paint(canvas.getContext('2d'),current,frame,video);
    canvas.style.visibility='visible';
  }
  video.onloadedmetadata=video.onseeked=video.onloadeddata=draw;
  video.onerror=()=>{if(current)error('无法预览素材，请检查视频解码');};
  return (scene,f)=>{
    current=scene;
    frame=f;
    canvas.style.visibility='hidden';
    $(side+'Name').textContent='';
    if(!scene){media=null;video.removeAttribute('src');video.load();return;}
    const c=pictures(scene.sequence).find(v=>includesFrame(v,f));
    if(!c){current=null;$(side+'Name').textContent='超出片尾';return;}
    const a=assetFor(scene.sequence,c);
    const [w,h]=dimensions(scene);
    canvas.width=w;canvas.height=h;
    canvas.style.aspectRatio=w+'/'+h;
    $(side+'Name').textContent=a.name+' · 原片 '+time(a.ref.startFrame+c.from+f-c.at);
    seconds=(c.from+f-c.at+.25)/30;
    if(media===a.media){if(video.readyState>=1)draw();}
    else{media=a.media;video.src=media;}
  };
}

export function setupCutReview({api,stop,get,accept}){
  const modal=$('cutReview'),apply=$('applyCut'),scrub=$('cutSeek'),room=$('useRoom');
  const asset=$('newAsset'),from=$('newFrom'),count=$('newCount');
  let owner,t,c,request,preview,token=0,busy=false;
  const status=(msg,warn=false)=>{
    $('cutStatus').textContent=msg;
    $('cutStatus').classList.toggle('warning',warn);
  };
  function fail(msg){status(errors[msg]||msg,true);apply.disabled=true;}
  const before=viewer('before',fail),after=viewer('after',fail);
  const selected=()=>t.sequence.assets.find(a=>a.id===asset.value);
  function render(){
    const f=scrub.valueAsNumber;
    $('cutTime').textContent='第 '+f+' 帧　'+time(f);
    before(t,f);after(preview,f);
  }
  scrub.oninput=render;
  function reset(){
    token++;
    request=preview=null;
    room.hidden=apply.disabled=true;
    $('cutEffects').replaceChildren();
    $('cutPlaceholder').textContent='等待检查';
    status('检查改动后再采用');
    after(null);
  }
  function close(){
    token++;
    before(null);after(null);
    owner=t=c=request=preview=null;
  }
  modal.onclose=close;
  modal.oncancel=e=>{if(busy)e.preventDefault();};
  $('rejectCut').onclick=()=>modal.close();

  function report(r){
    const s=t.sequence,clips=pictures(s);
    const names=new Map([...s.assets.map(a=>[a.id,a.name]),
      ...clips.map((v,i)=>[v.id,'镜头 '+(i+1)+' · '+assetFor(s,v).name]),
      ...s.sounds.map(v=>[v.id,'声音 · '+assetFor(s,v).name]),
      ...t.shots[0].objects.map(o=>[o.id,o.label||o.text||'图形'])]);
    function row(id,detail,at,warn=false){
      const line=document.createElement('button'),label=document.createElement('span');
      label.textContent=names.get(id)||'成片';
      const frame=Math.max(+scrub.min,Math.min(+scrub.max,at));
      line.title=label.textContent+' · 查看第 '+frame+' 帧';
      line.onclick=()=>{scrub.value=frame;render();};
      if(warn)line.className='warning';
      line.append(label,detail);
      $('cutEffects').append(line);
    }
    if(r.conflicts.length){
      status(r.conflicts.length+' 处冲突，当前提案无法采用',true);
      for(const item of r.conflicts){
        const short=item.reason==='TIME_LOCKED'?'，还差 '+item.shortBy+' 帧（'+time(item.shortBy)+'）':'';
        row(item.id,'第 '+item.at+' 帧 · '+(item.reason==='CAPTION_EDIT'?'请先还原字幕第 '+item.row+' 句':reasons[item.reason])+short,item.at,true);
      }
      if(r.suggestedCount>c.count){
        room.hidden=false;
        room.textContent='改为延长 '+(r.suggestedCount-c.count)+' 帧';
        room.onclick=()=>{count.value=r.suggestedCount;inspect();};
      }
    }else{
      status(r.diff.length?'成片 '+time(duration(t))+' → '+time(r.frames)+'　·　'+
        (r.affected.picture.length?'画面变化 '+r.affected.picture.map(interval).join('、'):'原画取样相同'):'与原版相同，请选择素材或调整剪口');
    }
    if(r.regions)row(c.id,r.regions.action==='remove'?'换片会清除 '+r.regions.count+' 个标记和自动取景，请重新标记并排版':'标记跟随原片时间，请复查新范围',c.at,true);
    if(s.captions&&r.diff.length)row(c.id,'字幕随画面更新，换镜保留原声位置。请核对对白。',c.at,true);
    for(const d of r.diff){
      row(d.id,interval(d.before)+' → '+interval(d.after)+(d.assetId?' · '+selected().name:''),d.after[0]);
    }
    for(const o of r.overlap){
      if(!r.conflicts.some(v=>v.id===o.id))
        row(o.id,interval([o.at,o.at+o.count])+(o.locked?' · 已锁定':' · 时间不变'),Math.max(c.at,o.at));
    }
    for(const span of r.affected?.audio||[])row(t.id,interval(span)+(r.delta>0?' · 片尾新增静音':' · 片尾缩短'),span[0]);
  }

  function live(){
    const {studio,scene,saved}=get();
    if(studio!==owner.studio||scene.revision!==t.revision||saved!==owner.saved)
      throw new Error('工程已变化，请重新打开提案');
  }
  async function inspect(imported){
    reset();
    const id=token;
    status('正在检查工程和原片…');
    const proposal=imported??{projectId:t.id,baseRevision:t.revision,cut:{clipId:c.id,
      assetId:asset.value,from:from.valueAsNumber-selected().ref.startFrame,count:count.valueAsNumber}};
    try{
      live();
      const result=await api('review-cut',{data:t,expected:owner.saved,proposal});
      if(id!==token||!modal.open)return;
      live();
      preview=result.preview;
      $('cutPlaceholder').textContent=preview?'':'请先解决下方冲突';
      const last=Math.max(duration(t),preview?duration(preview):0)-1;
      scrub.max=result.report.delta?last:Math.min(last,c.at+c.count+14);
      report(result.report);
      render();
      if(preview&&!result.report.conflicts.length&&result.report.diff.length){
        request=proposal;
        apply.disabled=false;
      }
    }catch(e){if(id===token)fail(e.message);}
  }
  $('testCut').onclick=()=>inspect();
  asset.onchange=()=>{
    const a=selected();
    from.value=a.ref.startFrame+(a.id===c.asset?c.from:0);
    inspect();
  };
  count.oninput=from.oninput=reset;
  $('oneSecond').onclick=()=>{count.value=count.valueAsNumber+30;inspect();};
  apply.onclick=async()=>{
    if(!request||busy)return;
    busy=true;
    const controls=[apply,asset,count,from,room,$('testCut'),$('oneSecond'),$('rejectCut')];
    for(const control of controls)control.disabled=true;
    try{
      live();
      status('重新核对原片并保存…');
      const {doc}=await api('accept-cut',{data:owner.studio.serialize(),expected:owner.saved,proposal:request});
      if(!doc)throw new Error('修改存在冲突，请重新检查');
      accept(doc,Math.min(scrub.valueAsNumber,duration(doc.timeline)-1));
      modal.close();
    }catch(e){fail(e.message);}
    finally{
      busy=false;
      for(const control of controls)control.disabled=control===apply;
    }
  };
  return input=>{
    stop();
    owner=get();t=owner.scene;
    const s=t.sequence,clips=pictures(s),cut=input.cut;
    if(cut&&input.projectId!==t.id)throw new Error(errors.PROJECT_MISMATCH);
    if(cut&&input.baseRevision!==t.revision)throw new Error(errors.STALE_REVISION);
    c=clips.find(v=>v.id===(cut?cut.clipId:input.id));
    if(!c)throw new Error(errors.CLIP_NOT_FOUND);
    const a=assetFor(s,c),chosen=cut?s.assets.find(v=>v.id===cut.assetId):a;
    if(!chosen)throw new Error(errors.ASSET_NOT_FOUND);
    const uses=clips.filter(v=>assetFor(s,v).ref.assetDigest===a.ref.assetDigest);
    $('cutTitle').textContent='镜头 '+String(clips.indexOf(c)+1).padStart(2,'0')+'　/　'+a.name;
    $('cutUsage').textContent='同源第 '+(uses.indexOf(c)+1)+' 处，共 '+uses.length+' 处';
    asset.replaceChildren(...s.assets.map((v,i)=>new Option((i+1)+' · '+v.name,v.id)));
    asset.value=chosen.id;
    from.value=chosen.ref.startFrame+(cut?cut.from:input.from??c.from);
    count.value=cut?cut.count:input.count??c.count;
    scrub.min=Math.max(0,c.at-15);
    scrub.max=Math.min(duration(t)-1,c.at+c.count+14);
    scrub.value=includesFrame(c,owner.frame)?owner.frame:c.at;
    $('cutRange').textContent='原镜头 '+interval([c.at,c.at+c.count]);
    modal.showModal();
    reset();
    render();
    inspect(cut?input:undefined);
  };
}
