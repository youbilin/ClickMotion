import {projectAudioActivity} from '../../../../packages/cvcap/src/media-proxy.js';
import {captionRows,dialogueOffset} from './captions.js';

// The ducking guide is the edited subtitle range intersected with actual
// aligned, unmuted source clips. Independent music cannot trigger itself.
export function dialogueSpans(s){
  if(!s.captions||!s.dialogue)return [];
  const original=s.sounds.filter(c=>!c.independent&&c.gain)
    .map(c=>({...c,from:dialogueOffset(s,c)})).filter(c=>c.from!==null);
  const spans=[];
  for(const row of captionRows(s)){
    for(const c of original){
      if((c.at-c.from)*1000!==row.origin)continue;
      const a=Math.max(row.at,c.at),b=Math.min(row.at+row.frames,c.at+c.count);
      if(a<b)spans.push([a,b]);
    }
  }
  return mergeSpans(spans);
}

export function guideSpans(s,c){
  if(c.duckSource!=='activity')return dialogueSpans(s);
  const spans=[];
  for(const item of s.sounds){
    if(!item.gain||item.independent||!item.guide||item.id===c.id)continue;
    const a=s.assets.find(v=>v.id===item.asset);
    if(a?.activity)spans.push(...projectAudioActivity(a.activity,a.ref,item));
  }
  return mergeSpans(spans);
}

function mergeSpans(spans){
  const merged=[];
  for(const [a,b] of spans.sort((a,b)=>a[0]-b[0])){
    const last=merged.at(-1);
    // Avoid rapid volume changes in tiny gaps between adjacent words.
    if(last&&a<=last[1]+6)last[1]=Math.max(last[1],b);
    else merged.push([a,b]);
  }
  return merged;
}

// Local frame / linear amplitude pairs. Compute one value per local frame,
// then discard collinear points before scheduling sample-accurate ramps.
export function soundCurve(s,c){
  const {count,at,gain,fadeIn=0,fadeOut=0,duckDb=0}=c;
  if(!fadeIn&&!fadeOut&&!duckDb)return [[0,gain/100],[count,gain/100]];
  const spans=duckDb?guideSpans(s,c):[],low=10**(-duckDb/20);
  const points=[];
  for(let f=0;f<=count;f++){
    let duck=1;
    for(const [a,b] of spans){
      const distance=Math.max(0,(a-f-at)/(c.attack??5),(f+at-b)/(c.release??10));
      if(distance<1)duck=Math.min(duck,low+(1-low)*distance);
    }
    const edge=Math.min(1,fadeIn?f/fadeIn:1,fadeOut?(count-f)/fadeOut:1);
    const y=gain/100*edge*duck;
    if(points.length>=2){
      const [x0,y0]=points.at(-2),[x1,y1]=points.at(-1);
      if(Math.abs((y1-y0)/(x1-x0)-(y-y1))<1e-10)points.pop();
    }
    points.push([f,y]);
  }
  return points;
}

export function gainAt(points,frame){
  let l=0,r=points.length-1;
  while(r-l>1){
    const m=(l+r)>>1;
    if(points[m][0]<=frame)l=m;
    else r=m;
  }
  const [a,x]=points[l],[b,y]=points[r];
  return x+(y-x)*Math.max(0,Math.min(1,(frame-a)/(b-a)));
}
