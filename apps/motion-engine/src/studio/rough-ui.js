import {candidates,ordered,suggest,proposedOrder} from './selects.js';
import {assemble,previewEdit} from './rough-cut.js';
import {duration} from './sequence.js';

const $=id=>document.getElementById(id);
const seconds=f=>(f/30).toFixed(2)+'s';
const tag=(name,text)=>{const el=document.createElement(name);el.textContent=text;return el;};

export function setupRough({api,button,player,stop,get,commit}){
  const modal=$('rough'),video=$('roughVideo'),track=$('roughSeek'),choices=$('roughChoices');
  let scene,draft,list,active,session=0,request,playing=false;
  function pause(){
    playing=false;
    cancelAnimationFrame(request);
    video.pause();
    $('roughPlay').textContent='▶ 试听';
  }
  function clock(f){
    track.value=f;
    $('roughTime').textContent='原片 '+seconds(active.asset.ref.startFrame+active.from+f)+' / '+
      seconds(active.asset.ref.startFrame+active.from+active.count);
  }
  function tick(){
    if(!playing)return;
    const f=Math.floor(video.currentTime*30)-active.from;
    if(f>=active.count||video.ended){
      pause();
      video.currentTime=(active.from+active.count-.8)/30;
      clock(active.count-1);
    }else{
      clock(Math.max(0,f));
      request=requestAnimationFrame(tick);
    }
  }
  track.oninput=()=>{
    pause();
    video.currentTime=(active.from+track.valueAsNumber+.2)/30;
    clock(track.valueAsNumber);
  };
  $('roughPlay').onclick=()=>{
    if(playing)return pause();
    if(track.valueAsNumber>=active.count-1)video.currentTime=(active.from+.2)/30;
    video.play().catch(e=>{if(e.name!=='AbortError'){pause();$('roughInfo').textContent='请检查预览解码和声音权限';}});
    playing=true;
    $('roughPlay').textContent='Ⅱ 暂停';
    request=requestAnimationFrame(tick);
  };
  video.onerror=()=>{pause();$('roughInfo').textContent='无法读取预览，请重新导入素材';};
  function select(c,scroll=false){
    pause();
    active=c;
    if(video.getAttribute('src')!==c.asset.media)video.src=c.asset.media;
    video.currentTime=(c.from+.2)/30;
    track.max=c.count-1;
    clock(0);
    render();
    if(scroll)choices.querySelector('[aria-pressed=true]').scrollIntoView({block:'nearest'});
  }
  function buildBin(){
    choices.replaceChildren();
    let previous;
    for(const c of list){
      if(previous!==c.asset){
        const label=tag('b',c.id[0]+'　'+c.asset.name);
        label.title=c.asset.name;
        choices.append(label);
        previous=c.asset;
      }
      const b=button('',()=>select(c));
      b.dataset.id=c.id;
      const start=c.asset.ref.startFrame+c.from;
      const cut=tag('span',seconds(start)+' – '+seconds(start+c.count));
      const line=tag('i',''),range=tag('i','');
      range.style.left=100*c.from/c.asset.ref.frameCount+'%';
      range.style.width=100*c.count/c.asset.ref.frameCount+'%';
      line.append(range);cut.append(line);
      b.append(tag('em',''),cut,tag('span',c.item.motion+'%'),
        tag('span',c.item.audio===null?'未选':c.item.audio+'%'));
      b.title=c.id+' · 原片第 '+start+' 至 '+(start+c.count-1)+' 帧';
      choices.append(b);
    }
  }
  const match=()=>draft.order.findIndex(id=>id[0]===active.id[0]);
  function render(){
    const {order}=draft;
    const picked=ordered(list,order);
    for(const [i,b] of [...choices.querySelectorAll('button')].entries()){
      const c=list[i],at=order.indexOf(c.id);
      b.setAttribute('aria-pressed',c===active);
      b.dataset.mark=c.item.mark??'';
      b.firstChild.textContent=c.item.mark==='star'?'★':c.item.mark==='skip'?'×':at>=0?at+1:'·';
      b.classList.toggle('chosen',at>=0);
    }
    const {id,item,asset}=active,here=order.indexOf(id);
    $('roughName').textContent=$('roughName').title=id+'　'+asset.name;
    $('roughStar').setAttribute('aria-pressed',item.mark==='star');
    $('roughStar').textContent=item.mark==='star'?'★ 已收藏':'☆ 收藏';
    $('roughSkip').textContent=item.mark==='skip'?'恢复':'拒绝';
    $('roughPick').textContent=here>=0?'移出粗剪':match()>=0?'替换此镜':'加入粗剪';
    $('roughPick').disabled=item.mark==='skip';
    $('roughEarlier').disabled=here<=0;
    $('roughLater').disabled=here<0||here===order.length-1;
    $('roughOrder').replaceChildren(...picked.map((c,i)=>{
      const b=button('',()=>select(c,true));
      b.dataset.id=c.id;
      b.setAttribute('aria-pressed',c===active);
      b.append(player.poster(c.asset,{from:c.from+Math.floor(c.count/2)}),
        tag('span',(i+1)+'　'+c.asset.name),tag('small',seconds(c.count)));
      return b;
    }));
    const frames=picked.reduce((n,c)=>n+c.count,0);
    $('roughLength').textContent=order.length+' 镜　'+seconds(frames);
    const note=$('roughNote');
    try{
      const preview=previewEdit(scene,draft);
      const removed=scene.sequence.clips.filter(c=>!preview.sequence.clips.some(p=>p.id===c.id)).length;
      const beds=preview.sequence.sounds.filter(a=>a.independent).length;
      note.textContent=seconds(duration(scene))+' → '+seconds(frames)+' · '+(preview.sequence.sounds.length-beds)+
        ' 段原声'+(beds?' · '+beds+' 段独立声音':'')+(removed?' · 移除 '+removed+' 镜':'');
      note.classList.remove('problem');
      $('roughApply').disabled=false;
    }catch(e){
      $('roughApply').disabled=true;
      note.classList.add('problem');
      note.textContent=e.message;
    }
  }
  $('roughPick').onclick=()=>{
    const i=match();
    if(i<0)draft.order.push(active.id);
    else if(draft.order[i]===active.id)draft.order.splice(i,1);
    else draft.order[i]=active.id;
    render();
  };
  for(const [id,mark] of [['roughStar','star'],['roughSkip','skip']])$(id).onclick=()=>{
    if(active.item.mark===mark)delete active.item.mark;
    else{
      active.item.mark=mark;
      if(mark==='skip')draft.order=draft.order.filter(id=>id!==active.id);
    }
    render();
  };
  for(const [id,d] of [['roughEarlier',-1],['roughLater',1]])$(id).onclick=()=>{
    const i=match();
    draft.order.splice(i,1);
    draft.order.splice(i+d,0,active.id);
    render();
  };
  $('roughSuggest').onclick=()=>{
    draft.order=suggest(list);
    select(list.find(c=>c.id===draft.order[0])??active,true);
  };
  $('roughShare').onchange=e=>draft.share=e.target.checked;
  function save(apply){
    pause();
    try{
      if(scene.id!==get().id||scene.revision!==get().revision)throw new Error('作品已变化，请重新选段');
      commit(t=>{
        if(apply)assemble(t,draft);
        else t.sequence.selects=structuredClone(draft);
      },apply);
      modal.close();
    }catch(e){$('roughNote').textContent=e.message;}
  }
  $('roughApply').onclick=()=>save(true);
  $('roughKeep').onclick=()=>save(false);
  $('roughClose').onclick=()=>modal.close();
  modal.onclose=()=>{
    if(modal.open)return;
    session++;
    pause();
    video.removeAttribute('src');video.load();
    choices.replaceChildren();$('roughOrder').replaceChildren();
    active=list=scene=draft=null;
  };
  async function scan(token,proposal){
    try{
      const groups=await api('selects',{data:scene});
      if(!modal.open||token!==session)return;
      const s=scene.sequence;
      list=candidates(s,groups);
      const order=proposal?proposedOrder(scene,proposal):s.selects?.order??suggest(list);
      draft={groups,order:[...order],share:!!s.selects?.share&&s.selects.groups.length===groups.length};
      $('roughShare').checked=draft.share;
      $('roughInfo').textContent=(proposal?'提案 · ':'')+groups.length+' 份素材，'+list.length+' 段候选。每份可选一段，试听使用原声。';
      $('roughBody').hidden=false;
      buildBin();
      select(list.find(c=>c.id===order[0])??list[0],true);
    }catch(e){
      if(token!==session)return;
      $('roughBody').hidden=true;
      $('roughInfo').textContent=({
        STALE_ASSEMBLY:'提案与当前作品或版本不符，请重新查询选段。',
        SELECTS_NOT_SHARED:'请先允许 AI 查询选段摘要并保存作品。',
        INVALID_ASSEMBLY:'提案只应包含作品编号、版本和候选顺序。'
      })[e.message]??e.message;
    }
  }
  function open(proposal){
    stop();
    scene=get();
    $('roughInfo').textContent='正在本机核对原片、分析画面与声音…';
    $('roughBody').hidden=true;
    modal.showModal();
    scan(++session,proposal);
  }
  $('roughOpen').onclick=()=>open();
  return open;
}
