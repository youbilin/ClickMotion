import {causes} from './track-marks.js';
import {kinds} from './regions.js';
import {paint} from './scene.js';
import {aspectOf,duration,projectPoint,at} from './sequence.js';
import {formats,asFormat,hasText,roleOf,styleOf,safeArea,arrange,layoutProposal,placement,offsetAt} from './layout.js';
import {issues,checkFrame,inspectFrames} from './layout-check.js';

const $=id=>document.getElementById(id);
const names={landscape:'横版',portrait:'竖版'};
const proofs={landscape:'wide',portrait:'tall'};
const label=o=>o.label||o.text||o.motion||'模型';
const node=(tag,value)=>{const e=document.createElement(tag);e.textContent=value;return e;};
const context=document.createElement('canvas').getContext('2d');
const defaults=(t,o)=>({dx:0,dy:0,scale:100,role:roleOf(t,o),...styleOf(t,o)});

// Once a layout is active a drag offsets the whole path for just this
// format. Coordinates in the inspector retain the project's reference grid.
export function positionAt(t,o,f){
  const {x,y}=at(o,f),s=styleOf(t,o);
  if(!s)return {x,y};
  const shift=offsetAt(t,s,f);
  const [dx,dy]=projectPoint(t,shift.dx,shift.dy,true);
  return {x:x+dx,y:y+dy};
}
export function formatMove(t,o,f,x,y){
  const base=at(o,f),[dx,dy]=projectPoint(t,x-base.x,y-base.y);
  const style=styleOf(t,o),shift=offsetAt(t,style,f);
  return {layout:{...o.layout,[aspectOf(t)]:{...style,dx:dx-shift.dx+style.dx,dy:dy-shift.dy+style.dy,manual:true}}};
}

function guides(ctx,t,f){
  const safe=safeArea(t),sub=safeArea(t,true),{boxes,areas,results}=checkFrame(ctx,t,f);
  ctx.save();
  ctx.strokeStyle='#ffffffa1';ctx.lineWidth=2;ctx.setLineDash([10,8]);
  ctx.strokeRect(safe.left,safe.top,safe.right-safe.left,safe.bottom-safe.top);
  ctx.strokeStyle='#75ebc6';ctx.beginPath();
  ctx.moveTo(sub.left,sub.bottom);ctx.lineTo(sub.right,sub.bottom);ctx.stroke();
  ctx.setLineDash([]);ctx.strokeStyle='#ff9877';ctx.lineWidth=4;
  for(const {id,part,box} of boxes){
    if(results.some(r=>r.id===id&&r.part===part||r.other===id&&r.peer===part)){
      ctx.strokeRect(box.left,box.top,box.right-box.left,box.bottom-box.top);
    }
  }
  for(const {box,id,region} of areas){
    const warn=results.some(r=>r.region===region&&(r.other??r.id)===id);
    ctx.strokeStyle=warn?'#ff9877':'#64ddff';
    ctx.fillStyle=warn?'#ff98771c':'#64ddff16';
    ctx.lineWidth=3;
    ctx.fillRect(box.left,box.top,box.right-box.left,box.bottom-box.top);
    ctx.strokeRect(box.left,box.top,box.right-box.left,box.bottom-box.top);
  }
  ctx.restore();
}

export function setupLayout({get,modify,stop,seek,select,notice,ready}){
  const lab=$('layoutLab');
  let current,draft,after,originalFrame,token=0,selectedIssue,changed=0,reframed=0,preserveFrame=false;
  const view=()=>after?draft:current;
  function patch(change){
    const {scene,o}=get(),aspect=aspectOf(scene);
    modify(t=>{
      const layer=t.shots[0].objects.find(item=>item.id===o.id);
      if(layer.locked)throw new Error('请先解锁');
      const style=defaults(t,layer);
      if(!change){
        if(layer.layout){
          delete layer.layout[aspect];
          if(!Object.keys(layer.layout).length)delete layer.layout;
        }
        return;
      }
      const update={...style,...change};
      (layer.layout??={})[aspect]=update;
      if(!update.manual)arrange(context,t,aspect,o.id);
    });
  }
  $('formatRole').onchange=e=>patch(e.target.value?{role:e.target.value}:null);
  $('formatReset').onclick=()=>patch(null);
  $('formatPin').onclick=()=>patch({manual:!styleOf(get().scene,get().o)?.manual});
  $('formatScale').onchange=e=>patch({manual:true,scale:e.target.valueAsNumber});
  $('formatLines').onchange=e=>patch({lines:e.target.valueAsNumber});
  $('formatWidth').onchange=e=>patch({width:e.target.valueAsNumber});
  let pathOwner;
  const baseHelp=$('keyHelp').textContent;
  function pathHelp(){
    const enabled=$('editPath').checked;
    $('keyHelp').textContent=enabled?baseHelp:'勾选后拖动可修改原轨迹。两版的独立偏移会保留。';
    $('key').disabled=!enabled||get().o.locked;
  }
  $('editPath').onchange=pathHelp;
  function inspect(t,o){
    const owner=o&&styleOf(t,o)&&!o.locked?t.id+'/'+aspectOf(t)+'/'+o.id:null;
    if(owner!==pathOwner)$('editPath').checked=false;
    pathOwner=owner;
    $('editPathRow').hidden=!owner;
    $('keyHelp').textContent=baseHelp;
    $('layoutOpen').hidden=!!t.series;
    $('formatTools').hidden=!o||!!t.series||o.kind==='vector';
    if($('formatTools').hidden)return;
    const s=styleOf(t,o),aspect=aspectOf(t),text=hasText(t,o);
    $('formatLabel').textContent=names[aspect]+(s?.manual?' · 已固定':s?' · 自适应':' · 跟随原稿');
    $('formatReset').hidden=!s;
    $('roleRow').hidden=!text;
    $('formatRole').value=s?.role??'';
    $('lineTools').hidden=!s||o.kind!=='text';
    $('scaleRow').hidden=!s;
    $('formatWidth').value=s?.width??100;
    $('formatLines').value=s?.lines??(s?.role==='subtitle'?2:aspect==='portrait'?5:3);
    $('formatScale').value=+(s?.scale??100).toFixed(2);
    $('formatPin').textContent=s?.manual?'解除固定':'单独固定'+names[aspect];
    for(const e of $('formatTools').querySelectorAll('button,select,input'))e.disabled=!!o.locked;
    $('formatHint').textContent=s?'本版独立偏移，保留原关键帧。':'';
    if(owner)pathHelp();
  }
  function clock(t,o,f,image,playing){
    if(t.series||playing)return;
    const {results}=checkFrame(context,t,f);
    $('layoutCount').hidden=!results.length;
    $('layoutCount').textContent=results.length;
    $('layoutOpen').title=results.length?'本帧 · '+[...new Set(results.map(i=>issues[i.code]))].join('、'):'检查两种画幅的全部帧';
    if(o?.kind==='text'&&styleOf(t,o)){
      const type=placement(context,t,o,f).type;
      $('formatHint').textContent=type.lines.length+' 行 · 实际 '+(+type.size.toFixed(1))+' px · '+($('editPath').checked?'共享轨迹':'拖动只平移本版');
    }
    if(!lab.open)return;
    $('layoutClock').textContent=(f/30).toFixed(2)+' s';
    $('layoutTime').value=f;
    $('layoutFrame').textContent='第 '+f+' 帧';
    for(const format of formats){
      const ctx=$(proofs[format]+'Proof').getContext('2d'),doc=asFormat(view(),format);
      paint(ctx,doc,f,image);
      if($('layoutGuides').getAttribute('aria-pressed')==='true')guides(ctx,doc,f);
    }
  }
  function focus(issue,format){
    selectedIssue={...issue,format};
    $('layoutLocate').hidden=false;
    $('layoutLocate').textContent='定位到'+names[format]+'原稿 · 第 '+issue.at+' 帧';
    seek(issue.at);
  }
  function report({intervals,truncated,aspect}){
    const count=intervals.length+(truncated?'+':'');
    const status=$(proofs[aspect]+'Status');
    status.textContent=intervals.length?count+' 处待检查':'未发现问题';
    status.classList.toggle('warn',!!intervals.length);
    const list=$('layoutList'),title=node('div',names[aspect]);
    title.append(node('small',status.textContent));list.append(title);
    let cursor=0;
    const more=node('button','再显示 12 条');
    const entries=view().shots[0].objects;
    const name=id=>{
      const o=entries.find(v=>v.id===id);
      return o?label(o):'镜头 '+(view().sequence.clips.findIndex(c=>c.id===id)+1);
    };
    function page(){
      more.remove();
      for(const issue of intervals.slice(cursor,cursor+12)){
        const b=node('button',issues[issue.code]);
        const range=issue.at+(issue.count>1?'–'+(issue.at+issue.count-1):'');
        b.prepend(node('span',range));
        const message=name(issue.id)+(issue.part?' / '+issue.part:'')+(issue.other?' × '+name(issue.other):'')+
          (issue.region?' · '+kinds[issue.kind]+' '+issue.region:'')+(issue.reason?' · '+causes[issue.reason]:'');
        b.append(node('small',message));b.title=message;
        b.onclick=()=>{
          list.querySelector('[aria-pressed=true]')?.removeAttribute('aria-pressed');
          b.setAttribute('aria-pressed','true');focus(issue,aspect);
        };
        list.insertBefore(b,anchor);
      }
      cursor+=12;
      if(intervals.length>cursor)list.insertBefore(more,anchor);
    }
    const anchor=document.createComment(aspect);
    list.append(anchor);more.onclick=page;page();
  }

  function switchView(value){
    const job=++token;
    after=value;
    $('layoutBefore').setAttribute('aria-pressed',!after);
    $('layoutAfter').setAttribute('aria-pressed',after);
    $('layoutApply').disabled=true;
    $('layoutLocate').hidden=true;
    $('layoutList').replaceChildren();
    $('layoutSummary').textContent=changed||reframed?'建议调整 '+[changed&&changed+' 个图层',reframed&&reframed+' 个镜头的取景'].filter(Boolean).join('、')+'。保留手动固定和锁定项。':'没有可自动调整的项目。';
    $('layoutProgress').textContent='分析中';
    for(const id of ['wideStatus','tallStatus'])$(id).textContent='';
    seek(get().frame);
    const total=duration(current),tasks=formats.map(f=>inspectFrames(context,asFormat(view(),f)));
    let index=0;
    function step(){
      if(job!==token||!lab.open)return;
      const start=performance.now();
      do{
        const {done,value}=tasks[index].next();
        if(done){report(value);index++;}
        else $('layoutProgress').textContent=Math.floor(50*(index+value/total))+'%';
        if(index===tasks.length){
          $('layoutProgress').textContent=total+' 帧 × 2';
          $('layoutApply').disabled=!after||!changed&&!reframed;
          return;
        }
      }while(performance.now()-start<9);
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  $('layoutOpen').onclick=()=>{
    stop();
    if(!ready())return notice('请等待模型载入');
    current=get().scene;originalFrame=get().frame;preserveFrame=false;
    draft=layoutProposal(context,current);
    changed=draft.shots[0].objects.filter((o,i)=>JSON.stringify(o.layout)!==JSON.stringify(current.shots[0].objects[i].layout)).length;
    reframed=draft.sequence?.clips.filter((c,i)=>JSON.stringify(c.crop)!==JSON.stringify(current.sequence.clips[i].crop)).length??0;
    $('layoutTime').max=duration(current)-1;
    lab.showModal();
    switchView(false);
  };
  $('layoutBefore').onclick=()=>switchView(false);
  $('layoutAfter').onclick=()=>switchView(true);
  $('layoutTime').oninput=e=>seek(+e.target.value);
  $('layoutGuides').onclick=e=>{
    const b=e.currentTarget;
    b.setAttribute('aria-pressed',b.getAttribute('aria-pressed')!=='true');
    seek(get().frame);
  };
  $('layoutCancel').onclick=()=>lab.close();
  lab.onclose=()=>{
    if(lab.open)return;
    token++;
    if(!preserveFrame)seek(originalFrame);
    current=draft=selectedIssue=null;
  };
  $('layoutApply').onclick=()=>{
    if(get().scene.revision!==current.revision)return notice('作品已更新，请重新排版');
    const next=draft;
    preserveFrame=true;lab.close();
    modify(t=>Object.assign(t,next));
  };
  $('layoutLocate').onclick=()=>{
    const {format,at,id}=selectedIssue;
    preserveFrame=true;lab.close();
    $(format).click();select(id);seek(at);
  };
  return {clock,inspect};
}
