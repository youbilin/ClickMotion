import { createStudioController } from './studio-controller.mjs';

export const frames = 180, fps = 30, width = 1280, height = 720;
const id = () => crypto.randomUUID();
export function layer(kind, props = {}) {
  return { id:id(), kind, x:640, y:360, keys:[], size:96,
    ...(kind === 'text' ? { text:'新建标题', color:'#ffffff' } : { color:'#8c83ff' }), ...props };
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
  for(const o of objects) {
    check(o.label===undefined || (typeof o.label==='string' && o.label.length<=48),'图层名称');
    check(/^[\da-f-]{36}$/.test(o.id) && pos(o) && color(o.color) &&
      Number.isFinite(o.size) && o.size>=4 && o.size<=720,'位置或尺寸');
    check(o.kind==='circle' || (o.kind==='text' && typeof o.text==='string' && o.text.length<=256),'类型或文字');
    check(Array.isArray(o.keys) && o.keys.every((k,i,a)=> pos(k) && Number.isInteger(k.frame) &&
      k.frame>=0 && k.frame<frames && (!i || a[i-1].frame<k.frame)), '关键帧');
  }
}

export function openProject(data) {
  return createStudioController(data.timeline ?? data, {saved:data.timeline ? data : null, validate:validateScene});
}

export function at(o,f) {
  const b=o.keys.findIndex(k=>k.frame>=f);
  if (b<0) return o.keys.at(-1) || o;
  if (b===0) return o.keys[0];
  const a=o.keys[b-1], z=o.keys[b], u=(f-a.frame)/(z.frame-a.frame);
  return {x:a.x+(z.x-a.x)*u,y:a.y+(z.y-a.y)*u};
}

export function move(o,frame,x,y,key=false) {
  if(!key && !o.keys.length) return {x,y};
  return {keys:[...o.keys.filter(k=>k.frame!==frame),{frame,x,y}].sort((a,b)=>a.frame-b.frame)};
}

// The editor and the offline renderer both evaluate this stateless frame.
export function paint(ctx, scene, frame, image) {
  ctx.fillStyle=scene.background;
  ctx.fillRect(0,0,width,height);
  if(image) {
    const iw=image.videoWidth||image.width, ih=image.videoHeight||image.height;
    const scale=Math.min(width/iw,height/ih);
    const w=iw*scale,h=ih*scale;
    ctx.drawImage(image,(width-w)/2,(height-h)/2,w,h);
  }
  return scene.shots[0].objects.map(o=>{
    const {x,y}=at(o,frame);
    ctx.fillStyle=o.color;
    let w=o.size*2, h=w;
    if(o.kind==='text'){
      ctx.textAlign='center';
      ctx.textBaseline='middle';
      ctx.font='bold '+o.size+'px "Segoe UI","Microsoft YaHei",sans-serif';
      w=ctx.measureText(o.text).width || 12;
      h=o.size*1.2;
      ctx.fillText(o.text,x,y);
    } else {
      ctx.beginPath();
      ctx.arc(x,y,o.size,0,Math.PI*2);
      ctx.fill();
    }
    return {id:o.id,x:x-w/2,y:y-h/2,w,h};
  });
}
