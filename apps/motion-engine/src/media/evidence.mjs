import {createHash} from 'node:crypto';
import {EVIDENCE_SCHEMA, queryEvidence} from '../../../../packages/cvcap/src/evidence.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const settings = {sampleFps:5,blockSize:8,threshold:30,maxAnalysisWidth:320};
const fail = error => ({ok:false,error,sentImages:0});

// One in-memory cache per host task. The caller always verifies the live
// digest, expiration and recipient, including on a warm lookup.
export async function evidencePage(meta, query, detect, rehash) {
  const {offset=0,startMs=0,endMs=meta.durationMs,observationId,version,scope,cache} = query;
  const {durationMs,digest,inventory:{streams}} = meta;
  const video = streams.filter(s=>s.kind==='video');
  if(video.length!==1 || !video[0].displaySize || !durationMs) return fail('UNSUPPORTED_VIDEO_LAYOUT');
  if(![offset,startMs,endMs].every(n=>Number.isSafeInteger(n)&&n>=0) ||
    startMs>=endMs || endMs>durationMs || (observationId!==undefined &&
    (typeof observationId!=='string'||!/^obs-[0-9]{2,12}$/.test(observationId)||offset!==0)))
    return fail('INVALID_RANGE');
  const analyzer={id:'block-change',version:'1',inputDigest:hash([digest,video[0].streamIndex,settings])};
  const pointer=hash([scope,digest,analyzer]).slice(0,20);
  if((offset || observationId!==undefined || version!==undefined) && version!==pointer)
    return fail('EVIDENCE_VERSION_REQUIRED');
  const hit=cache?.version===pointer;
  let index=hit ? cache.index : null;
  if(!hit){
    const visual=await detect(settings);
    const records=visual.changes.filter(c=>c.timeMs<durationMs).map(({observationId,timeMs,region})=>({
      observationId,source:'visual-change',sourceRangeMs:[timeMs,Math.min(durationMs,timeMs+1000/settings.sampleFps)],
      confidence:null,privacyScope:'summary',analyzer,
      region:{...region,w:Math.min(region.w,1-region.x),h:Math.min(region.h,1-region.y)}
    }));
    index={schema:EVIDENCE_SCHEMA,assetId:meta.inventory.assetId,assetDigest:digest,kind:'mp4',durationMs,records};
  }
  if(await rehash()!==digest)return fail('SOURCE_CHANGED');
  const {items,total,nextOffset}=queryEvidence(index,{expected:{assetDigest:digest,analyzer,durationMs},
    startMs,endMs,offset,observationId});
  if(cache&&!hit)Object.assign(cache,{version:pointer,index});
  if(observationId!==undefined&&!total)return fail('EVIDENCE_NOT_FOUND');
  return {ok:true,version:pointer,durationMs,display:video[0].displaySize,
    audioTracks:streams.filter(s=>s.kind==='audio').length,videoEndMs:meta.videoEndMs,
    source:'visual-change',analyzer:'block-change/1',sampleFps:settings.sampleFps,
    clock:'source-ms',confidence:null,result:'needs-review',cacheHit:hit,total,nextOffset,sentImages:0,
    candidates:items.map(({observationId:id,sourceRangeMs:reviewMs,region})=>
      ({id,reviewMs,...(observationId&&{region,parameters:settings})}))};
}
