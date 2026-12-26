import {makeBlock} from './blocks.js';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID,createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sendFile } from '../render/stage-host.mjs';
import { updateJson } from '../project-store.mjs';
import { openProject } from './scene.js';
import { probeMedia } from '../media/inspect-media.mjs';
import { importMovie,prepareClip,verifyClip } from './footage.mjs';
import { prepareWindow,prepareReel,recoverSequence,verifySequence,traceFrame } from './sequence-media.mjs';
import { exportMovie } from './export.mjs';
import { reviewCut } from './cut-edit.mjs';
import {scanSelects} from './select-media.mjs';
import {dialogueMedia} from './dialogue-media.mjs';

import {importGlb,verifyModels,glbName} from './model-file.mjs';

const vendors=new Set(['build/three.module.js','build/three.core.js','examples/jsm/loaders/GLTFLoader.js',
  'examples/jsm/utils/BufferGeometryUtils.js','examples/jsm/utils/SkeletonUtils.js','examples/jsm/environments/RoomEnvironment.js']);
const map=fs.readFileSync(new URL('index.html',import.meta.url),'utf8').match(/<script type="importmap">(.+?)<\/script>/)[1];
const mapHash=createHash('sha256').update(map).digest('base64');
const assets = ['index.html','studio.css','studio.js','media-ui.js','scene.js','studio-controller.mjs','components.js','city.js','series-ui.js','proposals.js','sequence.js','sequence-ui.js','sequence-player.js'];
assets.push('tracking.js','track-marks.js','camera-ui.js','camera.js','regions.js','region-ui.js','region-tracker.js','typography.js','layout.js','layout-check.js','layout-ui.js','motion-author.js','author-ui.js','motion.js','motion-ui.js','motion-presets.js','cut-ui.js','model.js','model-stage.js','model-ui.js');
assets.push('selects.js','rough-cut.js','rough-ui.js','dialogue.js','dialogue-ui.js');
assets.push('delivery-ui.js','usage-ui.js','blocks.js','blocks-ui.js','timed-lines.mjs','recording.js','reel-ui.js','focus-ui.js','focus.js','creator.js','audio-mix.js','captions.js','caption-layout.js','caption-ui.js','caption-audio.js');
const blockFile=/^[a-f0-9-]{36}\.block\.json$/;
const projectFile = /^[a-f0-9-]{36}\.motion\.json$/;
const outputFile = /^[a-f0-9-]{36}\.mp4$/;

export async function startStudio(dir) {
  fs.mkdirSync(dir,{recursive:true});
  const root=fs.realpathSync(dir);
  const prefix='/'+randomUUID()+'/';
  let origin, rendering=false;
  const file=name=>{
    const target=path.join(root,name);
    if(fs.lstatSync(target,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('不支持链接');
    return target;
  };
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'sha256-"+mapHash+"'; connect-src 'self' blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    if ('http://'+req.headers.host!==origin || !req.url.startsWith(prefix) ||
        (req.headers.origin && req.headers.origin!==origin)) return res.writeHead(403).end();
    const name=req.url.slice(prefix.length)||'index.html';
    const json=data=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    try {
      if(req.method==='GET'){
        if(name.startsWith('three/')&&vendors.has(name.slice(6)))
          return sendFile(req,res,fileURLToPath(new URL('../../node_modules/'+name,import.meta.url)),false);
        if(name==='cvcap/media-proxy.js'||name==='cvcap/media-index.js'||name==='cvcap/timing.js')
          return sendFile(req,res,fileURLToPath(new URL('../../../../packages/cvcap/src/'+name.slice(6),import.meta.url)),false);
        if(glbName.test(name))return sendFile(req,res,file(name),false);
        if(assets.includes(name)) return sendFile(req,res,fileURLToPath(new URL(name,import.meta.url)),false);
        if(projectFile.test(name)||outputFile.test(name)) return sendFile(req,res,file(name),false);
        if(name==='blocks'){
          const rows=[];
          for(const f of fs.readdirSync(root).filter(f=>blockFile.test(f))){
            try{
              const entry=JSON.parse(fs.readFileSync(file(f),'utf8'));
              const {name,count,layers}=entry;
              rows.push({file:f,name,count,size:layers.length,models:layers.filter(o=>o.kind==='model').length,at:fs.statSync(file(f)).mtimeMs});
            }catch{/* A damaged local template does not affect other entries. */}
          }
          return json(rows.sort((a,b)=>b.at-a.at));
        }
        if(blockFile.test(name)){
          const block=JSON.parse(fs.readFileSync(file(name),'utf8'));
          verifyModels(root,{shots:[{objects:block.layers}]});
          return json(block);
        }
        if(name==='list'){
          const entries=[];
          for(const f of fs.readdirSync(root).filter(f=>projectFile.test(f))){
            try {
              const {timeline:t}=JSON.parse(fs.readFileSync(file(f),'utf8'));
              entries.push({file:f,name:t.name,modified:fs.statSync(file(f)).mtimeMs});
            } catch { /* Leave damaged projects untouched. */ }
          }
          return json(entries.sort((a,b)=>b.modified-a.modified));
        }
      }
      if(req.method==='POST'&&req.headers.origin===origin&&name==='model'&&req.headers['content-type']==='model/gltf-binary')
        return json(await importGlb(root,req));
      if(req.method==='POST'&&req.headers.origin===origin&&name==='import'&&req.headers['content-type']==='video/mp4')
        return json(await importMovie(req,file));
      if(req.method!=='POST'||req.headers.origin!==origin||req.headers['content-type']!=='application/json')
        return res.writeHead(403).end();
      const chunks=[];
      let size=0;
      for await(const chunk of req){
        if((size+=chunk.length)>8*1024*1024) throw new Error('工程超过 8 MB');
        chunks.push(chunk);
      }
      const {data,expected,instanceId,frame,proposal,quality}=JSON.parse(Buffer.concat(chunks));
      if(name==='usage'){
        if(typeof data?.id!=='string'||!/^[0-9a-f-]{36}$/.test(data.id))throw new Error('作品编号无效');
        const target=file(data.id+'.usage.json');
        if(!data.row)return json(fs.existsSync(target)?JSON.parse(fs.readFileSync(target,'utf8')):[]);
        const {model,input,output,cost,currency,outcome,revision,proposalBytes}=data.row;
        if(typeof model!=='string'||!model.trim()||model.length>60||!['CNY','USD'].includes(currency)||
          ![input,output,revision,proposalBytes].every(x=>Number.isSafeInteger(x)&&x>=0)||
          !Number.isFinite(cost)||cost<0||!['accepted','revision','failed'].includes(outcome))
          throw new Error('请填写模型名称、实际输入输出 token 和费用');
        const row={time:new Date().toISOString(),model,input,output,cost,currency,outcome,revision,proposalBytes};
        const saved=updateJson(target,entries=>[...(entries??[]),row]);
        return json(JSON.parse(saved));
      }
      if(name==='source' && outputFile.test(data?.source)){
        const {inventory,videoEndMs}=await probeMedia(file(data.source));
        return json({source:data.source,inventory,videoEndMs});
      }
      if(name==='reel'){
        const job=new AbortController();
        res.once('close',()=>{if(!res.writableEnded)job.abort();});
        return json(await prepareReel(root,data,()=>res.destroyed,job.signal));
      }
      if(name==='recover'&&projectFile.test(data.file)){
        const t=openProject(JSON.parse(fs.readFileSync(file(data.file),'utf8'))).getState().timeline;
        if(!t.sequence)throw new Error('仅多段工程可以重连');
        const upload=data.source&&outputFile.test(data.source)?
          {source:data.source,inventory:(await probeMedia(file(data.source))).inventory}:null;
        return json(await recoverSequence(root,t.sequence,upload));
      }
      if(name==='window')return json(await prepareWindow(root,data));
      if(name==='prepare')return json(await prepareClip(data,file));
      const studio=openProject(data);
      const doc=studio.serialize();
      const t=doc.timeline;
      verifyModels(root,t);
      if(name==='block'){
        const block=makeBlock(t,proposal.ids,proposal.name);
        const key=randomUUID()+'.block.json';
        fs.writeFileSync(file(key),JSON.stringify(block),{flag:'wx'});
        return json({key});
      }
      if(name==='selects')return json(await scanSelects(root,t.sequence));
      if(name==='dialogue')return json(await dialogueMedia(root,t.sequence,proposal));
      if(name==='review-cut'||name==='accept-cut'){
        const apply=name==='accept-cut',key=t.id+'.motion.json',target=file(key);
        const prior=fs.existsSync(target)?fs.readFileSync(target,'utf8'):null;
        const disk=prior===null?null:JSON.parse(prior);
        if((disk?.revision??null)!==expected||t.revision<(expected??0)||
          (disk&&t.revision===expected&&JSON.stringify(disk.timeline)!==JSON.stringify(t)))
          throw new Error('版本冲突，请重新打开作品');
        const {report,preview}=reviewCut(studio,proposal,apply);
        await verifySequence(root,t.sequence);
        if(!apply||!report.applied)return json({report,preview});
        const accepted=studio.serialize();
        if(Buffer.byteLength(JSON.stringify(accepted))>8*1024*1024)throw new Error('工程超过 8 MB');
        updateJson(target,()=>accepted,prior);
        return json({report,doc:accepted});
      }
      if(name==='trace')return json(await traceFrame(root,t,frame));
      if(t.sequence && name!=='export')await verifySequence(root,t.sequence);
      if(t.clip && name!=='export')await verifyClip(root,t.clip);
      if(name==='verify')return json({ok:true});
      if(name==='save'){
        const key=t.id+'.motion.json';
        updateJson(file(key),current=>{
          if((current?.revision??null)!==expected || t.revision<=(expected??0))
            throw new Error('版本冲突，请重新打开作品');
          return doc;
        });
        return json({key,revision:t.revision});
      }
      if(name==='export'){
        if(rendering) throw new Error('正在导出，请稍后重试');
        const key=randomUUID()+'.mp4';
        rendering=true;
        const stats={};
        try { await exportMovie(t,file(key),instanceId,stats,quality); } finally { rendering=false; }
        return json({key,stats});
      }
      res.writeHead(404).end();
    } catch(e) {
      res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:e.message}));
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  origin='http://127.0.0.1:'+server.address().port;
  return {url:origin+prefix, close:()=>new Promise(resolve=>server.close(resolve))};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const root=path.resolve(process.argv[2]||'output/studio');
  const {url}=await startStudio(root);
  console.log('ClickMotion  ·  '+url+'\n工程与成片  '+root+'\nCtrl+C 关闭工作台');
  if(process.platform==='win32'){
    const {execFile}=await import('node:child_process');
    execFile('explorer.exe',[url],{windowsHide:true},()=>{});
  }
}
