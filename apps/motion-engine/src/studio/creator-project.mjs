import {makeBlock,insertBlock,linkBlock,repositionBlock} from './blocks.js';
export {makeBlock,insertBlock,linkBlock,repositionBlock};
import fs from 'node:fs';
import {resolve,dirname,join,basename} from 'node:path';
import {updateJson} from '../project-store.mjs';
import {openProject,project} from './scene.js';
import {writeComponent,writeModel,writeTitle} from './creator.js';
import {installMotion} from './motion.js';
import {duration,appendReel} from './sequence.js';
import {randomUUID} from 'node:crypto';
import {probeMedia} from '../media/inspect-media.mjs';
import {prepareReel} from './sequence-media.mjs';
import {importGlb,verifyModels} from './model-file.mjs';

export async function studioModel(source,dir='output/studio'){
  fs.mkdirSync(dir,{recursive:true});
  return importGlb(dir,fs.createReadStream(source));
}

// Prepare local sources once, before entering the synchronous transaction.
// Ranges use the same half-open 30 fps grid as Studio's timeline.
export async function studioFootage(path,{dir='output/studio',ranges,audioStream,subtitles,recording,handles=30,name}={}){
  if(!fs.statSync(path).isFile()||fs.statSync(path).size>2**31)throw new Error('请选择 2 GB 以内的 MP4');
  fs.mkdirSync(dir,{recursive:true});
  const source=randomUUID()+'.mp4',target=join(dir,source);
  await fs.promises.copyFile(path,target,fs.constants.COPYFILE_EXCL);
  try{
    const {digest,inventory}=await probeMedia(target);
    const audio=inventory.streams.filter(s=>s.kind==='audio');
    if(audioStream===undefined&&audio.length>1)throw new Error('请指定 audioStream 流号或 mute');
    return await prepareReel(dir,{source,assetDigest:digest,ranges,handles,subtitles,recording,
      name:name||basename(path),audioStream:audioStream??audio[0]?.streamIndex??'mute'});
  }catch(e){
    fs.rmSync(target,{force:true});throw e;
  }
}

// Local authoring API. No script is embedded in the saved project.
// Publish the whole transaction once, under the same lock as Studio.
export function composeStudio({file,dir='output/studio',name='我的新作',revision,frames}={},compose){
  const prior=file?fs.readFileSync(file,'utf8'):null;
  const t=prior?JSON.parse(prior):{...project(),name,...(frames!==undefined?{canvasFrames:frames}:{})};
  const studio=openProject(t),before=studio.getState().timeline;
  if(before.series)throw new Error('请选用单画布或多段工程');
  if(revision!==undefined&&revision!==before.revision)throw new Error('REVISION_CONFLICT');
  const path=resolve(file??join(dir,before.id+'.motion.json'));
  if(basename(path)!==before.id+'.motion.json')throw new Error('请使用工程编号命名的源文件');
  const ids={};
  studio.change(next=>{
    const attach=(key,id)=>{ids[key]=id;return id;};
    const result=compose({
      get frames(){return duration(next);},
      append:reel=>{
        if(next.clip)throw new Error('请使用空白或多段工程');
        return appendReel(next,reel);
      },
      install:d=>{
        const current=next.motions?.find(item=>item.id===d.id);
        if(current&&JSON.stringify(d)===JSON.stringify(current))return 0;
        return installMotion(next,d);
      },
      group:(name,members)=>{
        const layers=members.map(key=>next.shots[0].objects.find(o=>o.codeKey===key));
        if(layers.some(o=>!o))throw new Error('组合中存在未知实例');
        if(layers[0]?.block&&layers.every(o=>o.block?.id===layers[0].block.id))return layers[0].block.id;
        return linkBlock(next,layers.map(o=>o.id),name);
      },
      insert:(block,options)=>insertBlock(next,block,options),
      model:(key,asset,values,init)=>attach(key,writeModel(next,key,asset,values,init)),
      component:(key,motion,values,init)=>attach(key,writeComponent(next,key,motion,values,init)),
      title:(key,values,init)=>attach(key,writeTitle(next,key,values,init))
    });
    if(result?.then)throw new Error('请先完成异步读取，再同步编排对象');
  });
  const doc=studio.serialize();
  verifyModels(dirname(path),doc.timeline);
  const changed=!prior||JSON.stringify({...doc.timeline,revision:before.revision})!==JSON.stringify(before);
  if(changed){
    if(Buffer.byteLength(JSON.stringify(doc))>8*1024*1024)throw new Error('工程超过 8 MB');
    updateJson(path,()=>doc,prior);
  }
  return {file:path,projectId:before.id,revision:changed?doc.revision:before.revision,changed,ids};
}
