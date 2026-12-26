import {endOf,whole,targets,makeDraft,lengthOf,plan,quiet,splitLines} from './dialogue.js';
import {applyDialogue,dialogueCopy} from './rough-cut.js';

const $=id=>document.getElementById('dt'+id);
const secs=f=>(f/30).toFixed(2)+'s';
const element=(name,value='')=>{const e=document.createElement(name);e.textContent=value;return e;};

export function setupDialogue({api,button,stop,get,commit}){
  const modal=document.getElementById('dialogue'),video=$('Video'),seek=$('Seek');
  let scene,asset,draft,activity,version,index,token=0,frameId,playing=false,changes=false;
  const picks=()=>draft.versions[version];
  const current=()=>picks()[index];
  const origin=()=>asset.ref.startFrame;
  const frames=()=>asset.ref.frameCount;
  const stamp=f=>secs(origin()+f);
  const status=(text,error=false)=>{
    $('Status').textContent=text;
    $('Status').classList.toggle('problem',error);
  };
  const fail=e=>status(e.message,true);
  function pause(){
    playing=false;
    video.pause();
    cancelAnimationFrame(frameId);
    $('Play').textContent='▶ 播放此段';
  }
  function clock(f){
    seek.value=f;
    $('Clock').textContent=stamp(f)+' / '+stamp(frames());
  }
  function jump(f){
    pause();
    video.currentTime=(f+.15)/30;
    clock(f);
  }
  function preview(list){
    if(playing)return pause();
    let i=0;
    const id=token;
    function start(){
      jump(list[i].from);
      playing=true;
      $('Play').textContent='Ⅱ 暂停';
      video.play().catch(e=>{
        if(id!==token||e.name==='AbortError')return;
        pause();status('无法播放，请检查解码器或声音权限',true);
      });
      frameId=requestAnimationFrame(tick);
    }
    function tick(){
      if(!playing||id!==token)return;
      const f=Math.floor(video.currentTime*30);
      if(!video.seeking&&(f>=endOf(list[i])||video.ended)){
        if(++i<list.length)start();
        else jump(endOf(list.at(-1))-1);
        return;
      }
      clock(f);
      frameId=requestAnimationFrame(tick);
    }
    start();
  }
  function edge(f){
    pause();
    const from=Math.max(0,f-24);
    preview([{from,count:Math.min(frames(),f+24)-from}]);
  }
  $('Before').onclick=()=>edge(current().from);
  $('After').onclick=()=>edge(endOf(current()));
  $('Play').onclick=()=>preview([current()]);
  $('Listen').onclick=()=>preview([...picks()]);
  seek.oninput=()=>jump(seek.valueAsNumber);

  function waveform(){
    const bars=140,n=frames();
    $('Wave').replaceChildren(...Array.from({length:bars},(_,i)=>{
      const values=activity?.slice(Math.floor(n*i/bars),Math.ceil(n*(i+1)/bars));
      const b=element('span');
      b.style.height=(2+(values?24*values.reduce((x,y)=>x+y,0)/values.length:0))+'px';
      return b;
    }));
  }
  function transcript(){
    const rows=$('Lines');
    rows.replaceChildren();
    if(!draft.lines.length)rows.append(element('p','导入原片时间码的 SRT 或 VTT，点一行试听。没有字幕也可手填原片帧号剪辑。声音活动只用来估计停顿。'));
    for(const [i,l] of draft.lines.entries()){
      const row=element('div'),share=element('input');
      const listen=button('',()=>{pause();preview([l]);});
      listen.append(element('small',stamp(l.from)+' – '+stamp(endOf(l))),element('span',l.text));
      const add=button('＋',()=>append({from:l.from,count:l.count}));
      add.title='加入当前版本末尾';
      share.type='checkbox';
      share.checked=!!l.shared;
      share.setAttribute('aria-label','允许 AI 查询第 '+(i+1)+' 行');
      share.onchange=()=>{
        l.shared=share.checked;changes=true;
        status('已勾选 '+draft.lines.filter(v=>v.shared).length+' 行。留草稿或采用后保存生效，副本默认不共享。');
      };
      row.append(listen,add,share);rows.append(row);
    }
  }
  function render(){
    const list=picks(),p=current(),total=lengthOf(list),bad=splitLines(draft.lines,list);
    const lines=$('Lines').children;
    draft.lines.forEach((l,i)=>{
      lines[i].classList.toggle('active',l.from<endOf(p)&&endOf(l)>p.from);
      lines[i].classList.toggle('split',bad.includes(l));
    });
    for(const [i,id] of ['Short','Long'].entries())$(id).setAttribute('aria-pressed',version===i);
    $('Range').style.left=100*p.from/frames()+'%';
    $('Range').style.width=100*p.count/frames()+'%';
    $('From').value=origin()+p.from;
    $('End').value=origin()+endOf(p);
    $('Whole').disabled=!splitLines(draft.lines,[p]).length;
    $('Remove').disabled=list.length===1;
    $('Earlier').disabled=index===0;
    $('Later').disabled=index===list.length-1;
    $('Add').disabled=list.length>=12||total>=900;
    $('Length').textContent=list.length+' 镜 · '+secs(total);
    $('Count').textContent=draft.lines.length?'字幕 '+draft.lines.length+' 行':'手工选段';
    $('Picks').replaceChildren(...list.map((item,i)=>{
      const b=button((i+1)+'　'+secs(item.count),()=>choose(i));
      b.append(element('small',stamp(item.from)+' – '+stamp(endOf(item))));
      b.setAttribute('aria-pressed',index===i);
      return b;
    }));
    const noisy=list.filter(c=>quiet(activity,c.from)===false||quiet(activity,endOf(c))===false);
    const diff=total-targets[version];
    const note=[draft.lines.length?'截断 '+bad.length+' 行':'无字幕 · 请手工检查剪口',
      activity?'邻近有声 '+noisy.length+' 段':'静音素材',
      diff?(diff<0?'短于':'长于')+'目标 '+secs(Math.abs(diff)):'时长达标'];
    $('Note').textContent=note.join('　·　');
    $('Note').classList.toggle('problem',!!bad.length||!!noisy.length);
    const beds=scene.sequence.sounds.filter(c=>c.independent);
    $('BedLabel').hidden=!beds.some(c=>c.at+c.count>total);
    try{
      const next=dialogueCopy(scene,draft,version,$('Bed').checked).getState().timeline;
      const sync=next.sequence.sounds.length-beds.length;
      $('Hint').textContent='整条时间线将替换为 '+list.length+' 镜 · '+sync+' 段原声 · '+beds.length+' 段独立声音';
      $('Hint').classList.remove('problem');
      $('Apply').disabled=$('Copy').disabled=false;
    }catch(e){
      $('Hint').textContent=e.message;
      $('Hint').classList.add('problem');
      $('Apply').disabled=$('Copy').disabled=true;
    }
  }
  function choose(i){
    index=i;render();jump(current().from);
    $('Picks').children[i].scrollIntoView({block:'nearest',inline:'nearest'});
    $('Lines').querySelector('.active')?.scrollIntoView({block:'nearest'});
  }
  function update(list,i){
    if(list.length>12||lengthOf(list)>900){
      render();status('每版最多 12 镜、30 秒，请先缩短或移除一段。',true);return;
    }
    draft.versions[version]=list;
    changes=true;
    choose(i);
    status('试听使用原片。听入点或出点可检查剪口前后各 0.8 秒，混音请在主时间线检查。');
  }
  function replace(p){
    if(!Number.isInteger(p.from)||!Number.isInteger(p.count)||p.from<0||p.count<1||endOf(p)>frames()){
      render();status('请填写原片范围内的整数帧，出帧不含在内。',true);return;
    }
    update(picks().map((v,i)=>i===index?p:v),index);
  }
  function append(p){update([...picks(),p],picks().length);}
  $('Add').onclick=()=>{
    const from=seek.valueAsNumber;
    append({from,count:Math.min(90,frames()-from,900-lengthOf(picks()))});
  };
  $('Remove').onclick=()=>update(picks().filter((_,i)=>i!==index),Math.max(0,index-1));
  for(const [id,delta] of [['Earlier',-1],['Later',1]])$(id).onclick=()=>{
    const list=[...picks()];
    list.splice(index,1);
    list.splice(index+delta,0,current());
    update(list,index+delta);
  };
  $('From').onchange=$('End').onchange=()=>{
    const start=$('From').valueAsNumber;
    replace({from:start-origin(),count:$('End').valueAsNumber-start});
  };
  $('Whole').onclick=()=>{
    try{replace(whole(current(),draft.lines));}catch(e){fail(e);}
  };
  $('Bed').onchange=render;
  for(const [i,id] of ['Short','Long'].entries())$(id).onclick=()=>{
    version=i;$('Bed').checked=false;choose(0);
  };
  $('Reset').onclick=()=>{
    if(confirm('用新的建议替换当前版本的剪口？'))update(plan(frames(),draft.lines,activity,targets[version]),0);
  };
  function ensureCurrent(){
    if(scene.id!==get().id||scene.revision!==get().revision)throw new Error('作品已变化，请重新打开对白剪辑');
  }
  function save(apply){
    pause();
    try{
      ensureCurrent();
      commit(t=>{
        if(apply)applyDialogue(t,draft,version,$('Bed').checked);
        else t.sequence.dialogue=structuredClone(draft);
      },apply);
      modal.close();
    }catch(e){fail(e);}
  }
  $('Apply').onclick=()=>save(true);
  $('Keep').onclick=()=>save(false);
  $('Copy').onclick=async()=>{
    pause();
    const id=token;
    try{
      ensureCurrent();
      const doc=dialogueCopy(scene,draft,version,$('Bed').checked).serialize();
      $('Copy').disabled=true;
      status('正在保存本地副本…');
      await api('save',{data:doc,expected:null});
      if(token===id)status('已另存「'+doc.timeline.name+'」。关闭后从「打开」进入，当前工程未改动。');
    }catch(e){if(id===token)fail(e);}
    finally{if(id===token)render();}
  };
  function display(){
    const last=origin()+frames();
    $('From').min=origin();$('From').max=last-1;
    $('End').min=origin()+1;$('End').max=last;
    $('Bed').checked=false;
    $('Clear').hidden=!draft.lines.length;
    $('Body').hidden=false;
    seek.max=frames()-1;
    if(video.getAttribute('src')!==asset.media)video.src=asset.media;
    waveform();transcript();choose(0);
    status('原片 '+origin()+' – '+last+' 帧 · 30 fps　留草稿或采用后，可从「成片字幕」编辑和导出。');
  }
  async function load(a,file){
    pause();
    const id=++token;
    $('Body').hidden=$('Clear').hidden=true;
    $('Import').disabled=true;
    status('正在本机检查原片与声音停顿…');
    try{
      if(file&&file.size>524288)throw new Error('请用 UTF-8 字幕，最多 512 KB');
      const text=file?await file.text():undefined;
      if(token!==id)return;
      const data=await api('dialogue',{data:scene,proposal:{asset:a.id,text}});
      if(token!==id||!modal.open)return;
      asset=a;activity=data.activity;
      const saved=scene.sequence.dialogue;
      draft=!file&&!saved?.sourceWide&&saved?.asset===a.id?structuredClone(saved):makeDraft(a,data.lines??[],activity,data.durationMs);
      changes=!!file;
      display();
    }catch(e){
      if(token!==id)return;
      if(draft){$('Asset').value=asset.id;display();}
      fail(e);
    }finally{if(token===id)$('Import').disabled=!draft;}
  }
  $('Asset').onchange=e=>{
    if((changes||draft?.lines.length)&&!confirm('每个工程保留一组对白草稿。切换会放弃弹窗改动，留草稿或采用会替换原字幕和授权。继续吗？')){e.target.value=asset.id;return;}
    load(scene.sequence.assets.find(a=>a.id===e.target.value));
  };
  $('Import').onclick=()=>$('File').click();
  $('File').onchange=e=>{
    const file=e.target.files[0];e.target.value='';
    if(file&&(!changes&&!draft.lines.length||confirm('导入会重新建议两版剪口并清除旧的字幕授权，继续吗？')))load(asset,file);
  };
  $('Clear').onclick=()=>{
    if(!confirm('移除本次草稿中的字幕和授权？剪口将保留。'))return;
    draft.lines=[];changes=true;display();
  };
  $('Close').onclick=()=>modal.close();
  modal.onclose=()=>{
    if(modal.open)return;
    token++;pause();video.removeAttribute('src');video.load();
    $('Lines').replaceChildren();$('Picks').replaceChildren();
    scene=asset=draft=activity=null;
  };
  document.getElementById('dialogueOpen').onclick=()=>{
    stop();scene=get();version=0;changes=false;
    const s=scene.sequence;
    if(s.dialogue?.sourceWide){
      modal.close();
      document.getElementById('captionOpen').click();
      return;
    }
    const id=s.dialogue?.asset??s.clips.find(c=>c.id===s.focus)?.asset??s.clips[0].asset;
    $('Asset').replaceChildren(...s.assets.map(a=>new Option(a.name,a.id,false,a.id===id)));
    modal.showModal();load(s.assets.find(a=>a.id===id));
  };
}
