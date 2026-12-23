import {at,aspectOf,dimensions,projectPoint,duration} from './sequence.js';
import {definition} from './motion.js';
import {viewAt} from './model.js';
import {areasAt,clipAt,fitCrop,pinned} from './regions.js';
import {typeset} from './typography.js';

export const formats=['landscape','portrait'];
export const styleOf=(scene,o)=>o.layout?.[aspectOf(scene)];
export const hasText=(t,o)=>o.kind==='text'||o.kind==='component'&&definition(t,o).parts.some(p=>p.kind==='text');
export const isGraphic=(t,o)=>!hasText(t,o);
export const roleOf=(t,o)=>isGraphic(t,o)?'graphic':'title';
export function asFormat(t,aspect){
  return t.sequence?{...t,sequence:{...t.sequence,aspect}}:{...t,aspect};
}

export function validateLayout(t){
  const check=ok=>{if(!ok)throw new Error('排版 · 画幅、图层或布局参数无效');};
  const object=v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
  const range=(v,a,b)=>Number.isFinite(v)&&v>=a&&v<=b;
  check(t.aspect===undefined||!t.sequence&&!t.series&&formats.includes(t.aspect));
  for(const o of t.shots[0].objects){
    if(o.layout===undefined)continue;
    check(!t.series&&o.kind!=='vector'&&object(o.layout)&&Object.keys(o.layout).length);
    for(const [aspect,s] of Object.entries(o.layout)){
      check(formats.includes(aspect)&&object(s)&&Object.keys(s).every(k=>['dx','dy','scale','role','manual','width','lines','cuts'].includes(k)));
      if(s.cuts!==undefined){
        check(t.sequence&&object(s.cuts)&&Object.keys(s.cuts).length>0&&hasText(t,o));
        for(const [id,v] of Object.entries(s.cuts)){
          check(t.sequence.clips.some(c=>c.id===id)&&object(v)&&Object.keys(v).length===2&&
            range(v.dx,-8192,8192)&&range(v.dy,-8192,8192));
        }
      }
      check(range(s.dx,-8192,8192)&&range(s.dy,-8192,8192)&&range(s.scale,1,300)&&
        (s.manual===undefined||typeof s.manual==='boolean')&&
        (s.role==='title'||s.role==='subtitle'||s.role==='graphic')&&
        (s.width===undefined||Number.isInteger(s.width)&&range(s.width,20,100))&&
        (s.lines===undefined||Number.isInteger(s.lines)&&range(s.lines,1,8)));
    }
  }
}

export function safeArea(t,subtitle=false){
  const [w,h]=dimensions(t),side=Math.round(w*.06),top=Math.round(h*.075);
  return {left:side,right:w-side,top,bottom:h-Math.round(h*(subtitle?(h>w?.19:.14):.085))};
}

export function offsetAt(t,s,f){
  const delta=s?.cuts?.[clipAt(t,f)?.c.id];
  return {dx:(s?.dx??0)+(delta?.dx??0),dy:(s?.dy??0)+(delta?.dy??0)};
}

export function placement(ctx,t,o,f){
  const pos=at(o,f),[px,py]=projectPoint(t,pos.x,pos.y);
  const alpha=o.entrance?1-(1-Math.min(1,(f-(o.span?.at??0))/o.entrance))**3:1;
  const style=styleOf(t,o),size=o.size*(style?.scale??100)/100;
  const {dx,dy}=offsetAt(t,style,f);
  const x=px+dx,y=py+dy+42*(1-alpha);
  let type;
  if(o.kind==='text'){
    const sub=style?.role==='subtitle',area=safeArea(t,sub);
    type=typeset(ctx,o.text,size,style&&{
      width:(area.right-area.left)*(style.width??100)/100,
      height:(area.bottom-area.top)*(sub?.28:.72),
      lines:style.lines??(sub?2:aspectOf(t)==='portrait'?5:3)
    });
  }
  return {x,y,alpha,style,type,size};
}

export const bounds=(x,y,w,h)=>({left:x-w/2,right:x+w/2,top:y-h/2,bottom:y+h/2});
export const outside=(b,r)=>b.left<r.left-.01||b.right>r.right+.01||b.top<r.top-.01||b.bottom>r.bottom+.01;
export const overlap=(a,b,gap=0)=>a.left<b.right+gap&&a.right>b.left-gap&&a.top<b.bottom+gap&&a.bottom>b.top-gap;
export const translate=(b,x,y)=>({left:b.left+x,right:b.right+x,top:b.top+y,bottom:b.bottom+y});
const constrain=(value,lo,hi)=>lo>hi?(lo+hi)/2:Math.max(lo,Math.min(hi,value));
const spanOf=(t,o)=>o.span??{at:0,count:duration(t)};

// Use one constant adjustment for the full visible span. Planning with the
// envelope avoids per-frame reflow and preserves animated paths and entrances.
export function envelope(ctx,t,o,{at,count}=spanOf(t,o)){
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  const d=o.kind==='component'&&definition(t,o);
  for(let f=at;f<at+count;f++){
    const {x,y,size,type,alpha}=placement(ctx,t,o,f);
    if(!alpha)continue;
    const diameter=2*size*(o.kind==='model'?viewAt(o,f).zoom/100:1);
    const w=d?d.width*size/100:type?.w??diameter;
    const h=d?d.height*size/100:type?.h??diameter;
    left=Math.min(left,x-w/2);right=Math.max(right,x+w/2);
    top=Math.min(top,y-h/2);bottom=Math.max(bottom,y+h/2);
    if(!o.keys.length&&!o.entrance&&!o.orbit?.length&&!styleOf(t,o)?.cuts)break;
  }
  return Number.isFinite(left)?{left,right,top,bottom}:null;
}

function position(box,safe,peers,sub){
  const x0=safe.left-box.left,x1=safe.right-box.right,y0=safe.top-box.top,y1=safe.bottom-box.bottom;
  const x=sub?(x0+x1)/2:constrain(0,x0,x1),y=sub?y1:constrain(0,y0,y1);
  let best={dx:x,dy:y},cost=Infinity;
  function tryPoint(dx,dy){
    dx=constrain(dx,x0,x1);dy=constrain(dy,y0,y1);
    const b=translate(box,dx,dy);
    let distance=Math.hypot(1.3*(dx-x),dy-y);
    for(const peer of peers)if(overlap(b,peer,11))distance+=1e5+
      Math.max(0,Math.min(b.right,peer.right)-Math.max(b.left,peer.left))*
      Math.max(0,Math.min(b.bottom,peer.bottom)-Math.max(b.top,peer.top));
    if(distance<cost){best={dx,dy};cost=distance;}
  }
  tryPoint(x,y);
  if(cost>0)for(const b of peers){
    tryPoint(x,b.top-box.bottom-12);tryPoint(x,b.bottom-box.top+12);
    tryPoint(b.left-box.right-12,y);tryPoint(b.right-box.left+12,y);
  }
  return best;
}

export function arrange(ctx,t,aspect,only){
  const view=asFormat(t,aspect),objects=view.shots[0].objects;
  const fixed=o=>(only&&o.id!==only)||o.locked||styleOf(view,o)?.manual||o.kind==='model';
  const sub=o=>styleOf(view,o)?.role==='subtitle';
  const candidates=objects.filter(o=>hasText(view,o)||o.kind==='model');
  const priority=o=>fixed(o)?0:sub(o)?1:2;
  const placed=[];
  for(const o of candidates.sort((a,b)=>priority(a)-priority(b))){
    const span=spanOf(view,o),end=span.at+span.count;
    const peers=placed.filter(p=>p.start<end&&p.end>span.at).map(p=>p.box);
    if(!fixed(o)){
      const safe=safeArea(view,sub(o)),d=o.kind==='component'&&definition(view,o);
      const style={role:'title',...styleOf(view,o),dx:0,dy:0,scale:100};
      delete style.cuts;
      if(d)style.scale=Math.max(1,Math.min(100,10000*(safe.right-safe.left)/(d.width*o.size),
        10000*(safe.bottom-safe.top)/(d.height*o.size)));
      const layer={...o,layout:{[aspect]:style}};
      let box=envelope(ctx,view,layer);
      if(!box)continue;
      // Reserve room for the entire move, not just its resting position.
      // Reduce the local font/graphic scale, never the travelled distance.
      if(o.keys.length||o.entrance){
        const width=safe.right-safe.left,height=safe.bottom-safe.top;
        for(let pass=0;pass<4;pass++){
          const ink=placement(ctx,view,layer,span.at);
          const w=d?d.width*ink.size/100:ink.type.w,h=d?d.height*ink.size/100:ink.type.h;
          const availableW=width-(box.right-box.left-w),availableH=height-(box.bottom-box.top-h);
          if(availableW<=0||availableH<=0||w<=availableW+.01&&h<=availableH+.01)break;
          const scale=style.scale*Math.min(availableW/w,availableH/h);
          if(scale<1||scale*o.size/100<4)break;
          style.scale=scale;
          box=envelope(ctx,view,layer);
        }
      }
      const {dx,dy}=position(box,safe,peers,sub(o));
      if(Math.max(Math.abs(dx),Math.abs(dy))>8192)continue;
      (o.layout??={})[aspect]={...style,dx,dy};
      placed.push({start:span.at,end,box:translate(box,dx,dy)});
    }else{
      const box=envelope(ctx,view,o);
      if(box)placed.push({start:span.at,end,box});
    }
  }
  if(view.sequence?.clips.some(c=>c.protect))avoidRegions(ctx,view,candidates,fixed);
}

// Keep the base layout outside marked shots. Adjust each visible layer once
// per cut, never per frame. Geometry is sampled only where the spans meet.
function avoidRegions(ctx,t,candidates,fixed){
  let end=0;
  for(const c of t.sequence.clips){
    const start=end;
    end+=c.count;
    if(!c.protect)continue;
    const frames=Array.from({length:c.count},(_,i)=>areasAt(t,start+i));
    const placed=[];
    for(const o of candidates){
      const span=spanOf(t,o),at=Math.max(start,span.at),stop=Math.min(end,span.at+span.count);
      if(at>=stop)continue;
      const box=envelope(ctx,t,o,{at,count:stop-at});
      if(!box)continue;
      const style=styleOf(t,o);
      let dx=0,dy=0;
      if(!fixed(o)&&style){
        const tracks=new Map();
        for(let f=at;f<stop;f++){
          for(const {region,box:b} of frames[f-start]){
            const [w,h]=dimensions(t);
            if(b.right<=0||b.bottom<=0||b.left>=w||b.top>=h)continue;
            const r=tracks.get(region)??{left:w,right:0,top:h,bottom:0};
            r.left=Math.min(r.left,b.left);r.right=Math.max(r.right,b.right);
            r.top=Math.min(r.top,b.top);r.bottom=Math.max(r.bottom,b.bottom);
            tracks.set(region,r);
          }
        }
        const peers=placed.filter(p=>p.at<stop&&p.stop>at).map(p=>p.box);
        const obstacles=[...tracks.values(),...peers];
        if(obstacles.some(p=>overlap(box,p,11))){
          const shift=position(box,safeArea(t,style.role==='subtitle'),obstacles,false);
          if((shift.dx||shift.dy)&&Math.max(Math.abs(shift.dx),Math.abs(shift.dy))<=8192){
            (style.cuts??={})[c.id]=shift;
            ({dx,dy}=shift);
          }
        }
      }
      placed.push({at,stop,box:translate(box,dx,dy)});
    }
  }
}

export function layoutProposal(ctx,t,aspects=formats){
  if(t.series)throw new Error('系列片头请使用原版排版');
  const next=structuredClone(t);
  for(const aspect of aspects){
    const view=asFormat(next,aspect);
    for(const c of next.sequence?.clips??[]){
      if(!c.protect||c.locked||pinned(c,aspect))continue;
      const crop=fitCrop(view,c);
      if(crop.some((n,i)=>n!==c.crop[aspect][i])){
        c.crop[aspect]=crop;
        (c.cropPinned??={})[aspect]=false;
      }
    }
    arrange(ctx,next,aspect);
  }
  return next;
}
