import {captionAudio} from './caption-audio.js';
import {refineCaption,captionRows,putCaption,captionSrt,stamp,applyCaptions,reviewCaptions} from './captions.js';
import {captionLayout} from './caption-layout.js';
import {paint} from './scene.js';
import {asFormat} from './layout.js';
import {assetFor,dimensions,includesFrame,pictures,duration} from './sequence.js';

const $=id=>document.getElementById('cc'+id);
const node=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;return e;};
const when=ms=>stamp(ms).slice(3).replace(',','.');
const errors={STALE_REVISION:'工程版本已变化，请重新读取字幕',PROJECT_MISMATCH:'提案来自其他作品',
  CAPTION_NOT_SHARED:'提案包含未授权的字幕',CAPTIONS_NOT_SHARED:'请先选中要开放的成片字幕',
  INVALID_CAPTIONS:'请提交 1–6 句有效的字幕改字建议',CAPTION_UNCHANGED:'提案中有未改动的句子'};

export function setupCaptions({player,get,stop,commit,notice,ready}){
  const modal=document.getElementById('captions'),open=document.getElementById('captionOpen');
  const stage=$('Stage'),ctx=stage.getContext('2d'),video=document.createElement('video');
  const seek=$('Seek'),text=$('Text'),share=$('Share'),position=$('Position');
  video.muted=true;
  let source,draft,view,mode,rows,selected,proposal,diff,seconds,valid=true;
  const current=()=>rows[selected-1];
  const undo=[],redo=[];
  let typing=false;
  function error(msg){
    $('Note').textContent=msg;
    $('Note').classList.add('warning');
  }
  const deck=captionAudio({player,error,change,pauseVideo:()=>video.pause(),
    get:()=>({scene:draft,row:current(),review:!!proposal,valid}),
    seekTo:frame=>{seek.value=frame;scrub();}});
  const snapshot=()=>({track:structuredClone(draft.sequence.captions),selected,frame:+seek.value});
  function buttons(){
    $('Undo').disabled=!undo.length;
    $('Redo').disabled=!redo.length;
    $('Split').disabled=!valid;
    $('Join').disabled=!valid||selected===rows.length;
  }
  function remember(before,coalesce=false){
    if(!coalesce||!typing){
      undo.push(before);
      if(undo.length>60)undo.shift();
    }
    typing=coalesce;
    redo.length=0;buttons();
  }
  function restore(stack,other){
    if(proposal||!stack.length)return;
    other.push(snapshot());
    const {track,selected:id,frame}=stack.pop();
    draft.sequence.captions=track;
    $('Burn').checked=track.burn;
    valid=true;relist();choose(id,frame);
  }
  $('Undo').onclick=()=>restore(undo,redo);
  $('Redo').onclick=()=>restore(redo,undo);
  function paintVideo(){
    if(!modal.open||!view||video.readyState<1)return;
    if(video.seeking)return;
    if(Math.abs(video.currentTime-seconds)>(deck.active()?.09:.002)){video.currentTime=seconds;return;}
    if(deck.active()&&video.paused)video.play().catch(()=>{});
    if(video.seeking||video.readyState<2)return;
    paint(ctx,view,+seek.value,video);
    stage.style.visibility='visible';
  }
  video.onloadedmetadata=video.onseeked=video.onloadeddata=paintVideo;
  video.onerror=()=>{if(modal.open)$('Note').textContent='无法解码此片段';};
  function scrub(){
    const f=+seek.value,s=view.sequence;
    deck.marker();
    $('Clock').textContent=when(Math.round(f*1000/30))+' · '+f+' 帧';
    const c=pictures(s).find(c=>includesFrame(c,f)),media=assetFor(s,c).media;
    seconds=(c.from+f-c.at+.2)/30;
    if(!deck.active())stage.style.visibility='hidden';
    if(video.getAttribute('src')!==media)video.src=media;
    else paintVideo();
  }
  function refresh(){
    const r=current();
    view=asFormat(draft,mode);
    // The editor always shows a proof, even for a sidecar-only delivery.
    view.sequence.captions={...draft.sequence.captions,burn:true};
    const [w,h]=dimensions(view);
    if(stage.width!==w||stage.height!==h){stage.width=w;stage.height=h;}
    const plan=captionLayout(ctx,view),item=plan[selected-1];
    const warnings=plan.filter(p=>p.warnings.length);
    const cuts=rows.filter(v=>v.cutIn||v.cutOut);
    $('Summary').textContent=proposal?diff.length+' 句待确认':rows.length+' 句　·　'+cuts.length+' 处截断　·　'+warnings.length+' 处排版提醒';
    $('Wide').setAttribute('aria-pressed',mode==='landscape');
    $('Tall').setAttribute('aria-pressed',mode==='portrait');
    const list=$('List');
    for(const p of plan){
      const v=p.row,b=list.children[v.id-1];
      if(!b)continue;
      b.lastChild.textContent=v.text;
      b.setAttribute('aria-current',v.id===selected);
      b.classList.toggle('changed',!!diff?.some(d=>d.id===v.id));
      b.querySelector('em').textContent=[(v.cutIn||v.cutOut)&&'截断',p.warnings.length&&'排版',
        v.group!==undefined&&'精修',v.shared&&'AI',v.text!==v.original&&'改字'].filter(Boolean).join(' · ');
    }
    const before=diff?.find(v=>v.id===selected)?.from;
    $('Source').textContent=(before?'改前　':'原句　')+(before??r.original);
    $('Source').title=$('Source').textContent;
    $('Reset').textContent=r.group!==undefined?'还原整组':'还原本句';
    $('Reset').disabled=valid&&r.group===undefined&&!(r.text!==r.original||r.landscape||r.portrait||r.shared);
    $('Note').textContent=!valid?'请输入一行有效文字':item.warnings.length?'请复核遮挡或字号':(r.cutIn||r.cutOut)?
      '剪口截断了原句':item.type.lines.length+' 行 · '+item.type.size+' px';
    $('Note').classList.toggle('warning',!valid||item.warnings.length>0||r.cutIn||r.cutOut);
    $('Apply').disabled=$('Srt').disabled=!valid;
    buttons();
    position.value=r[mode]??'';
    scrub();
  }
  function relist(){
    rows=captionRows(draft.sequence);
    $('List').replaceChildren(...rows.map(r=>{
      const b=node('button',''),time=node('small',String(r.id).padStart(2,'0')+'　'+r.ms.map(when).join(' – '));
      time.append(node('em',''));
      b.append(time,node('span',r.text));b.onclick=()=>choose(r.id);
      return b;
    }));
  }
  function choose(id,frame){
    if(!valid){text.focus();return;}
    selected=id;typing=false;
    const r=current();
    deck.focus(frame);
    text.value=r.text;share.checked=r.shared;
    text.setSelectionRange(0,0);
    refresh();
    $('List').children[id-1].scrollIntoView({block:'nearest'});
  }
  function change(action,frame){
    if(proposal)return;
    if(!valid&&action.type!=='reset'){text.focus();return;}
    deck.stop();
    const before=snapshot();
    try{
      const id=refineCaption(draft.sequence,selected,action);
      remember(before);
      valid=true;relist();choose(id,frame);
    }catch(e){deck.focus(+seek.value);error(e.message);}
  }
  function edit(coalesce=false){
    if(proposal)return;
    deck.stop();
    const r=current();
    valid=!!text.value.trim()&&!/[\u0000-\u001f\u007f]/.test(text.value);
    if(valid){
      remember(snapshot(),coalesce);
      putCaption(draft.sequence,r,{...r,text:text.value,[mode]:position.value,shared:share.checked});
      rows=captionRows(draft.sequence);
    }
    refresh();
  }
  text.oninput=()=>{share.checked=false;edit(true);};
  text.onblur=()=>{typing=false;};
  position.onchange=share.onchange=()=>edit();
  $('Reset').onclick=()=>change({type:'reset'});
  $('Split').onclick=()=>{
    const r=current(),tick=+seek.value*1000;
    let index=text.selectionStart;
    if(!index||index===text.value.length){
      const letters=[...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(r.text)];
      const n=Math.round(letters.length*(tick-r.start)/(r.end-r.start));
      index=letters[Math.max(1,Math.min(letters.length-1,n))]?.index;
    }
    change({type:'split',index,tick});
  };
  $('Join').onclick=()=>change({type:'join'},+seek.value);
  modal.onkeydown=e=>{
    if(e.isComposing||e.target===text||e.target.tagName==='SELECT')return;
    let fn;
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z')fn=e.shiftKey?$('Redo').onclick:$('Undo').onclick;
    else if(e.ctrlKey||e.metaKey||e.altKey)return;
    else if(e.key===' '&&e.target.tagName!=='BUTTON'&&e.target.type!=='checkbox')fn=deck.play;
    else if(e.key.toLowerCase()==='i')fn=$('MarkIn').onclick;
    else if(e.key.toLowerCase()==='o')fn=$('MarkOut').onclick;
    else if(e.key==='ArrowUp'||e.key==='ArrowDown'){
      const id=selected+(e.key==='ArrowDown'?1:-1);
      if(rows[id-1])fn=()=>choose(id);
    }
    if(fn){e.preventDefault();fn();}
  };
  $('Wide').onclick=()=>{mode='landscape';refresh();};
  $('Tall').onclick=()=>{mode='portrait';refresh();};
  $('Burn').onchange=()=>{remember(snapshot());draft.sequence.captions.burn=$('Burn').checked;};
  $('Srt').onclick=()=>{
    const link=node('a','');
    link.download=draft.name+'.srt';
    link.href='data:text/plain;charset=utf-8,'+encodeURIComponent(captionSrt(draft.sequence));
    link.click();
  };
  $('Cancel').onclick=()=>modal.close();
  modal.onclose=()=>{
    if(modal.open)return;
    deck.close();undo.length=redo.length=0;
    view=draft=source=rows=proposal=diff=null;
    video.removeAttribute('src');video.load();
    $('List').replaceChildren();
  };
  $('Apply').onclick=()=>{
    try{
      if(source.id!==get().scene.id||source.revision!==get().scene.revision)throw new Error('工程已变化，请重新打开字幕轨');
      commit(next=>{
        if(proposal)applyCaptions(next,proposal);
        else next.sequence.captions=structuredClone(draft.sequence.captions);
      },+seek.value);
      modal.close();
    }catch(e){$('Note').textContent=errors[e.message]??e.message;}
  };
  function show(id,request){
    stop();
    if(!ready())throw new Error('请等待模型加载');
    source=get().scene;
    draft=structuredClone(source);mode=source.sequence.aspect;
    proposal=request;valid=true;diff=null;
    if(proposal){
      try{diff=reviewCaptions(source,request);applyCaptions(draft,request);}
      catch(e){throw new Error(errors[e.message]??e.message);}
      id=diff[0].id;
    }
    const track=draft.sequence.captions??={burn:true,edits:[]};
    rows=captionRows(draft.sequence);
    if(!rows.length)return notice('成片没有对应的字幕，请先在「对白剪辑」导入字幕并保留草稿');
    $('Burn').checked=track.burn;
    $('Reset').hidden=text.readOnly=share.disabled=position.disabled=$('Burn').disabled=!!proposal;
    $('History').hidden=!!proposal;
    $('Title').textContent=proposal?'复核改字':'对白精修';
    $('Apply').textContent=proposal?'采用 '+diff.length+' 句':'采用字幕轨';
    $('Tips').textContent=proposal?'采用后关闭改动句的 AI 授权':'拖动两侧校时，分句跟随播放线和文字光标';
    undo.length=redo.length=0;
    deck.init();relist();modal.showModal();
    choose(id??rows.find(r=>r.at+r.frames>get().frame)?.id??rows.at(-1).id);
  }
  open.onclick=()=>{try{show();}catch(e){notice(e.message);}};
  function timeline(scene){
    const s=scene.sequence;
    open.hidden=!s?.dialogue?.lines.length;
    if(!s?.captions)return;
    const lanes=[];
    for(const r of captionRows(s)){
      let lane=lanes.find(l=>l.end<=r.at);
      if(!lane){
        const track=node('div',''),strip=node('div','');
        strip.className='strip ccStrip';track.className='track';
        track.append(node('span','字幕 '+(lanes.length+1)+(s.captions.burn?'':' · SRT')),strip);
        document.getElementById('lanes').append(track);
        lane={strip};lanes.push(lane);
      }
      const b=node('button','');
      b.append(node('span',r.text));b.title=r.ms.map(when).join(' – ')+'　'+r.text;
      b.onclick=()=>{try{show(r.id);}catch(e){notice(e.message);}};
      b.style.left=100*r.at/duration(scene)+'%';b.style.width=100*r.frames/duration(scene)+'%';
      lane.end=r.at+r.frames;lane.strip.append(b);
    }
  }
  return {timeline,review:request=>show(null,request)};
}
