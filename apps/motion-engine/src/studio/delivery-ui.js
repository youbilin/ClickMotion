import {captionSrt,captionRows} from './captions.js';
import {aspectOf,duration} from './sequence.js';

const $=id=>document.getElementById(id);
export function setupDelivery({get,api,save,stop}){
  const dialog=$('deliverDialog'),list=$('deliveryFiles'),status=$('deliveryStatus');
  const modes=$('deliveryModes'),choices=[...$('qualityChoices').querySelectorAll('button')];
  let quality=1080,owner,busy=false,subtitle;
  function aspects(){
    if(owner.series||modes.value==='current')return [aspectOf(owner)];
    return modes.value==='both'?['landscape','portrait']:[modes.value];
  }
  const resolution=mode=>(mode==='portrait'?[quality,quality*16/9]:[quality*16/9,quality]).join(' × ');
  function describe(){
    $('deliverySummary').textContent=aspects().map(resolution).join('  /  ')+'　·　30 fps　·　'+(duration(owner)/30).toFixed(2)+' s';
    for(const b of choices)b.setAttribute('aria-pressed',+b.dataset.height===quality);
  }
  for(const b of choices)b.onclick=()=>{quality=+b.dataset.height;describe();};
  modes.onchange=describe;
  function link(url,name){
    const a=document.createElement('a');
    a.href=url;a.download=name;a.textContent='下载 '+name;list.append(a);
  }
  $('deliver').onclick=()=>{
    stop();owner=get().scene;
    modes.value='current';modes.disabled=!!owner.series;
    $('deliveryTitle').textContent=owner.name;
    $('withSrt').hidden=!owner.sequence?.captions||!captionRows(owner.sequence).length;
    if(subtitle){URL.revokeObjectURL(subtitle);subtitle=null;}
    describe();status.textContent='';list.replaceChildren();dialog.showModal();
  };
  $('deliveryClose').onclick=()=>{if(!busy)dialog.close();};
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  $('deliveryGo').onclick=async()=>{
    if(busy)return;
    const fields=[...choices,modes,$('deliverySrt'),$('export'),$('deliveryClose'),$('deliveryGo')];
    busy=true;
    for(const input of fields)input.disabled=true;
    list.replaceChildren();
    try{
      status.textContent='保存作品…';
      await save();
      const {scene,studio,instanceId}=get();
      if(owner.id!==scene.id||owner.revision!==scene.revision)throw new Error('作品已变更，请重新打开导出设置');
      const requested=aspects();
      for(const [i,mode] of requested.entries()){
        const data=studio.serialize(),t=data.timeline;
        if(!t.series)(t.sequence??t).aspect=mode;
        status.textContent='正在导出 '+(i+1)+' / '+requested.length+'　'+resolution(mode);
        const {key}=await api('export',{data,quality,instanceId});
        link(key,scene.name+'-'+(instanceId||mode)+'-'+quality+'p.mp4');
      }
      if(!$('withSrt').hidden&&$('deliverySrt').checked){
        if(subtitle)URL.revokeObjectURL(subtitle);
        subtitle=URL.createObjectURL(new Blob([captionSrt(scene.sequence)],{type:'text/plain;charset=utf-8'}));
        link(subtitle,scene.name+'.srt');
      }
      status.textContent='已导出 '+requested.length+' 版。视频保存在工程目录。';
    }catch(e){status.textContent=e.message;}
    finally{
      busy=false;
      for(const input of fields)input.disabled=false;
      modes.disabled=!!owner.series;
    }
  };
}
