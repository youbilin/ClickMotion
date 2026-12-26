const $=id=>document.getElementById(id);
const measure=s=>new TextEncoder().encode(s).byteLength;
// Human-entered receipts stay separate from the AI-readable project.
export function setupUsage(api){
  let owner,records=[],generation=0;
  function render(){
    const lines=[];
    for(const unit of ['CNY','USD']){
      const rows=records.filter(v=>v.currency===unit);
      if(!rows.length)continue;
      const accepted=rows.filter(v=>v.outcome==='accepted').length;
      const sum=key=>rows.reduce((n,v)=>n+v[key],0);
      const cost=sum('cost');
      lines.push(rows.length+' 次 · '+accepted+' 次通过 · '+sum('input')+' 输入 / '+sum('output')+
        ' 输出 token · 共 '+cost.toFixed(4)+' '+unit+(accepted?' · 每次通过 '+(cost/accepted).toFixed(4)+' '+unit:''));
    }
    $('costStats').textContent=lines.join(' ／ ')||'暂无记录。按模型账单填写，包含失败或返工的调用。';
    $('costDownload').disabled=!records.length;
  }
  $('costDownload').onclick=()=>{
    const a=document.createElement('a');
    a.download='usage-'+owner.id+'.json';
    a.href=URL.createObjectURL(new Blob([JSON.stringify(records,null,2)],{type:'application/json'}));
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
  };
  $('costAdd').onclick=async()=>{
    const n=generation;
    $('costAdd').disabled=true;
    try{
      const row={model:$('costModel').value.trim(),input:$('costIn').valueAsNumber,
        output:$('costOut').valueAsNumber,cost:$('costTotal').valueAsNumber,currency:$('costUnit').value,
        outcome:$('costDecision').value,revision:owner.revision,proposalBytes:measure($('request').value)};
      const items=await api('usage',{data:{id:owner.id,row}});
      if(generation!==n)return;
      records=items;
      for(const id of ['costIn','costOut','costTotal'])$(id).value='';
      render();
    }catch(e){$('costStats').textContent=e.message;}
    finally{$('costAdd').disabled=false;}
  };
  return async t=>{
    const n=++generation;
    records=[];owner=t;
    $('costPanel').open=false;
    $('costHint').textContent='输入与输出按实际 token 填写。费用单独记录，不自动采用提案。';
    for(const id of ['costIn','costOut','costTotal'])$(id).value='';
    render();
    try{
      const items=await api('usage',{data:{id:t.id}});
      if(n===generation){records=items;render();}
    }catch(e){if(n===generation)$('costStats').textContent=e.message;}
  };
}
