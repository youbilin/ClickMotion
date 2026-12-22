import {launchBrowser} from '../render/browser.mjs';
import {startStageHost} from '../render/stage-host.mjs';
import {identifyParts} from './motion-author.js';
import {formats} from './layout.js';
import {duration} from './sequence.js';

// Use the same Chromium metrics as the exported file. No footage, model,
// project scripts, media mounts or history are needed for layout inspection.
export async function withLayoutPage(fn){
  const host=await startStageHost();
  let browser;
  try{
    browser=await launchBrowser({headlessShell:true}).catch(()=>launchBrowser());
    const page=await browser.newPage();
    await page.goto(host.baseUrl+'/apps/motion-engine/src/studio/frame.html');
    return await fn(page);
  }finally{
    try{await browser?.close();}finally{await host.close();}
  }
}

export async function readLayout(t,{objectId,aspect,offset=0}={}){
  if(t.series)return {ok:false,error:'SERIES_UNSUPPORTED'};
  if(!Number.isSafeInteger(offset)||offset<0)return {ok:false,error:'INVALID_OFFSET'};
  if(aspect!==undefined&&!formats.includes(aspect))return {ok:false,error:'INVALID_ASPECT'};
  const objects=t.shots[0].objects;
  if(objectId!==undefined&&!objects.some(o=>o.id===objectId)&&!t.sequence?.clips.some(c=>c.id===objectId))return {ok:false,error:'OBJECT_NOT_FOUND'};
  const modes=aspect?[aspect]:formats;
  const scene={...t,motions:t.motions?.map(identifyParts)};
  const report=await withLayoutPage(page=>page.evaluate(async({scene,modes,objectId,offset})=>{
    const {asFormat}=await import('./layout.js');
    const {inspectLayout}=await import('./layout-check.js');
    const ctx=document.createElement('canvas').getContext('2d');
    let truncated=false;
    const found=modes.flatMap(aspect=>{
      const result=inspectLayout(ctx,asFormat(scene,aspect));
      truncated||=result.truncated;
      return result.intervals.filter(i=>!objectId||i.id===objectId||i.other===objectId).map(i=>({aspect,...i}));
    });
    return {total:found.length,truncated,issues:found.slice(offset,offset+6),nextOffset:offset+6<found.length?offset+6:null};
  },{scene,modes,objectId,offset}));
  return {ok:true,projectId:t.id,baseRevision:t.revision,fps:30,frames:duration(t),formats:modes,...report};
}
