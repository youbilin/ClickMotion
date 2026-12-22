import {gapAt,validMarks} from './track-marks.js';
import {planCamera,motionStats} from './camera.js';

export const aspectOf=t=>t.sequence?.aspect??t.aspect??'landscape';
export const dimensions=t=>aspectOf(t)==='portrait'?[720,1280]:[1280,720];
export function framing(iw,ih,w,h,[cx,cy]){
  const scale=Math.max(w/iw,h/ih);
  const sw=2*Math.ceil(iw*scale/2),sh=2*Math.ceil(ih*scale/2);
  return {sw,sh,x:2*Math.round((sw-w)*cx/200),y:2*Math.round((sh-h)*cy/200)};
}

// Coordinates in 1/100 of a percent of the upright, uncropped picture.
// Times are in the proxy's frame domain, shared with clip.from.
export const grid=10000;
export const kinds={subject:'主体',face:'人脸',action:'操作区'};
const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
const shape=(obj,keys)=>obj&&Object.getPrototypeOf(obj)===Object.prototype&&
  Object.keys(obj).every(k=>keys.includes(k));
export const validSize=v=>Array.isArray(v)&&v.length===2&&v.every(n=>integer(n,1,65536));
export function validateRegions(c,a){
  const fail=()=>{throw new Error('剪辑 · 主体标记、原片尺寸或取景锁定无效');};
  const p=c.protect;
  if(c.cropPinned!==undefined&&(!shape(c.cropPinned,['landscape','portrait'])||
    !Object.values(c.cropPinned).every(v=>typeof v==='boolean')))fail();
  if(p===undefined){if(c.camera!==undefined)fail();return;}
  if(!shape(p,['size','regions'])||!validSize(p.size)||a.size&&a.size.some((n,i)=>n!==p.size[i])||
    !Array.isArray(p.regions)||!integer(p.regions.length,1,8))fail();
  for(const r of p.regions){
    if(!shape(r,['kind','from','count','keys','stop','auto','gaps'])||
      r.stop!==undefined&&!integer(r.stop,r.from,r.from+r.count-1)||typeof r.kind!=='string'||!Object.hasOwn(kinds,r.kind)||
      !integer(r.from,0,a.ref.frameCount-1)||!integer(r.count,1,a.ref.frameCount-r.from)||
      !Array.isArray(r.keys)||!integer(r.keys.length,1,32))fail();
    let last=r.from-1;
    for(const k of r.keys){
      if(!shape(k,['frame','x','y','w','h'])||!integer(k.frame,last+1,r.from+r.count-1)||
        !integer(k.x,0,grid-1)||!integer(k.y,0,grid-1)||!integer(k.w,1,grid-k.x)||!integer(k.h,1,grid-k.y))fail();
      last=k.frame;
    }
    if(!validMarks(r))fail();
  }
  if(c.camera===undefined)return;
  if(!shape(c.camera,['portrait','landscape']))fail();
  for(const v of Object.values(c.camera)){
    if(!shape(v,['region','zoom','smooth'])||!integer(v.region,1,p.regions.length)||
      !integer(v.zoom,100,150)||!integer(v.smooth,4,24))fail();
  }
}

export function clipAt(t,f){
  let at=0;
  for(const c of t.sequence?.clips??[]){
    if(f>=at&&f<at+c.count)return {c,source:c.from+f-at,at};
    at+=c.count;
  }
}

export function regionAt(r,frame){
  if(frame<r.from||frame>=r.from+r.count)return;
  const i=r.keys.findIndex(k=>k.frame>=frame);
  if(i<0)return r.keys.at(-1);
  const b=r.keys[i];
  if(!i||frame===b.frame)return b;
  const a=r.keys[i-1],u=(frame-a.frame)/(b.frame-a.frame);
  const lerp=k=>a[k]+u*(b[k]-a[k]);
  return {frame,x:lerp('x'),y:lerp('y'),w:lerp('w'),h:lerp('h')};
}

// Paths are derived, never serialized. Key by the region and every input
// that can change in-place while scrubbing an unsaved draft.
const paths=new WeakMap();
export function cameraPath(c,aspect){
  const settings=c.camera?.[aspect];
  if(!settings||pinned(c,aspect))return;
  const {size,regions}=c.protect,r=regions[settings.region-1];
  const first=Math.max(c.from,r.from),last=Math.min(c.from+c.count,r.from+r.count)-1;
  if(first>last)return;
  const sig=JSON.stringify([c.from,c.count,size,c.crop[aspect],settings,r]);
  let cache=paths.get(r);
  if(!cache){cache={};paths.set(r,cache);}
  if(cache[aspect]?.sig===sig)return cache[aspect].path;
  const [w,h]=dimensions({aspect}),base=framing(...size,w,h,c.crop[aspect]);
  const boxes=Array.from({length:c.count},(_,i)=>{
    const k=regionAt(r,i+c.from);
    if(!k)return;
    return {x:(k.x+k.w/2)*base.sw/grid,y:(k.y+k.h/2)*base.sh/grid,
      w:k.w*base.sw/grid,h:k.h*base.sh/grid};
  });
  const path=planCamera({boxes,first:first-c.from,last:last-c.from,base,w,h,settings,
    stop:(r.stop??Infinity)-c.from});
  cache[aspect]={sig,path};
  return path;
}

export function frameView(c,aspect,offset,size){
  return cameraPath(c,aspect)?.[offset]??framing(...size,...dimensions({aspect}),c.crop[aspect]);
}

export function cameraSummary(c,aspect){
  const path=cameraPath(c,aspect);
  if(!path)return;
  const [w,h]=dimensions({aspect}),{region}=c.camera[aspect];
  const r=c.protect.regions[region-1];
  const fixed=framing(...c.protect.size,w,h,c.crop[aspect]);
  const outside=(b,p)=>b.x*p.sw/grid<p.x-.01||b.y*p.sh/grid<p.y-.01||
    (b.x+b.w)*p.sw/grid>p.x+w+.01||(b.y+b.h)*p.sh/grid>p.y+h+.01;
  let lost=0,fixedLost=0,active=0;
  for(const [i,p] of path.entries()){
    const b=regionAt(r,c.from+i);
    if(!b)continue;
    active++;
    if(outside(b,p))lost++;
    if(outside(b,fixed))fixedLost++;
  }
  return {region,active,fixedLost,lost,...motionStats(path,w,h)};
}

export function areasAt(t,f){
  const hit=clipAt(t,f);
  if(!hit?.c.protect)return [];
  const {c,source}=hit,aspect=aspectOf(t);
  const {sw,sh,x,y,held}=frameView(c,aspect,source-c.from,c.protect.size);
  const areas=[];
  for(const [i,r] of c.protect.regions.entries()){
    const key=regionAt(r,source);
    if(!key)continue;
    const left=key.x*sw/grid-x,top=key.y*sh/grid-y;
    const box={left,top,right:left+key.w*sw/grid,bottom:top+key.h*sh/grid};
    const reason=gapAt(r,source)?.reason;
    areas.push({id:c.id,region:i+1,kind:r.kind,box,...(reason&&{reason}),...(held&&c.camera[aspect].region===i+1&&{held:true})});
  }
  return areas;
}

// Preserve non-centred legacy crops unless the creator explicitly opts in.
export const pinned=(c,aspect)=>c.cropPinned?.[aspect]??c.crop[aspect].some(v=>v!==50);

// One static framing per shot. The extremes of linear tracks occur at a key
// or at a trim boundary. Minimize the worst cut, then prefer breathing room
// and the original crop. Use the same even-pixel grid as the encoder.
export function fitCrop(t,c){
  const aspect=aspectOf(t),prior=c.crop[aspect];
  if(!c.protect||c.locked||pinned(c,aspect)||cameraPath(c,aspect))return prior;
  const [w,h]=dimensions(t),{sw,sh}=framing(...c.protect.size,w,h,prior);
  const points=[];
  for(const r of c.protect.regions){
    const start=Math.max(c.from,r.from),end=Math.min(c.from+c.count,r.from+r.count)-1;
    if(start>end)continue;
    points.push(regionAt(r,start),regionAt(r,end),...r.keys.filter(k=>k.frame>start&&k.frame<end));
  }
  if(!points.length)return prior;
  function axis(k,d,size,view,i){
    if(size===view)return prior[i];
    const start=Math.min(...points.map(p=>p[k]))*size/grid;
    const end=Math.max(...points.map(p=>p[k]+p[d]))*size/grid;
    let best=prior[i],min=Infinity;
    for(let n=0;n<=100;n++){
      const offset=2*Math.round((size-view)*n/200);
      const clearance=Math.min(start-offset,offset+view-end);
      const cost=Math.max(0,view*.055-clearance)*1000+Math.abs(n-prior[i]);
      if(cost<min){min=cost;best=n;}
    }
    return best;
  }
  return [axis('x','w',sw,w,0),axis('y','h',sh,h,1)];
}
