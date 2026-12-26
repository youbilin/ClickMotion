// Canvas is the source of truth in Studio, review, inspection and export.
const clusters=new Intl.Segmenter('zh',{granularity:'grapheme'});
const words=new Intl.Segmenter('zh',{granularity:'word'});
const joinLeft=/^[，。、！？：；…）】》」』”’％,.!?:;%)}\]]/u;
const joinRight=/^[（【《「『“‘({\[]/u;
const latin=/^[\p{Script=Latin}\p{N}_'’]/u;
const font=(size,weight=700)=>weight+' '+size+'px "Segoe UI","Microsoft YaHei",sans-serif';
const caches=new WeakMap();
function cache(ctx,key,fn){
  if(!caches.has(ctx))caches.set(ctx,new Map());
  const map=caches.get(ctx);
  if(map.has(key))return map.get(key);
  const value=fn();
  if(map.size>=1500)map.delete(map.keys().next().value);
  map.set(key,value);
  return value;
}

// Prefer words, keep opening and closing punctuation attached, then break
// overlong runs only at grapheme boundaries (including ZWJ and combining marks).
function paragraph(text){
  const boundaries=new Set(Array.from(words.segment(text),s=>s.index));
  const units=Array.from(clusters.segment(text));
  return {chars:units.map(u=>u.segment),breaks:units.map(u=>boundaries.has(u.index))};
}
function wrap({chars,breaks},width,measure){
  if(!chars.length)return [''];
  const rows=[];
  for(let start=0;start<chars.length;){
    let end=start+1;
    while(end<chars.length&&measure(chars.slice(start,end+1).join('')).width<=width)end++;
    if(end<chars.length){
      let cut=end;
      while(cut>start+1&&(joinLeft.test(chars[cut])||joinRight.test(chars[cut-1])||
        latin.test(chars[cut])&&latin.test(chars[cut-1])))cut--;
      if(cut>start+1||!latin.test(chars[start]))end=cut;
      // Move a short partial word to the next row when possible. Avoid
      // wasting a line on an isolated leading word or trailing punctuation.
      for(let k=end;k>start+1&&k>=end-2;k--){
        if(breaks[k]&&!joinLeft.test(chars[k])&&!joinRight.test(chars[k-1])){end=k;break;}
      }
    }
    rows.push(chars.slice(start,end).join('').trimEnd());
    start=end;
    while(start<chars.length&&!chars[start].trim())start++;
  }
  return rows;
}

function block(ctx,rows,size,weight){
  const step=size*1.24;
  let w=0,h=rows.length*step;
  const lines=rows.map((text,i)=>{
    const m=ctx.measureText(text),y=(i-(rows.length-1)/2)*step;
    w=Math.max(w,m.width,2*(m.actualBoundingBoxLeft||0),2*(m.actualBoundingBoxRight||0));
    h=Math.max(h,2*((m.actualBoundingBoxAscent||0)-y),2*((m.actualBoundingBoxDescent||0)+y));
    return {text,y};
  });
  return {size,w,h,lines,...(weight!==700&&{weight})};
}

export function typeset(ctx,text,size,limits,weight=700){
  return cache(ctx,JSON.stringify([text,size,limits,weight]),()=>{
    ctx.save();
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    ctx.font=font(size,weight);
    try{
      const base=block(ctx,[text],size,weight);
      if(!limits)return base;
      const {width,height,lines}=limits;
      const paragraphs=text.split(/\r\n?|\n/);
      if(paragraphs.length===1&&base.w<=width&&base.h<=height)return base;
      const segments=paragraphs.map(paragraph);
      function trial(px,balance=false){
        ctx.font=font(px,weight);
        const metrics=new Map();
        function measure(s){
          if(!metrics.has(s))metrics.set(s,ctx.measureText(s));
          return metrics.get(s);
        }
        const rows=segments.flatMap(chars=>{
          let best=wrap(chars,width,measure);
          if(balance&&best.length>1&&best.length<=lines){
            let lo=0,hi=width;
            for(let i=0;i<6;i++){
              const mid=(lo+hi)/2,next=wrap(chars,mid,measure);
              if(next.length<=best.length){hi=mid;best=next;}
              else lo=mid;
            }
          }
          return best;
        });
        return block(ctx,rows,px,weight);
      }
      const fits=r=>r.w<=width&&r.h<=height&&r.lines.length<=lines;
      let result=trial(size);
      if(!fits(result)){
        let lo=Math.min(size,4),hi=size;
        result=trial(lo);
        while(hi-lo>=1){
          const mid=lo+Math.floor((hi-lo+1)/2),candidate=trial(mid);
          if(fits(candidate)){lo=mid;result=candidate;}
          else hi=mid-1;
        }
      }
      const balanced=trial(result.size,true);
      if(fits(balanced))return balanced;
      return {...result,overflow:!fits(result)};
    }finally{ctx.restore();}
  });
}

export function partText(ctx,p,d,smart){
  const raw=typeset(ctx,p.text,p.size,undefined,p.weight);
  if(smart){
    // Component titles keep their authored single-line slot and baseline.
    // Do not let a replacement overlap its neighbours by adding extra rows.
    const factor=Math.min(1,p.width/raw.w,d.height/raw.h);
    if(factor===1)return raw;
    const fit=typeset(ctx,p.text,Math.max(Math.min(4,p.size),p.size*factor*.99),undefined,p.weight);
    return {...fit,overflow:fit.w>p.width||fit.h>d.height};
  }
  return {...raw,w:Math.min(raw.w,p.width),compressed:raw.w>p.width*1.04,maxWidth:p.width};
}

export function drawType(ctx,box,x,y){
  ctx.font=font(box.size,box.weight);
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  for(const line of box.lines){
    if(box.maxWidth)ctx.fillText(line.text,x,y+line.y,box.maxWidth);
    else ctx.fillText(line.text,x,y+line.y);
  }
}
