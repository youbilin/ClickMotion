import {focusFields,restrictObject,focusBrief} from './focus.js';
import {aspectOf} from './sequence.js';

const $=id=>document.getElementById(id);
export function setupFocus({get,stop,commit,save,notice}){
  const modal=$('focusDialog'),list=$('focusFields'),start=$('focusStart'),chip=$('focusChip');
  let id,rev,projectId;
  function show(selected){
    stop();
    const {scene,frame}=get(),a=scene.aiScope;
    const o=scene.shots[0].objects.find(v=>v.id===selected);
    id=selected;rev=scene.revision;projectId=scene.id;
    const mode=aspectOf(scene),same=a?.id===id&&a.aspect===mode;
    const fields=o&&!o.locked?focusFields(scene,o,mode,frame):[];
    $('focusLabelText').textContent=(o?.label||o?.codeKey||'当前对象')+'　·　'+(mode==='portrait'?'竖版':'横版');
    $('focusNote').textContent=fields.length?'保存后，Studio 的 AI 查询只返回勾选值。下载的 JSON 可直接改 patch 后导入复核。':'对象已锁定、移除或没有可用参数。';
    if(o?.kind==='model'&&fields.length){
      $('focusLabelText').textContent=o.model.materials[o.material].name+' · 第 '+frame+' 帧';
      $('focusNote').textContent='模型修改对两版生效。有镜头关键帧时修改该帧姿态。保存后 AI 只读取勾选的参数。';
    }
    list.replaceChildren(...fields.map(f=>{
      const row=document.createElement('label'),box=document.createElement('input'),value=document.createElement('span');
      box.type='checkbox';box.value=f.key;box.checked=same&&a.keys.includes(f.key);
      value.textContent=String(f.value);value.title=value.textContent;
      row.append(box,document.createTextNode(f.label),value);
      return row;
    }));
    $('focusClear').hidden=!a;
    const update=()=>{$('focusSave').disabled=!list.querySelector(':checked');};
    list.onchange=update;update();
    modal.showModal();
  }
  start.onclick=()=>show(get().o?.id);
  chip.onclick=()=>show(get().scene.aiScope.id);
  $('focusCancel').onclick=()=>modal.close();
  async function publish(clear){
    const {scene,frame}=get();
    if(scene.id!==projectId||scene.revision!==rev)return;
    const fields=[...list.querySelectorAll(':checked')].map(input=>input.value);
    try{
      if(clear)commit(next=>{delete next.aiScope;});
      else commit(next=>restrictObject(next,id,fields,frame));
      modal.close();
      await save();
      if(clear)return notice('已恢复工程级 AI 读取范围');
      const brief=focusBrief(get().scene);
      const a=document.createElement('a');
      a.download='clickmotion-focus-r'+brief.baseRevision+'.json';
      a.href='data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(brief));
      a.click();
      notice('已保存范围。改好 JSON 后从「修改提案」导入。');
    }catch(e){
      if(modal.open)$('focusNote').textContent=e.message;
      else notice(e.message);
    }
  }
  $('focusSave').onclick=()=>publish(false);
  $('focusClear').onclick=()=>publish(true);
  return (t,o)=>{
    start.hidden=!o||o.locked||!focusFields(t,o,aspectOf(t),0).length;
    chip.hidden=!t.aiScope;
    if(t.aiScope)chip.textContent='AI 限定 · '+t.aiScope.keys.length+' 项';
  };
}
