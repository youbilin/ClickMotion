import {dimensions,aspectOf,duration,includesFrame} from './sequence.js';
import {areasAt} from './regions.js';
import {activeCaptions} from './caption-layout.js';
import {definition,sampleField,forFormat} from './motion.js';
import {viewAt} from './model.js';
import {partText} from './typography.js';
import {safeArea,placement,bounds,overlap,outside,translate,hasText} from './layout.js';

export const issues={
  track:'跟踪区间待核对',hold:'跟随已暂停，请复核轨迹',crop:'标记区域被裁切',occlusion:'文字遮挡标记区域',
  edge:'文字超出画面',safe:'文字超出安全区',subtitle:'字幕进入底部保留区',
  small:'实际字号小于 20 px',lines:'文字超过排版容量',overlap:'文字重叠',
  model:'文字与模型范围相交',clip:'文字被组件画框裁切',squeeze:'组件文字被压扁',break:'换行尚未生效'
};

// Return just the text parts, in output pixels. Ignore background fills,
// strokes, shadows and zero-alpha frames. Rotation uses a conservative AABB.
function rectangles(ctx,t,o,f,add){
  const {x,y,alpha,style,type,size}=placement(ctx,t,o,f);
  if(!alpha)return [];
  if(o.kind==='model'){
    const side=2*size*viewAt(o,f).zoom/100;
    return [{id:o.id,box:bounds(x,y,side,side),model:true}];
  }
  const regions=[];
  const put=(box,px,part,copy,text)=>{
    const id=o.id;
    if(!text.trim())return;
    const [w,h]=dimensions(t),safe=safeArea(t),sub=safeArea(t,true);
    if(outside(box,bounds(w/2,h/2,w,h)))add('edge',id,part);
    else if(style?.role==='subtitle'&&box.bottom>sub.bottom+.01)add('subtitle',id,part);
    else if(outside(box,safe))add('safe',id,part);
    if(px<20)add('small',id,part);
    if(copy.overflow)add('lines',id,part);
    if(copy.compressed)add('squeeze',id,part);
    if((!style||part)&&/[\r\n]/.test(text))add('break',id,part);
    regions.push({id,part,box});
  };
  if(type)put(bounds(x,y,type.w,type.h),type.size,undefined,type,o.text);
  else{
    o=forFormat(o,aspectOf(t));
    const d=definition(t,o),frame=bounds(0,0,d.width,d.height);
    for(const [i,raw] of d.parts.entries()){
      if(raw.kind!=='text')continue;
      const p=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,sampleField(d,o,v,f-o.span.at)]));
      if(p.opacity===0||p.scale===0)continue;
      const r=(p.angle??0)*Math.PI/180,c=Math.abs(Math.cos(r)),s=Math.abs(Math.sin(r));
      const text=partText(ctx,p,d,!!style),scale=p.scale??1;
      const b=bounds(p.x??0,p.y??0,(c*text.w+s*text.h)*scale,(s*text.w+c*text.h)*scale);
      const part=p.id??'#'+(i+1);
      if(outside(b,frame))add('clip',o.id,part);
      if(!overlap(b,frame))continue;
      const visible={left:Math.max(b.left,frame.left),right:Math.min(b.right,frame.right),
        top:Math.max(b.top,frame.top),bottom:Math.min(b.bottom,frame.bottom)};
      for(const k of Object.keys(visible))visible[k]*=size/100;
      put(translate(visible,x,y),text.size*scale*size/100,part,text,p.text);
    }
  }
  return regions;
}

export function checkFrame(ctx,t,f,objects=t.shots[0].objects,limit=256){
  const results=[];
  const add=(code,id,part,other,peer)=>{
    if(results.length<limit)results.push({code,id,...(part&&{part}),...(other&&{other}),...(peer&&{peer})});
  };
  const boxes=objects.filter(o=>(!o.span||includesFrame(o.span,f))&&(o.kind==='model'||hasText(t,o)))
    .flatMap(o=>rectangles(ctx,t,o,f,add));
  for(const {row,type,box} of activeCaptions(ctx,t,f)){
    const id=row.clips[0],part='字幕 #'+row.id;
    boxes.push({id,part,box});
    if(type.size<20)add('small',id,part);
    if(type.overflow||outside(box,safeArea(t,true)))add('lines',id,part);
  }
  const areas=areasAt(t,f);
  const [w,h]=dimensions(t),screen={left:0,top:0,right:w,bottom:h};
  for(const {id,region,kind,box,held,reason} of areas){
    if(reason&&results.length<limit)results.push({code:'track',id,region,kind,reason});
    if(held&&results.length<limit)results.push({code:'hold',id,region,kind});
    if(results.length<limit&&outside(box,screen))results.push({code:'crop',id,region,kind});
    const visible={left:Math.max(0,box.left),top:Math.max(0,box.top),right:Math.min(w,box.right),bottom:Math.min(h,box.bottom)};
    if(visible.left>=visible.right||visible.top>=visible.bottom)continue;
    for(const b of boxes){
      if(results.length>=limit)break;
      if(!b.model&&overlap(b.box,visible))results.push({code:'occlusion',id:b.id,...(b.part&&{part:b.part}),other:id,region,kind});
    }
  }
  boxes.sort((a,b)=>a.box.left-b.box.left);
  for(let i=0;i<boxes.length&&results.length<limit;i++){
    const a=boxes[i];
    for(let j=i+1;j<boxes.length&&results.length<limit;j++){
      const b=boxes[j];
      if(b.box.left>=a.box.right)break;
      if(a.model&&b.model||!overlap(a.box,b.box,-2))continue;
      const [l,r]=a.model||(!b.model&&a.id+'/'+a.part>b.id+'/'+b.part)?[b,a]:[a,b];
      add(r.model?'model':'overlap',l.id,l.part,r.id,r.part);
    }
  }
  return {results,boxes,areas,truncated:results.length>=limit};
}

// Scan in chunks so the editor can stay responsive and cancel stale work.
// Intervals are [at,at+count), just like cuts and layer spans.
export function* inspectFrames(ctx,t){
  if(t.series)throw new Error('SERIES_UNSUPPORTED');
  const frames=duration(t),intervals=[],active=new Map();
  const subjects=t.shots[0].objects.filter(o=>o.kind==='model'||hasText(t,o));
  let truncated=false;
  for(let f=0;f<frames;f++){
    const {results,truncated:full}=checkFrame(ctx,t,f,subjects);
    truncated||=full;
    for(const item of results){
      const k=JSON.stringify(item),last=active.get(k);
      if(last&&last.at+last.count===f)last.count++;
      else if(intervals.length<2048){
        const issue={...item,at:f,count:1};
        intervals.push(issue);active.set(k,issue);
      }else truncated=true;
    }
    if((f+1)%12===0)yield f+1;
  }
  return {aspect:aspectOf(t),frames,intervals,truncated};
}

export function inspectLayout(ctx,t){
  const scan=inspectFrames(ctx,t);
  let result;
  do result=scan.next();while(!result.done);
  return result.value;
}
