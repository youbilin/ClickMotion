import {frames,fps} from './scene.js';
const $=id=>document.getElementById(id);
export function setupMedia({api,notice,run,stop,now,hasClip,place}){
  const media=$('media'),sample=$('sample');
  let source,prepared,requestId=0;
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
  function showSource(data,c){
    source=data;
    const v=data.inventory.streams.find(s=>s.kind==='video');
    if(!v.displaySize)throw new Error('暂不支持此旋转方式');
    $('dimensions').textContent=v.codedSize.join(' × ')+' → '+v.displaySize.join(' × ')+'　'+v.rotationDeg+'°';
    const audio=data.inventory.streams.filter(s=>s.kind==='audio');
    $('audio').replaceChildren(new Option('选择声音',''),...audio.map(s=>
      new Option('流 '+s.streamIndex+' · '+s.channels+' 声道 · '+s.sampleRate+' Hz',s.streamIndex)),new Option('静音','mute'));
    $('audio').value=c?.audioStream??(audio.length>1?'':audio[0]?.streamIndex??'mute');
    const at=c?.atFrame??(now()<177?now():0);
    $('at').value=at;
    $('start').value=(c?.startMs??0)/1000;
    $('end').value=(c?.endMs??Math.min(data.videoEndMs,Math.floor((frames-at)*1000/fps)))/1000;
    $('end').max=data.videoEndMs/1000;
    $('focus').value=c?.focus?(c.focus.bbox.nx===0?'left':c.focus.bbox.nx>.5?'right':'center'):'';
    $('place').textContent=hasClip()?'替换底层视频':'放入画布';
    report();
    media.showModal();
  }
  $('import').onclick=()=>{stop();$('picker').click();};
  $('picker').onchange=run(async()=>{
    const file=$('picker').files[0];
    if(!file)return;
    $('picker').value='';
    if(file.size>2**31)throw new Error('请选择 2 GB 以内的 MP4');
    notice('正在复制到本地工程目录…');
    const response=await fetch('import',{method:'POST',body:file,headers:{'Content-Type':'video/mp4'}});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'导入失败');
    notice('');
    showSource(data);
  });
  for(const id of ['audio','start','end','at','focus'])$(id).onchange=report;
  $('preview').onclick=async()=>{
    const id=++requestId;
    sample.pause();
    $('preview').disabled=true;
    $('place').disabled=true;
    $('message').textContent='正在生成片段…';
    try{
      const k=$('focus').value;
      const bbox=k?{nx:{left:0,right:.8,center:.4}[k],ny:k==='center'?.4:0,nw:.2,nh:.2}:undefined;
      const clip=await api('prepare',{data:{source:source.source,videoSha256:source.inventory.assetDigest,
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
    place(prepared);
  };
  $('cancel').onclick=()=>media.close();
  media.onclose=()=>{++requestId;sample.pause();};
  return async c=>{
    stop();
    const data=await api('source',{data:{source:c.source}});
    if(data.inventory.assetDigest!==c.videoSha256)throw new Error('原片已修改，请重新导入');
    showSource(data,c);
  };
}
