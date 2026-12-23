import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {EVIDENCE_SCHEMA,queryEvidence,proxySourceRange} from '../../../../packages/cvcap/index.js';
import {verifySequence} from './sequence-media.mjs';
import {sha256File} from '../media/inspect-media.mjs';
import {takeLength} from './selects.js';

// Sample only verified, upright proxies. Per frame: fraction of 4x3 tiles
// changed over 200 ms, and stereo RMS above -42 dBFS. No raw data persists.
const settings={width:96,height:54,tileW:4,tileH:3,lag:6,delta:14,db:-42,step:15,takeLength};
const pixels=settings.width*settings.height;
async function decode(file,args){
  const result=await promisify(execFile)('ffmpeg',['-nostdin','-v','error','-i',file,...args,'-'],
    {encoding:'buffer',maxBuffer:8*1024*1024,windowsHide:true,timeout:30000});
  return result.stdout;
}

function activity(pcm,frames){
  const threshold=(32768*10**(settings.db/20))**2;
  return Array.from({length:frames},(_,f)=>{
    let energy=0;
    for(let i=f*6400;i<(f+1)*6400;i+=2)energy+=pcm.readInt16LE(i)**2;
    return energy/3200>=threshold?1:0;
  });
}

export async function soundActivity(dir,a){
  if(a.ref.audioStream==='mute')return null;
  const file=join(dir,a.media);
  const pcm=await decode(file,['-map','0:a:0','-ac','2','-ar','48000','-f','s16le']);
  if(pcm.length<a.ref.frameCount*6400||await sha256File(file)!==a.ref.proxyDigest)
    throw new Error('素材解码不完整或版本已变更');
  return activity(pcm,a.ref.frameCount);
}

function rank(gray,pcm,frames){
  const count=Math.min(frames,takeLength),lag=Math.min(settings.lag,count-1);
  const changes=[],sound=pcm?activity(pcm,frames):[];
  const {width,tileW,tileH}=settings;
  const tiles=new Uint8Array(pixels/(tileW*tileH));
  for(let f=0;f<frames;f++){
    let changed=0;
    tiles.fill(0);
    if(f>=lag)for(let p=0;p<pixels;p++){
      const i=f*pixels+p;
      if(Math.abs(gray[i]-gray[i-lag*pixels])<settings.delta)continue;
      const tile=Math.floor(p/(width*tileH))*(width/tileW)+Math.floor(p%width/tileW);
      if(!tiles[tile]){tiles[tile]=1;changed++;}
    }
    changes.push(changed/tiles.length);
  }
  const mean=(values,from,end)=>values.slice(from,end).reduce((a,b)=>a+b,0)/(end-from);
  const pool=[];
  for(let from=0;;from=Math.min(frames-count,from+settings.step)){
    // No comparison with a frame outside the proposed take.
    const motion=mean(changes,from+lag,from+count);
    const audio=pcm?mean(sound,from,from+count):null;
    pool.push({from,motion:Math.round(motion*100),audio:pcm?Math.round(audio*100):null,
      score:Math.sqrt(motion)*.6+(audio??0)*.4});
    if(from+count===frames)break;
  }
  const picks=[];
  const spacing=Math.max(1,Math.min(60,Math.floor((frames-count)/2)));
  for(const item of pool.sort((a,b)=>b.score-a.score||a.from-b.from)){
    if(picks.every(p=>Math.abs(p.from-item.from)>=spacing))picks.push(item);
    if(picks.length===3)break;
  }
  return picks;
}

async function scan(dir,a,durationMs){
  const file=join(dir,a.media),{ref}=a,n=ref.frameCount;
  const gray=await decode(file,['-map','0:v:0','-vf','scale='+settings.width+':'+settings.height,'-fps_mode','passthrough','-pix_fmt','gray','-f','rawvideo']);
  const pcm=ref.audioStream==='mute'?null:await decode(file,['-map','0:a:0','-ac','2','-ar','48000','-f','s16le']);
  if(gray.length!==n*pixels||pcm&&pcm.length<n*6400||await sha256File(file)!==ref.proxyDigest)
    throw new Error('素材解码不完整或版本已变更');
  const analyzer={id:'proxy-activity',version:'2',inputDigest:createHash('sha256')
    .update(JSON.stringify([ref,settings])).digest('hex')};
  const records=[];
  const picks=rank(gray,pcm,n);
  for(const {from,motion,audio} of picks){
    const {start,end,timeScale}=proxySourceRange(ref,from,Math.min(takeLength,n));
    const sourceRangeMs=[Math.round(start/timeScale),Math.round(end/timeScale)];
    const add=(source,activityPct)=>records.push({observationId:source+'-'+from,source,sourceRangeMs,
      confidence:null,privacyScope:'local-only',analyzer,activityPct});
    add('visual-change',motion);
    if(audio!==null)add('audio-activity',audio);
  }
  const index={schema:EVIDENCE_SCHEMA,assetId:a.id,assetDigest:ref.assetDigest,kind:'mp4',durationMs,records};
  const {items}=queryEvidence(index,{local:true,expected:{assetDigest:ref.assetDigest,analyzer,durationMs}});
  const values=new Map(items.map(v=>[v.observationId,v.activityPct]));
  return {asset:a.id,proxy:ref.proxyDigest,items:picks.map(({from})=>({
    from,motion:values.get('visual-change-'+from),audio:values.get('audio-activity-'+from)??null
  }))};
}

export async function scanSelects(dir,s){
  if(!s)throw new Error('请先创建多段剪辑');
  const meta=await verifySequence(dir,s);
  const groups=[];
  for(const a of s.assets){
    const saved=s.selects?.groups.find(g=>g.asset===a.id&&g.proxy===a.ref.proxyDigest);
    groups.push(saved??await scan(dir,a,meta(a).durationMs));
  }
  return groups;
}
