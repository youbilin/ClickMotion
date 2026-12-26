import {insertBlock,linkBlock,repositionBlock} from './blocks.js';
import {duration} from './sequence.js';
const $=id=>document.getElementById(id);

export function setupBlocks({get,api,stop,commit,button}){
  const dialog=$('blocksDialog'),list=$('blockList'),message=$('blockMessage');
  let ids,current,serial=0;
  const run=fn=>async()=>{
    const n=serial;
    try{
      if(get().scene.revision!==current.revision||get().scene.id!==current.id)throw new Error('请重新打开组合库');
      await fn(n);
    }catch(e){if(n===serial)message.textContent=e.message;}
  };
  function apply(transform){
    commit(transform);
    dialog.close();
  }
  const name=()=>$('blockName').value.trim();
  const start=()=>$('blockStart').valueAsNumber;
  async function library(n){
    const entries=await api('blocks');
    if(n!==serial||!dialog.open)return;
    list.replaceChildren(...entries.map(row=>{
      const insert=button('',run(async token=>{
        const data=await api(row.file);
        if(serial!==token||!dialog.open)return;
        const count=$('blockDuration').value?$('blockDuration').valueAsNumber:row.count;
        const at=start();
        apply(t=>insertBlock(t,data,{at,count}));
      }));
      const title=document.createElement('b'),info=document.createElement('small');
      title.textContent=row.name;
      info.textContent=row.size+' 层  ·  '+(row.count/30).toFixed(2)+' s'+(row.models?'  ·  GLB × '+row.models:'');
      insert.append(title,info,'＋');
      return insert;
    }));
    if(!entries.length)list.textContent='还没有组合。按住 Shift 选中多个图层，存入后可跨工程使用。';
  }
  $('blocksOpen').onclick=async()=>{
    stop();
    const {scene,items,frame}=get(),n=++serial;
    current=scene;ids=items.map(o=>o.id);
    $('blockSelection').hidden=!ids.length;
    $('blockSummary').textContent='当前选择 · '+ids.length+' 层';
    $('blockName').value=items[0]?.block?.name||items[0]?.label||'我的组合';
    $('blockX').value=$('blockY').value=0;
    $('blockLink').disabled=ids.length<2;
    $('blockUnlink').disabled=!items.some(o=>o.block);
    $('blockStart').max=duration(scene)-1;
    $('blockStart').value=frame;
    $('blockDuration').value='';
    message.textContent='保留两版构图、材质和镜头。插入时按比例调整图层时间与关键帧。';
    list.replaceChildren();dialog.showModal();
    try{await library(n);}catch(e){if(serial===n)message.textContent=e.message;}
  };
  $('blocksClose').onclick=()=>dialog.close();
  dialog.onclose=()=>++serial;
  $('blockLink').onclick=run(()=>apply(t=>linkBlock(t,ids,name())));
  $('blockUnlink').onclick=run(()=>apply(t=>{
    for(const o of t.shots[0].objects)if(ids.includes(o.id)){
      if(o.locked)throw new Error('请先解锁图层');
      delete o.block;
    }
  }));
  $('blockMove').onclick=run(()=>apply(t=>repositionBlock(t,ids,{
    x:$('blockX').valueAsNumber,y:$('blockY').valueAsNumber
  })));
  $('blockSave').onclick=run(async n=>{
    await api('block',{data:current,proposal:{ids,name:name()}});
    if(n!==serial)return;
    message.textContent='已保存到本机。原工程的图层仍可编辑。';
    await library(n);
  });
}
