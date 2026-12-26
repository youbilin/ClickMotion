import {setupReel} from './reel-ui.js';
import {duration,maxFrames} from './sequence.js';
import {fps} from './scene.js';
const $=id=>document.getElementById(id);
export function setupMedia({api,notice,run,stop,now,hasClip,place,getScene,append}){
  const media=$('media'),sample=$('sample');
  let source,prepared,requestId=0,multi=false,label,owner;
  let stock=false;
  const available=()=>stock?900:Math.min(900,maxFrames(owner?.sequence)-(owner?.sequence?.clips.reduce((sum,c)=>sum+c.count,0)||0));
  const reel=setupReel({getScene,append,restore:report});
  function report(){
    ++requestId;
    prepared=null;
    $('place').disabled=true;
    const chosen=$('audio').value;
    $('preview').disabled=!chosen;
    const notes=source.inventory.streams.map(s=>{
      if(s.kind==='video')return '画面 '+s.streamIndex;
      if(s.kind!=='audio')return '不支持 '+s.kind+' '+s.streamIndex;
      return (chosen===String(s.streamIndex)?'保留':'舍弃')+'音轨 '+s.streamIndex;
    });
    $('summary').textContent=chosen?notes.join('，'):'请先选一路声音或静音';
    $('message').textContent='原片预览已静音。生成片段后，点击播放检查选中的声音。';
    sample.pause();
    sample.muted=true;
    sample.src=source.source;
    sample.currentTime=Math.max(0,+$('start').value);
  }
  function showSource(data,c,browse=false){
    source=data;
    $('atLabel').hidden=$('focusLabel').hidden=multi;
    $('windowLabel').hidden=!multi;
    const retain=multi&&!stock&&!owner.sequence&&!owner.series&&!owner.clip&&!!owner.shots[0].objects.length;
    $('keepLayersLabel').hidden=!retain;
    $('keepLayers').checked=retain;
    const v=data.inventory.streams.find(s=>s.kind==='video');
    if(!v.displaySize)throw new Error('暂不支持此旋转方式');
    $('dimensions').textContent=v.codedSize.join(' × ')+' → '+v.displaySize.join(' × ')+'　'+v.rotationDeg+'°';
    const audio=data.inventory.streams.filter(s=>s.kind==='audio');
    $('audio').replaceChildren(new Option('选择声音',''),...audio.map(s=>
      new Option('流 '+s.streamIndex+' · '+s.channels+' 声道 · '+s.sampleRate+' Hz',s.streamIndex)),new Option('静音','mute'));
    $('audio').value=c?.audioStream??(audio.length>1?'':audio[0]?.streamIndex??'mute');
    const frames=duration(owner);
    $('at').max=Math.max(0,frames-3);
    const at=c?.atFrame??(now()<=frames-3?now():0);
    $('at').value=at;
    $('start').value=(c?.startMs??0)/1000;
    $('end').value=(c?.endMs??Math.min(data.videoEndMs,Math.floor((frames-at)*1000/fps)))/1000;
    $('end').max=data.videoEndMs/1000;
    $('focus').value=c?.focus?(c.focus.bbox.nx===0?'left':c.focus.bbox.nx>.5?'right':'center'):'';
    $('place').textContent=hasClip()?'替换底层视频':'放入画布';
    if(multi){
      $('end').value=Math.min(data.videoEndMs/1000,Math.min(300,available()||150)/fps);
      $('place').textContent=stock?'仅加入素材库':owner.sequence?'追加镜头':'创建多段作品';
    }
    report();
    reel.init(source,owner,label,multi&&!stock,browse||(!stock&&!available()));
    media.showModal();
  }
  function pick(mode,library=false){
    stop();
    multi=mode;
    stock=library;
    owner=getScene();
    if(mode&&!available()&&owner.sequence?.longForm&&!stock)return notice('长片已满 3 分钟，请先缩短镜头');
    $('picker').click();
  }
  $('import').onclick=()=>pick(false);
  $('sequence').onclick=()=>pick(true);
  $('stock').onclick=()=>pick(true,true);
  $('picker').onchange=run(async()=>{
    const file=$('picker').files[0];
    if(!file)return;
    label=file.name.replace(/\.mp4$/i,'');
    owner??=getScene();
    $('picker').value='';
    if(file.size>2**31)throw new Error('请选择 2 GB 以内的 MP4');
    notice('正在复制到本地工程目录…');
    const response=await fetch('import',{method:'POST',body:file,headers:{'Content-Type':'video/mp4'}});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'导入失败');
    notice('');
    showSource(data);
  });
  for(const id of ['audio','start','end','at','focus','handles'])$(id).onchange=()=>{if(!reel.update())report();};
  $('preview').onclick=async()=>{
    const id=++requestId;
    sample.pause();
    $('preview').disabled=true;
    $('place').disabled=true;
    $('message').textContent='正在生成片段…';
    try{
      if(multi){
        const first=Math.round(+$('start').value*fps),end=Math.round(+$('end').value*fps);
        const last=Math.floor(source.videoEndMs*fps/1000),extra=+$('handles').value;
        const count=end-first;
        if(first<0||count<1||end>last||count>available())throw new Error('请检查剪口，剩余 '+available()+' 帧可用');
        const startFrame=Math.max(0,first-Math.min(extra,900-count));
        const frameCount=Math.min(last,end+extra,startFrame+900)-startFrame;
        const asset=await api('window',{data:{name:label,source:source.source,assetDigest:source.inventory.assetDigest,
          startFrame,frameCount,audioStream:$('audio').value==='mute'?'mute':Number($('audio').value)}});
        if(id!==requestId)return;
        prepared={asset,from:first-startFrame,count};
        sample.src=asset.media;
        sample.currentTime=prepared.from/fps;
        sample.muted=false;
        $('place').disabled=false;
        $('message').textContent='选中 '+count+' 帧，预览包含剪口余量。放入后可分别调整画面与声音。';
        return;
      }
      const k=$('focus').value;
      const bbox=k?{nx:{left:0,right:.8,center:.4}[k],ny:k==='center'?.4:0,nw:.2,nh:.2}:undefined;
      const clip=await api('prepare',{data:{frames:duration(owner),source:source.source,videoSha256:source.inventory.assetDigest,
        audioStream:$('audio').value==='mute'?'mute':Number($('audio').value),
        startMs:Math.round(1000*$('start').value),endMs:Math.round(1000*$('end').value),atFrame:+$('at').value,bbox}});
      if(id!==requestId)return;
      prepared=clip;
      sample.src=clip.media;
      sample.muted=false;
      $('place').disabled=false;
      $('message').textContent='片段已就绪，点击播放检查画面和声音。共 '+clip.nbFrames+' 帧。';
    }catch(e){if(id===requestId)$('message').textContent=e.message;}
    finally{if(id===requestId)$('preview').disabled=false;}
  };
  $('place').onclick=()=>{
    if(!prepared)return;
    media.close();
    if(multi){
      const current=getScene();
      if(current.id!==owner.id||current.revision!==owner.revision)return notice('工程已变化，请重新导入');
      append(prepared,stock);
    }else place(prepared);
  };
  $('cancel').onclick=()=>media.close();
  media.onclose=()=>{++requestId;sample.pause();reel.close();sample.removeAttribute('src');sample.load();};
  return async (c,browse=false)=>{
    stop();
    multi=browse;stock=false;owner=getScene();
    const data=await api('source',{data:{source:c.source}});
    if(browse){
      if(data.inventory.assetDigest!==c.ref.assetDigest)throw new Error('原片已修改，请重新导入');
      label=c.name.replace(/ · [0-9.]+s$/,'');
      showSource(data,{audioStream:c.ref.audioStream},true);
      return;
    }
    if(data.inventory.assetDigest!==c.videoSha256)throw new Error('原片已修改，请重新导入');
    showSource(data,c);
  };
}
