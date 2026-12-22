// Build one path per trim, never interpolating across edits. Inputs are
// normalized to the upright full picture. Boxes are in cover-scaled pixels.
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const ease=u=>u*u*(3-2*u);
const freeze=(v,previous,tolerance)=>Math.abs(v-previous)<=tolerance?previous:
  v-Math.sign(v-previous)*tolerance;

export function planCamera({boxes,first,last,base,w,h,settings,stop}){
  const {sw,sh}=base;
  const {smooth,zoom}=settings;
  // A stop is the last reliable sample. Do not let a later hand key pull
  // the camera through the uncertain interval, even via smoothing.
  let held=stop;
  for(let i=first+1;i<=last;i++){
    const a=boxes[i-1],b=boxes[i];
    if(Math.max(Math.abs(a.x-b.x)/w,Math.abs(a.y-b.y)/h,
      Math.abs(a.w-b.w)/w,Math.abs(a.h-b.h)/h)>.09){
      held=Math.min(held,i-1);break;
    }
  }
  const end=Math.min(held,last);
  if(first>end)return boxes.map((_,i)=>({...base,zoom:1,held:i>held}));
  const raw=[];
  let cx=boxes[first].x,cy=boxes[first].y;
  for(let i=first;i<=end;i++){
    const b=boxes[i];
    // Suppress small tracking noise. Ease into a close shot only while
    // there is room for it. Large subjects automatically widen the view.
    const u=clamp((i-first)/Math.min(36,Math.max(1,(end-first)*.55)),0,1);
    const z=Math.max(1,Math.min(1+(zoom/100-1)*ease(u),.68*w/b.w,.68*h/b.h));
    cx=freeze(b.x,cx,.024*w/z);
    cy=freeze(b.y,cy,.024*h/z);
    raw.push({zoom:z,x:clamp(cx*z-w/2,0,sw*z-w),y:clamp(cy*z-h/2,0,sh*z-h)});
  }
  // Average transforms, not percentages of a varying overflow. Convex
  // weights preserve both cover inequalities at subpixel precision.
  const kernel=Array.from({length:2*smooth+1},(_,j)=>1+Math.cos(Math.PI*(j-smooth)/(smooth+1)));
  const sum=kernel.reduce((a,b)=>a+b,0);
  const path=raw.map((_,i)=>{
    let x=0,y=0,z=0;
    for(let j=0;j<kernel.length;j++){
      const p=raw[clamp(i+j-smooth,0,raw.length-1)],k=kernel[j]/sum;
      x+=p.x*k;y+=p.y*k;z+=p.zoom*k;
    }
    z=clamp(z,1,zoom/100);
    return {sw:sw*z,sh:sh*z,x:clamp(x,0,sw*z-w),y:clamp(y,0,sh*z-h),zoom:z};
  });
  return boxes.map((_,i)=>({...path[clamp(i-first,0,path.length-1)],held:i>held}));
}

// Output pixels traversed by the optical centre, excluding the apparent
// displacement of the top left corner caused by a pure zoom.
export function motionStats(path,w,h){
  let peak=0,accel=0,maximum=1,previous;
  for(let i=0;i<path.length;i++){
    const a=path[i-1],b=path[i];
    maximum=Math.max(maximum,b.zoom);
    if(!a)continue;
    const dx=(b.x+w/2)-(a.x+w/2)*b.zoom/a.zoom;
    const dy=(b.y+h/2)-(a.y+h/2)*b.zoom/a.zoom;
    peak=Math.max(peak,Math.hypot(dx,dy));
    if(previous)accel=Math.max(accel,Math.hypot(dx-previous.dx,dy-previous.dy));
    previous={dx,dy};
  }
  const stopped=path.findIndex(p=>p.held);
  return {peakPx:+peak.toFixed(2),accelPx:+accel.toFixed(2),zoomPct:Math.round(maximum*100),
    ...(stopped>=0&&{heldFrom:stopped})};
}
