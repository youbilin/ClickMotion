import {captionRows} from './captions.js';
import {typeset,drawType} from './typography.js';
import {safeArea,bounds,outside,overlap,envelope,hasText} from './layout.js';
import {areasAt,dimensions} from './regions.js';
import {duration} from './sequence.js';

const cache=new WeakMap();
export const invalidateCaptionLayout=t=>cache.delete(t);
const touches=(a,b)=>a.at<b.at+b.count&&b.at<a.at+a.count;

// Plan the entire lifetime of each line at once. An entering speaker,
// moving subject or camera must never move a line already on screen.
export function captionLayout(ctx,t){
  if(!t.sequence?.captions?.burn)return [];
  const mode=t.sequence.aspect;
  const old=cache.get(t);
  if(old?.ctx===ctx&&old.mode===mode)return old.items;
  const [w,h]=dimensions(t),safe=safeArea(t,true),portrait=w<h;
  const rows=captionRows(t.sequence);
  const obstacles=[],placed=[],areas=new Map();
  for(const o of t.shots[0].objects){
    if(!hasText(t,o)&&o.kind!=='model')continue;
    const span=o.span??{at:0,count:duration(t)};
    const box=envelope(ctx,t,o,span);
    if(box)obstacles.push({...span,box});
  }
  // Place pinned captions first. Automatic lines can stack above another
  // line or use the opposite edge, but never override a pinned position.
  rows.sort((a,b)=>Number(!!b[mode])-Number(!!a[mode]));
  for(const row of rows){
    const type=typeset(ctx,row.text,portrait?38:34,{
      width:Math.min(safe.right-safe.left-40,portrait?590:950),height:portrait?235:180,lines:portrait?4:3
    });
    const x=w/2,width=type.w+34,height=type.h+16;
    const span={at:row.at,count:row.frames};
    const peers=placed.filter(p=>touches(span,p)).map(p=>p.box);
    const avoid=obstacles.filter(p=>touches(span,p)).map(p=>p.box);
    for(let f=row.at;f<row.at+row.frames;f++){
      if(!areas.has(f))areas.set(f,areasAt(t,f));
      for(const a of areas.get(f))avoid.push(a.box);
    }
    const top=safe.top+height/2,bottom=safe.bottom-height/2;
    const pin=row[mode],choices=[];
    for(const edge of pin?[pin]:['bottom','top']){
      const sign=edge==='top'?1:-1;
      let y=edge==='top'?top:bottom;
      // Move a stack by whole line heights. A pinned edge only yields to
      // simultaneous dialogue, leaving subject conflicts visible to review.
      for(;;){
        const b=bounds(x,y,width,height);
        const clash=peers.find(p=>overlap(p,b,9));
        if(!clash||outside(b,safe))break;
        y=sign>0?clash.bottom+height/2+10:clash.top-height/2-10;
      }
      const add=value=>{
        if(value<top-.01||value>bottom+.01)return;
        const box=bounds(x,value,width,height);
        const stack=peers.some(p=>overlap(p,box,8));
        const blocked=avoid.some(p=>overlap(p,box,8));
        const cost=(stack?1e6:0)+(blocked?1e5:0)+Math.abs(value-y)+(edge==='top'?85:0);
        choices.push({y:value,box,cost});
      };
      add(y);
      if(!pin)for(let j=1;j<=3;j++)add(y+sign*j*(height+10));
    }
    const best=choices.sort((a,b)=>a.cost-b.cost)[0];
    const y=best?.y??(pin==='top'?top:bottom),box=best?.box??bounds(x,y,width,height);
    const warnings=[];
    if(type.overflow||outside(box,safe))warnings.push('lines');
    if(type.size<20)warnings.push('small');
    if(peers.some(p=>overlap(p,box)))warnings.push('overlap');
    if(avoid.some(p=>overlap(p,box)))warnings.push('occlusion');
    placed.push({...span,row,type,x,y,box,warnings});
  }
  const items=placed.sort((a,b)=>a.row.id-b.row.id);
  cache.set(t,{ctx,mode,items});
  return items;
}

export function activeCaptions(ctx,t,f){
  return captionLayout(ctx,t).filter(p=>p.at<=f&&f<p.at+p.count);
}
export function drawCaptions(ctx,t,f){
  for(const {x,y,box,type} of activeCaptions(ctx,t,f)){
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(box.left,box.top,box.right-box.left,box.bottom-box.top,12);
    ctx.fillStyle='rgba(9,13,23,.76)';
    ctx.fill();
    ctx.fillStyle='#fff';
    drawType(ctx,type,x,y);
    ctx.restore();
  }
}
