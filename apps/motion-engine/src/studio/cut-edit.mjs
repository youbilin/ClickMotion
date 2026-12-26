import {proxySourceSlice} from '../../../../packages/cvcap/src/media-proxy.js';
import {assetFor,duration,limit,maxFrames,pictures} from './sequence.js';
import {trackSummary} from './track-marks.js';
import {cameraPath,cameraSummary} from './regions.js';
import {openProject} from './scene.js';

const check=(ok,code)=>{if(!ok)throw new Error(code);};
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const range=c=>[c.at,c.at+c.count];
const hasOnly=(obj,fields)=>obj && Object.keys(obj).length===fields.length && fields.every(k=>Object.hasOwn(obj,k));
const describe=(t,c,detail)=>{
  const seq=t.sequence,a=assetFor(seq,c);
  const uses=seq.clips.filter(v=>assetFor(seq,v).ref.assetDigest===a.ref.assetDigest);
  const camera={};
  for(const aspect of Object.keys(c.camera??{})){
    const summary=cameraSummary(c,aspect);
    camera[aspect]=summary?(detail?summary:summary.region):null;
  }
  const tracking=detail?trackSummary(c):[];
  return {clipId:c.id,...(tracking.length&&{tracking}),...(c.camera&&{camera}),assetId:c.asset,occurrence:uses.findIndex(v=>v.id===c.id)+1,uses:uses.length,
    at:c.at,from:c.from,count:c.count,locked:!!c.locked,...(c.protect&&{regions:c.protect.regions.length})};
};

// Only public edit coordinates for pictures in use. No media paths, source
// timestamps, discarded content, thumbnails or history cross the tool boundary.
export function readCuts(t,{offset=0,clipId}={}){
  check(t.sequence,'SEQUENCE_REQUIRED');
  check(natural(offset),'INVALID_OFFSET');
  const all=pictures(t.sequence).filter(c=>clipId===undefined||c.id===clipId);
  check(all.length,'CLIP_NOT_FOUND');
  return {projectId:t.id,baseRevision:t.revision,fps:30,frames:duration(t),
    clips:all.slice(offset,offset+6).map(c=>describe(t,c,!!clipId)),nextOffset:offset+6<all.length?offset+6:null};
}

// Compute the intervals where a cut's dependencies differ. Adjacent cuts
// from the same source can coincide even when their instance IDs differ.
function pictureChanges(t,next){
  function dependencies(scene){
    const seq=scene.sequence;
    return pictures(seq).flatMap(c=>{
      const a=assetFor(seq,c);
      const slice=proxySourceSlice(a.ref,'video',c.from,c.count);
      const views=['landscape','portrait'].map(aspect=>cameraPath(c,aspect)??Array(c.count).fill(c.crop[aspect]));
      return Array.from({length:c.count},(_,i)=>JSON.stringify([slice.assetDigest,slice.streamIndex,
        slice.timeScale,...views.map(v=>v[i]),slice.start+1000*i]));
    });
  }
  const a=dependencies(t),b=dependencies(next),ranges=[];
  for(let i=0;i<Math.max(a.length,b.length);i++){
    if(a[i]===b[i])continue;
    if(ranges.at(-1)?.[1]===i)ranges.at(-1)[1]++;
    else ranges.push([i,i+1]);
  }
  return ranges;
}

export function reviewCut(studio,request,apply=false){
  const {timeline:t,revision}=studio.getState(),s=t.sequence;
  check(s,'SEQUENCE_REQUIRED');
  check(hasOnly(request,['projectId','baseRevision','cut']),'INVALID_PROPOSAL');
  check(request.projectId===t.id,'PROJECT_MISMATCH');
  check(request.baseRevision===revision,'STALE_REVISION');
  const {cut}=request;
  check(hasOnly(cut,['clipId','assetId','from','count']) && natural(cut.from) &&
    natural(cut.count) && cut.count>0 && cut.count<=limit,'INVALID_CUT');
  const before=pictures(s),index=before.findIndex(c=>c.id===cut.clipId);
  check(index>=0,'CLIP_NOT_FOUND');
  const c=before[index],asset=s.assets.find(a=>a.id===cut.assetId);
  check(asset,'ASSET_NOT_FOUND');
  const end=c.at+c.count,delta=cut.count-c.count,length=duration(t),frames=length+delta;
  const conflicts=[],diff=[],overlap=[];
  const changed=c.asset!==asset.id||c.from!==cut.from||delta!==0;
  const to={...c,asset:asset.id,from:cut.from,count:cut.count};
  const block=(reason,id,at,available)=>conflicts.push({reason,id,at,available,shortBy:Math.max(0,cut.count-available)});
  if(changed){
    diff.push({kind:'video',id:c.id,before:range(c),after:range(to),assetId:asset.id,from:cut.from});
    if(c.locked)block('CLIP_LOCKED',c.id,c.at,0);
  }
  const remaining=Math.max(0,asset.ref.frameCount-cut.from);
  if(cut.count>remaining)block('SOURCE_LIMIT',asset.id,c.at,remaining);
  if(frames>maxFrames(s))block('PROJECT_LIMIT',t.id,maxFrames(s),c.count+maxFrames(s)-length);
  for(const v of before.slice(index+1)){
    if(!delta)break;
    diff.push({kind:'video',id:v.id,before:range(v),after:range(v).map(f=>f+delta)});
    if(v.locked)block('FOLLOWING_LOCKED',v.id,v.at,c.count);
  }
  for(const item of [...s.sounds,...t.shots[0].objects]){
    const kind=item.asset?'audio':'layer';
    const span=kind==='audio'?item:item.span??{at:0,count:length};
    const follows=item.follow && before.slice(index+1).some(v=>v.id===item.follow);
    const move=follows?delta:0;
    const whole=kind==='layer'&&!item.span;
    const stop=span.at+span.count;
    if(move||whole&&delta){
      diff.push({kind,id:item.id,before:range(span),after:[span.at+move,whole?frames:stop+move]});
      if(item.locked)block('FOLLOWING_LOCKED',item.id,span.at,c.count);
    }else if(delta>0&&item.locked&&span.at>=end&&span.at<end+delta){
      block('TIME_LOCKED',item.id,span.at,span.at-c.at);
    }
    if(!whole && (span.at+move<0 || stop+move>frames) ||
      [...(item.keys??[]),...(item.kind==='model'?item.orbit:[])].some(k=>k.frame+move<0||k.frame+move>=frames) || item.entrance>=frames){
      conflicts.push({reason:'OUT_OF_BOUNDS',id:item.id,at:span.at});
    }
    // When the following pictures move, absolute cues keep their time but
    // may now play over different frames all the way to the end.
    if(changed&&!move&&!(whole&&delta)&&span.at<(delta?length:end)&&stop>c.at){
      overlap.push({kind,id:item.id,at:span.at,count:span.count,locked:!!item.locked});
    }
  }
  const report={revision,frames,delta,diff,conflicts,overlap,applied:false};
  if(changed&&c.protect){
    report.regions={count:c.protect.regions.length,action:c.asset===asset.id?'check-range':'remove'};
  }
  if(conflicts.length){
    if(delta>0 && conflicts.every(v=>v.available>=c.count))
      report.suggestedCount=Math.min(...conflicts.map(v=>v.available));
    // A cut crossing an absolute cue is still drawable. Let the creator
    // inspect the mismatch, but never allow it to enter saved history.
    if(apply||conflicts.some(v=>v.reason!=='TIME_LOCKED'))return {report};
  }
  const change=next=>{
    Object.assign(next.sequence.clips[index],{asset:asset.id,from:cut.from,count:cut.count});
    next.sequence.focus=c.id;
  };
  // Run the same link, lock, animation and validation rules on a disposable
  // controller. The real history is touched only after all checks succeed.
  const draft=openProject(t);
  try{if(changed)draft.change(change);}
  catch(err){
    if(!err.caption)throw err;
    conflicts.push(err.caption);
    return {report};
  }
  const preview=draft.getState().timeline;
  const picture=pictureChanges(t,preview);
  const affected=new Set(diff.filter(d=>d.kind==='layer').map(d=>d.id));
  for(const [i,o] of preview.shots[0].objects.entries()){
    if(JSON.stringify(o.layout)!==JSON.stringify(t.shots[0].objects[i].layout))affected.add(o.id);
  }
  report.affected={picture,layers:[...affected],
    audio:delta?[[Math.min(length,frames),Math.max(length,frames)]]:[]};
  if(apply&&changed){
    report.revision=studio.change(change);
    report.applied=true;
  }
  return {report,preview};
}
