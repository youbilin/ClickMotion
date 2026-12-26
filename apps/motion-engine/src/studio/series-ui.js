import {setupUsage} from './usage-ui.js';
import {scopeTargets} from './focus.js';
import {asFormat} from './layout.js';
import {definition} from './motion.js';
import {bindingCounts} from './motion-author.js';
import {member,setParameters} from './components.js';
import {cityProject} from './city.js';
import {dimensions,includesFrame} from './sequence.js';
import {paint} from './scene.js';
import {reviewChanges,recolor} from './proposals.js';

const $=id=>document.getElementById(id);
const colors=['#f5bf72','#91cddc','#f99978','#a1d2be','#cfb6dc','#efa9ae'];
const names={metalness:'金属度',roughness:'粗糙度',light:'光照方向',power:'光照强度',yaw:'环绕',pitch:'俯仰',zoom:'推拉',city:'城市',route:'路线',theme:'主题色',entrance:'入场帧数',size:'尺寸',text:'文字',color:'颜色'};
const reasons={STALE:'版本已变化，请重新读取',MODIFIED:'已手动修改',LOCKED:'已锁定',ANIMATED:'使用关键帧'};
const errors={SCOPE_MISMATCH:'提案超出当前 AI 范围，请重新下载',SCOPE_STALE:'对象或绑定已改变，请重新限定范围',INVALID_PATCH:'提案格式有误，请只改 patch 内的值',PROJECT_MISMATCH:'提案属于其他作品',COMPONENT_VERSION_MISMATCH:'组件版本已变更',
  INVALID_BASE_REVISION:'工程版本无效',FIELD_NOT_EXPOSED:'提案修改了未开放的属性',
  TARGET_NOT_FOUND:'找不到目标对象',INVALID_CHANGES:'缺少修改列表',DUPLICATE_FIELD:'重复修改同一属性'};
const badge=color=>{
  const b=document.createElement('i');
  b.style.background=color;
  return b;
};
const city=i=>i?.params.city||i?.id;

export function setupSeries({api,load,pick,modify,button,get,stop,refresh,notice,reviewCut,reviewAssembly,reviewCaptions}){
  const review=$('review'),usage=setupUsage(api);
  let view,request,original,frame,scene,studio,image,readId=0;
  review.onclose=()=>{readId++;view=request=scene=studio=image=null;};
  $('cities').onclick=()=>load(cityProject());

  function update(t,id){
    const series=t.series, current=member(t,id);
    $('series').hidden=$('component').hidden=!series;
    $('cities').hidden=$('settings').hidden=!!series;
    $('board').textContent=series?city(current)+'   /   导出当前版本':'画布';
    $('addLabel').textContent=series?'添加共享图层':'添加图层';
    if(!series)return;
    $('version').textContent=series.type+' v'+series.version;
    $('versions').textContent=(series.instances.indexOf(current)+1)+' / '+series.instances.length;
    $('variants').replaceChildren(...series.instances.map(i=>{
      const b=button('',()=>pick(i.id));
      const label=document.createElement('span');
      label.textContent=city(i);
      b.append(badge(i.params.theme||'#b6aaff'),label);
      b.title=city(i);
      b.dataset.id=i.id;
      b.className=i.id===id?'selected':'';
      b.setAttribute('aria-pressed',i.id===id);
      return b;
    }));
    $('palette').hidden=series.parameters.theme!=='color';
    $('params').replaceChildren(...Object.entries(series.parameters).map(([key,type])=>{
      const label=document.createElement('label');
      label.textContent=names[key]||key;
      const input=document.createElement('input');
      input.id='param-'+key;
      input.type=type==='text'||type==='color'?type:'number';
      input.value=current.params[key];
      if(type==='text')input.maxLength=64;
      if(type==='frames'){input.min=1;input.max=179;}
      input.onchange=()=>modify(next=>setParameters(next,id,{[key]:input.type==='number'?+input.value:input.value}));
      label.append(input);
      return label;
    }));
  }

  function render(){
    const candidate=original||!view?scene:view.preview;
    const scope=view&&request?.scope&&scene.aiScope;
    const t=scope?asFormat(candidate,scope.aspect):candidate;
    $('looking').textContent=(city(member(t,view?.id))||t.name)+(original?' · 原版':' · 预览');
    $('compare').textContent=original?'查看预览':'查看原版';
    const [w,h]=dimensions(t);
    $('proof').width=w;
    $('proof').height=h;
    $('proof').style.aspectRatio=w+'/'+h;
    $('proof').style.maxWidth=w<h?'240px':'';
    const ctx=$('proof').getContext('2d');
    const part=view?.objectId&&t.shots[0].objects.find(o=>o.id===view.objectId);
    const focus=scopeTargets(scope).find(v=>v.id===part?.id);
    if(focus&&part&&frame!==focus.frame){
      $('looking').textContent='单独查看对象 · 第 '+focus.frame+' 帧'+(original?' · 原版':' · 预览');
      paint(ctx,{...t,shots:[{id:'main',objects:[part]}]},focus.frame);
    }else if(part?.kind==='component'&&!includesFrame(part.span,frame)){
      // Never show an unrelated video frame behind an off-playhead edit.
      const f=part.span.at+Math.min(42,part.span.count-1);
      $('looking').textContent='单独查看组件 · 第 '+f+' 帧'+(original?' · 原版':' · 预览');
      paint(ctx,{...t,shots:[{id:'main',objects:[part]}]},f);
    }else paint(ctx,t,frame,image,view?.id);
  }

  function preview(){
    try{
      request=JSON.parse($('request').value);
      if(scene.aiScope&&(!request?.scope||request.captions!==undefined||request.assembly!==undefined||request.cut!==undefined))
        throw new Error('SCOPE_MISMATCH');
      if(request?.captions!==undefined&&scene.sequence){
        reviewCaptions(request);
        review.close();
        return;
      }
      if(request?.assembly!==undefined&&scene.sequence){
        reviewAssembly(request);
        review.close();
        return;
      }
      if(request?.cut&&scene.sequence){
        reviewCut(request);
        review.close();
        return;
      }
      const {preview,diff,conflicts}=reviewChanges(studio,request);
      const entries=[...conflicts,...diff];
      const lookup=new Map(scene.shots[0].objects.map(o=>[o.id,o]));
      const of=item=>lookup.get(item.id)?.instance||member(scene,item.id)?.id;
      const current=get().id;
      view={preview,objectId:diff[0]?.id??conflicts[0]?.id,id:entries.some(item=>of(item)===current)?current:(entries.length&&of(entries[0]))||current};
      original=false;
      const usage=new Map();
      $('changes').replaceChildren(...entries.map(item=>{
        const {from,to,field,id,reason}=item;
        const o=lookup.get(id),d=o?.kind==='component'&&definition(scene,o);
        const label=city(member(scene,of(item)))||o?.label||d?.name||'图层';
        const name=field.startsWith('$')&&d?.inputs[field.slice(1)]?.label;
        if(name&&!usage.has(d))usage.set(d,bindingCounts(d));
        const count=name&&usage.get(d).get(field);
        const row=button(label+' · '+(name||names[field]||field)+(count>1?'（'+count+' 处）':''),()=>{
          view.id=of(item)||current;
          view.objectId=id;
          original=false;
          render();
          for(const el of $('changes').children)el.classList.toggle('current',el===row);
        });
        const details=document.createElement('span');
        if(reason){
          row.className='conflict';
          details.textContent=reasons[reason];
        }else if(/^#[0-9a-f]{6}$/i.test(from) && /^#[0-9a-f]{6}$/i.test(to)){
          details.append(badge(from),'→',badge(to),to);
        }else details.textContent=from+' → '+to;
        row.title=from+' → '+to;
        row.append(details);
        return row;
      }));
      $('effects').textContent=diff.length+' 项可采用 · '+conflicts.length+' 项冲突';
      $('status').className=conflicts.length?'problem':'';
      $('status').textContent=conflicts.length?'冲突项将保留原值。':diff.length?'仅应用列出的修改，可整批撤销。':'当前作品与提案一致。';
      $('apply').disabled=!diff.length;
      render();
    }catch(e){
      view=null;
      $('effects').textContent='无法预览';
      $('status').className='problem';
      $('status').textContent=e instanceof SyntaxError?'请粘贴完整的 JSON 提案':errors[e.message]||e.message;
      $('changes').replaceChildren();
      $('apply').disabled=true;
      render();
    }
  }
  function palette(color){
    readId++;
    $('custom').value=color;
    for(const swatch of $('swatches').children)swatch.setAttribute('aria-pressed',swatch.title===color);
    $('request').value=JSON.stringify(recolor(scene,color),null,2);
    preview();
  }
  for(const color of colors){
    const b=button('',()=>palette(color));
    b.title=color;
    b.setAttribute('aria-label','换色 '+color);
    b.style.background=color;
    $('swatches').append(b);
  }
  $('custom').onchange=e=>palette(e.target.value);
  $('propose').onclick=$('palette').onclick=event=>{
    stop();
    ({studio,scene,frame,image}=get());
    const theme=scene.series?.parameters.theme==='color'&&event.currentTarget.id==='palette';
    $('themes').hidden=!theme;
    $('advanced').open=!theme;
    original=false;
    view=null;
    if(theme)palette(colors[1]);
    else{
      $('request').value='';
      $('request').placeholder='{"projectId":"…","baseRevision":'+scene.revision+',"changes":[…]}';
      $('changes').replaceChildren();
      $('effects').textContent='等待提案';
      $('status').className='';
      $('status').textContent='导入文件或粘贴提案，先检查改动范围。';
      $('apply').disabled=true;
      render();
    }
    usage(scene);
    review.showModal();
  };
  $('loadProposal').onclick=()=>$('proposalFile').click();
  $('proposalFile').onchange=async e=>{
    const file=e.target.files[0];
    e.target.value='';
    if(!file)return;
    $('request').value='';
    $('request').oninput();
    const token=readId;
    try{
      if(file.size>256*1024)throw new Error('提案文件超过 256 KB');
      const text=await file.text();
      if(!review.open||token!==readId)return;
      $('request').value=text;
      $('advanced').open=false;
      preview();
    }catch(err){if(token===readId)$('status').textContent=err.message;}
  };
  $('request').oninput=()=>{
    readId++;
    $('apply').disabled=true;
    $('changes').replaceChildren();
    $('effects').textContent='等待复核';
    $('status').className='';
    $('status').textContent='提案已修改，请重新预览。';
    original=false;view=null;render();
  };
  $('compare').onclick=()=>{original=!original;render();};
  $('inspect').onclick=preview;
  $('cancelReview').onclick=()=>review.close();
  $('apply').onclick=()=>{
    if(!view||$('apply').disabled)return;
    const result=reviewChanges(studio,request,true);
    review.close();
    refresh();
    notice('已采用 '+result.diff.length+' 项，跳过 '+result.conflicts.length+' 项');
  };
  return update;
}
