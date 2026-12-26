import {validateBlocks} from './blocks.js';
import { createStudioController } from './studio-controller.mjs';

import {validateSeries, visible} from './components.js';

import {validateSequence,duration,dimensions,includesFrame} from './sequence.js';
import {clipAt,frameView} from './regions.js';

import {drawType} from './typography.js';
import {drawCaptions} from './caption-layout.js';
import {validateLayout,placement} from './layout.js';
import {forFormat,validateMotions,definition,drawMotion,textShadow} from './motion.js';
import {modelLayers,validateModel,viewAt} from './model.js';

let stage;
export async function prepareModels(scene,base=''){
  const models=new Map(modelLayers(scene).map(({model})=>[model.digest,model]));
  if(!models.size){stage?.dispose();stage=null;return;}
  if(!stage){
    const module=await import('./model-stage.js').catch(()=>{throw new Error('请在 motion-engine 安装可选的 three 依赖');});
    stage=module.stage();
  }
  await stage.sync(models,base);
}

export const frames = 180, fps = 30, width = 1280, height = 720;
const id = () => crypto.randomUUID();
export function layer(kind, props = {}) {
  return { id:id(), kind, x:640, y:360, keys:[], size:96,
    ...(kind === 'text' ? { text:'新建标题', color:'#ffffff' } : { color:'#8c83ff' }), ...props };
}

export function motionLayer(scene,id,props={}) {
  return layer('component',{size:100,params:{},span:{at:0,count:duration(scene)},...props,motion:id});
}

export function project(example = false) {
  const objects = example ? [
    layer('circle',{color:'#aca4ff',size:216,keys:[{frame:0,x:252,y:360},{frame:150,x:1028,y:360}]}),
    layer('circle',{color:'#24214d',size:160,keys:[{frame:0,x:218,y:360},{frame:150,x:1062,y:360}]}),
    layer('text',{text:'Orbit',size:164}),
    layer('text',{text:'动 态 习 作    /    0 1',size:25, y:505, color:'#d6d4ff'}),
  ] : [];
  return { schema:'clickmotion.project/1', id:id(), revision:1, name:example?'轨道练习':'未命名作品',
    background:example?'#24214d':'#252731', shots:[{id:'main',objects}] };
}

export function validateScene(t) {
  const check = (ok, msg) => { if (!ok) throw new Error('工程数据无效 · '+msg); };
  const color = v => typeof v==='string' && /^#[0-9a-f]{6}$/i.test(v);
  const pos = o => [o.x,o.y].every(v => Number.isFinite(v) && Math.abs(v)<=4096);
  check(t.schema==='clickmotion.project/1' && /^[\da-f-]{36}$/.test(t.id) &&
    Number.isSafeInteger(t.revision) && t.revision>0 && typeof t.name==='string' &&
    t.name.trim() && t.name.length<=80 && color(t.background),'作品');
  check(t.canvasFrames===undefined||(!t.series&&!t.sequence&&Number.isInteger(t.canvasFrames)&&
    t.canvasFrames>=1&&t.canvasFrames<=5400),'画布长度应在 1–5400 帧内');
  validateSequence(t);
  const frames=duration(t);
  if(t.clip!=null){
    const c=t.clip;
    check([c.source,c.media].every(k=>typeof k==='string'&&/^[0-9a-f-]{36}\.mp4$/.test(k)) &&
      [c.digest,c.videoSha256].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)) &&
      [c.atFrame,c.nbFrames,c.startMs,c.endMs,c.videoStream].every(n=>Number.isSafeInteger(n)&&n>=0) &&
      c.endMs>c.startMs && c.nbFrames>0 && c.atFrame+c.nbFrames<=frames &&
      typeof c.hasAudio==='boolean' && (c.hasAudio?Number.isSafeInteger(c.audioStream):c.audioStream==='mute'),'视频');
  }
  const objects=t.shots[0].objects;
  check(t.shots.length===1 && t.shots[0].id==='main' && Array.isArray(objects) &&
    objects.length<=100 && new Set(objects.map(o=>o.id)).size===objects.length,'图层');
  check(modelLayers(t).length<=4,'最多放入 4 个模型图层');
  for(const o of objects) {
    check(o.locked===undefined||typeof o.locked==='boolean','锁定状态');
    check(o.label===undefined || (typeof o.label==='string' && o.label.length<=48),'图层名称');
    check(/^[\da-f-]{36}$/.test(o.id) && pos(o) && color(o.color) &&
      Number.isFinite(o.size) && o.size>=4 && o.size<=720,'位置或尺寸');
    if(o.span!=null)check((!t.series||o.kind==='component') && [o.span.at,o.span.count].every(Number.isInteger) &&
      o.span.at>=0 && o.span.count>=1 && o.span.at+o.span.count<=frames,'图层时间超出成片');
    if(o.entrance!=null)check(Number.isInteger(o.entrance)&&o.entrance>0&&o.entrance<frames,'入场时长');
    if(o.kind==='vector'){
      check(Array.isArray(o.paths) && o.paths.length<=120 && o.paths.every(p=>
        typeof p.d==='string' && p.d.length<=8192 && /^[MmLlHVhvSsQqCcTtAaZz0-9eE., +-]+$/.test(p.d) &&
        (!p.fill || color(p.fill)) && (!p.stroke || (Number.isFinite(p.stroke)&&p.stroke>0&&p.stroke<100)) &&
        (p.opacity==null || (p.opacity>=0 && p.opacity<=1))), '矢量图形');
    }
    if(o.kind==='model'){
      check(!t.series,'系列片头暂不支持模型');
      validateModel(o,frames);
    }
    check(o.kind==='component'||o.kind==='model' || o.kind==='vector' || o.kind==='circle' || (o.kind==='text' && typeof o.text==='string' && o.text.length<=256),'类型或文字');
    check(Array.isArray(o.keys) && o.keys.every((k,i,a)=> pos(k) && Number.isInteger(k.frame) &&
      k.frame>=0 && k.frame<frames && (!i || a[i-1].frame<k.frame)), '关键帧');
  }
  validateSeries(t);
  validateMotions(t);
  validateBlocks(t);
  validateLayout(t);
}

export function openProject(data) {
  return createStudioController(data.timeline ?? data, {saved:data.timeline ? data : null, validate:validateScene});
}

export {at} from './sequence.js';

export function move(o,frame,x,y,key=false) {
  if(!key && !o.keys.length) return {x,y};
  return {keys:[...o.keys.filter(k=>k.frame!==frame),{frame,x,y}].sort((a,b)=>a.frame-b.frame)};
}

// The editor and the offline renderer both evaluate this stateless frame.
const pathCache = new Map();
function geometry(d){
  if(!pathCache.has(d)){
    if(pathCache.size>=800)pathCache.delete(pathCache.keys().next().value);
    pathCache.set(d,new Path2D(d));
  }
  return pathCache.get(d);
}

export function paint(ctx, scene, frame, image, instanceId, overlay=false, modelScale=1, outputScale=1) {
  const [width,height]=dimensions(scene);
  if(overlay)ctx.clearRect(0,0,width,height);
  else{
    ctx.fillStyle=scene.background;
    ctx.fillRect(0,0,width,height);
  }
  if(image) {
    const iw=image.videoWidth||image.width, ih=image.videoHeight||image.height;
    if(scene.sequence){
      const {c,at}=clipAt(scene,frame);
      const {sw,sh,x,y}=frameView(c,scene.sequence.aspect,frame-at,c.protect?.size??[iw,ih]);
      ctx.drawImage(image,-x,-y,sw,sh);
    }else{
      const scale=Math.min(width/iw,height/ih);
      const w=iw*scale,h=ih*scale;
      ctx.drawImage(image,(width-w)/2,(height-h)/2,w,h);
    }
  }
  const boxes=visible(scene,instanceId).filter(o=>!o.span||includesFrame(o.span,frame)).map(o=>{
    const {x,y,alpha,style,type,size}=placement(ctx,scene,o,frame);
    ctx.save();
    if(o.entrance)ctx.globalAlpha=alpha;
    ctx.fillStyle=o.color;
    let w=size*2, h=w;
    if(o.kind==='component'){
      [w,h]=drawMotion(ctx,definition(scene,o),{...forFormat(o,scene.sequence?.aspect??scene.aspect??'landscape'),size},frame,x,y,!!style);
    } else if(o.kind==='model'){
      if(!stage)throw new Error('模型尚未加载');
      w=h=size*2*viewAt(o,frame).zoom/100;
      stage.draw(ctx,{...o,size},frame,x,y,modelScale,outputScale);
    } else if(o.kind==='vector'){
      ctx.translate(x,y);
      const alpha=ctx.globalAlpha;
      for(const p of o.paths){
        ctx.globalAlpha=alpha*(p.opacity??1);
        ctx.fillStyle=ctx.strokeStyle=p.fill||o.color;
        if(p.stroke){ctx.lineWidth=p.stroke;ctx.stroke(geometry(p.d));}
        else ctx.fill(geometry(p.d));
      }
    } else if(o.kind==='text'){
      w=type.w || 12;
      h=type.h;
      if(scene.sequence)textShadow(ctx);
      drawType(ctx,type,x,y);
    } else {
      ctx.beginPath();
      ctx.arc(x,y,size,0,Math.PI*2);
      ctx.fill();
    }
    ctx.restore();
    return {id:o.id,x:x-w/2,y:y-h/2,w,h};
  });
  drawCaptions(ctx,scene,frame);
  return boxes;
}
