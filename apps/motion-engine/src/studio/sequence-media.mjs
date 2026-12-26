import {parseLines} from './timed-lines.mjs';
import fs from 'node:fs';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {readDeliveryTiming,TIMING_SCHEMA,planProxyWindows,diagnoseMediaProxy,proxySourceRange,validateMediaProxy,mediaTimeMs} from '../../../../packages/cvcap/index.js';
import {probeMedia,sha256File} from '../media/inspect-media.mjs';
import {locate,streamChoice} from '../media/inventory.mjs';
import {dimensions,duration,limit,checkReel,framing,assetFor,sourcesAt,includesFrame} from './sequence.js';

import {soundCurve,gainAt} from './audio-mix.js';
import {clipAt,cameraPath} from './regions.js';
import {definition,sampleMotion,forFormat} from './motion.js';

const run=args=>promisify(execFile)('ffmpeg',['-nostdin','-n','-v','error',...args],{windowsHide:true});
const file=(dir,key)=>{
  if(typeof key!=='string'||!/^[0-9a-f-]{36}\.mp4$/.test(key))throw new Error('素材编号无效');
  const name=join(dir,key);
  if(fs.lstatSync(name,{throwIfNoEntry:false})?.isSymbolicLink())throw new Error('不支持链接');
  return name;
};
const hash=name=>fs.existsSync(name)?sha256File(name):null;
const messages={SOURCE_CHANGED:'原片已更换',SOURCE_MISSING:'原片缺失',PROXY_CHANGED:'预览副本已更换',PROXY_MISSING:'预览副本缺失'};
function checkWindow(meta,start,count){
  const video=meta.inventory.streams.find(s=>s.kind==='video');
  const first=video.startPts!==null && video.timeBase && meta.inventory.originUs!==null?
    mediaTimeMs(meta.inventory,video.streamIndex,video.startPts):null;
  if(first===null || !Number.isSafeInteger(start)|| start<0 || first*30>start*1000 ||
    !Number.isSafeInteger(count)||count<1||count>limit||(start+count)*1000>meta.videoEndMs*30)
    throw new Error('请在原片有效画面内选择不超过 30 秒的窗口');
}

// Normalize once on the container grid. In particular, do not reset audio
// and video PTS independently before resolving a late stream or a VFR cut.
const videoCut=(start,count)=>`fps=fps=30:start_time=0:round=up,trim=start_frame=${start}:end_frame=${start+count},setpts=PTS-STARTPTS`;
const audioCut=(start,count)=>'aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,apad,'+
  `atrim=start_sample=${start*1600}:end_sample=${(start+count)*1600},asetpts=PTS-STARTPTS`;
// Bind the selected source, window and stream IDs to the hashed proxy
// itself. A valid stream number from a different edit must not pass.
function binding({assetDigest,videoStream,audioStream,startFrame,frameCount}){
  return ['clickmotion/1',assetDigest,videoStream,audioStream,startFrame,frameCount,30].join('/');
}
async function readBinding(name){
  const result=await promisify(execFile)('ffprobe',['-v','error','-show_entries','format_tags=comment',
    '-of','default=nokey=1:noprint_wrappers=1',name],{windowsHide:true});
  return result.stdout.trim();
}
const encode=['-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart'];
// Seek to a whole second before the desired frame. Both streams keep the
// same origin and get a short preroll for decoding and audio resampling.
function inputAt(frame){
  const seek=frame>=900?Math.floor(frame/30)-3:0;
  return {args:seek?['-ss',String(seek)]:[],offset:frame-seek*30};
}

export async function prepareWindow(dir,data){
  const original=file(dir,data.source);
  return encodeWindow(dir,data,await probeMedia(original),true);
}
async function encodeWindow(dir,{source,assetDigest,name,startFrame,frameCount,audioStream},meta,verify){
  const original=file(dir,source);
  if(meta.digest!==assetDigest)throw new Error('原片已更换');
  if(audioStream===undefined)throw new Error('请选择声音或静音');
  const {videoStream}=streamChoice(meta,audioStream);
  checkWindow(meta,startFrame,frameCount);
  const media=randomUUID()+'.mp4',target=file(dir,media);
  try{
    const {args,offset}=inputAt(startFrame);
    const audio=audioStream==='mute'?[]:['-map','0:'+audioStream,'-af',audioCut(offset,frameCount),'-c:a','aac'];
    await run([...args,'-i',original,'-map','0:'+videoStream,'-vf',videoCut(offset,frameCount)+
      ",scale=w='min(960,iw)':h='min(960,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
      ...audio,'-metadata','comment='+binding({assetDigest,videoStream,audioStream,startFrame,frameCount}),...encode,'-preset','veryfast','-crf','18','-g','15',target]);
    const proxy=await probeMedia(target);
    if(proxy.nbFrames!==frameCount || proxy.hasAudio!==(audioStream!=='mute') || verify&&await hash(original)!==assetDigest)
      throw new Error('预览帧数、音轨或原片版本不一致');
    const ref=validateMediaProxy({schema:'clickvideo.media-proxy/1',assetDigest,proxyDigest:proxy.digest,
      videoStream,audioStream,startFrame,frameCount,fps:30},meta.inventory);
    if(await readBinding(target)!==binding(ref))throw new Error('未能写入预览副本的来源');
    return {id:randomUUID(),source,media,size:[meta.width,meta.height],name:String(name||'素材').trim().slice(0,80),ref};
  }catch(e){fs.rmSync(target,{force:true});throw e;}
}

export async function prepareReel(dir,data,cancelled=()=>false){
  const {source,assetDigest,audioStream,ranges,handles=30,name}=data;
  const original=file(dir,source),meta=await probeMedia(original);
  if(meta.digest!==assetDigest)throw new Error('原片已更换');
  const frames=Math.floor(meta.videoEndMs*30/1000);
  const plan=planProxyWindows(ranges,{frames,windowFrames:limit,handles});
  checkReel(null,plan.windows.length,plan.cuts.length,audioStream==='mute'?0:plan.cuts.length,plan.frames);
  const {videoStream}=streamChoice(meta,audioStream);
  const recording=data.recording?{...readDeliveryTiming(data.recording,assetDigest),schema:TIMING_SCHEMA,videoSha256:assetDigest}:null;
  const lines=data.subtitles===undefined?null:parseLines({
    schema:'clickvideo.media-proxy/1',assetDigest,proxyDigest:assetDigest,videoStream,audioStream,
    fps:30,startFrame:0,frameCount:frames
  },data.subtitles,ranges);
  const assets=[];
  try{
    for(const w of plan.windows){
      if(cancelled())throw new Error('已取消分窗');
      const label=String(name||'素材').slice(0,58)+' · '+(w.startFrame/30).toFixed(2)+'s';
      assets.push(await encodeWindow(dir,{...w,source,assetDigest,audioStream,name:label},meta,false));
    }
    if(cancelled()||await hash(original)!==assetDigest)throw new Error('已取消或原片发生变化');
    const dialogue=lines&&{asset:assets[0].id,proxy:assets[0].ref.proxyDigest,sourceWide:true,
      durationMs:meta.videoEndMs,lines,versions:[[],[]]};
    return {assets,cuts:plan.cuts,dialogue,recording};
  }catch(err){
    for(const a of assets)fs.rmSync(file(dir,a.media),{force:true});
    throw err;
  }
}

export async function verifySequence(dir,seq){
  const hashes=new Map(),metadata=new Map();
  for(const a of seq.assets){
    const original=file(dir,a.source),proxy=file(dir,a.media);
    if(!metadata.has(original))metadata.set(original,
      fs.existsSync(original)?await probeMedia(original).catch(()=>null):null);
    const meta=metadata.get(original);
    if(!hashes.has(proxy))hashes.set(proxy,await hash(proxy));
    const issues=diagnoseMediaProxy(a.ref,{assetDigest:meta?.digest??await hash(original),proxyDigest:hashes.get(proxy)});
    if(issues.length)throw new Error(a.name+' · '+issues.map(code=>messages[code]).join('，'));
    if(!meta)throw new Error(a.name+' · 原片无法读取');
    if(a.size&&(a.size[0]!==meta.width||a.size[1]!==meta.height))throw new Error('原片尺寸不一致');
    validateMediaProxy(a.ref,meta.inventory);
    if(await readBinding(proxy)!==binding(a.ref))throw new Error(a.name+' · 预览副本与原片剪口或选轨不一致');
    streamChoice(meta,a.ref.audioStream);
    checkWindow(meta,a.ref.startFrame,a.ref.frameCount);
  }
  return a=>metadata.get(file(dir,a.source));
}

export async function traceFrame(dir,t,frame){
  if(!t.sequence || !Number.isInteger(frame)||frame<0||frame>=duration(t))throw new Error('成片帧号无效');
  const meta=await verifySequence(dir,t.sequence);
  return sourcesAt(t.sequence,frame).map(({asset,offset,id,kind})=>{
    const {ref,name}=asset;
    const {start,timeScale}=proxySourceRange(ref,offset);
    const sourceMs=start/timeScale;
    const base={id,kind,name,sourceMs,version:ref.assetDigest.slice(0,12)};
    if(kind==='audio'){
      const c=t.sequence.sounds.find(s=>s.id===id);
      const gain=Math.round(gainAt(soundCurve(t.sequence,c),frame-c.at+.5)*1000)/10;
      return {...base,stream:ref.audioStream,gain};
    }
    const hit=locate(meta(asset),start,'ffprobe',timeScale);
    if(!hit)throw new Error('此处没有可确认的原画');
    return {...base,stream:ref.videoStream,pts:hit.pts,startMs:hit.startMs,endMs:hit.endMs};
  });
}

// Match Web Audio's piecewise linear ramps, even when a timeline frame
// falls inside an audio packet. A balanced expression limits parser depth.
function volumeFilter(seq,c){
  const points=soundCurve(seq,c);
  if(points.length===2&&points[0][1]===points[1][1])return 'volume='+points[0][1];
  function expression(l,r){
    if(r-l===1){
      const [a,x]=points[l],[b,y]=points[r];
      if(x===y)return x.toFixed(10);
      return x.toFixed(10)+'+(n-'+a*1600+')*('+((y-x)/((b-a)*1600)).toFixed(15)+')';
    }
    const m=(l+r)>>1;
    return 'if(lt(n,'+points[m][0]*1600+'),'+expression(l,m)+','+expression(m,r)+')';
  }
  return "aeval=exprs='val(ch)*("+expression(0,points.length-1)+")':c=same";
}

// Retain only transparent overlays, in this process. A replacement with
// identical layers and timing can skip the entire browser painting pass.
const overlays=new Map(),maxBytes=32*1024*1024;
let bytes=0;
function remember(key,png){
  if(png.length>maxBytes||overlays.has(key))return;
  while(bytes+png.length>maxBytes){
    const first=overlays.keys().next().value;
    bytes-=overlays.get(first).length;
    overlays.delete(first);
  }
  overlays.set(key,png);
  bytes+=png.length;
}

// On this filter "on" starts at 1 per trimmed branch. Use a balanced
// decision tree (depth <= 10 for 900 frames) and share equal runs.
// The graph goes to a file, never to the Windows command line.
function coordinate(values,start=0,end=values.length){
  if(end-start===1)return values[start];
  const mid=(start+end)>>1;
  const a=coordinate(values,start,mid),b=coordinate(values,mid,end);
  return a===b?a:`if(lte(on,${mid}),${a},${b})`;
}

function cameraFilter(path,w,h){
  const axis=(dim,offset,size,edge)=>"'"+dim+'*'+coordinate(path.map(p=>
    ((p[offset]+edge)/p[size]).toFixed(9)))+"'";
  const l=axis('W','x','sw',0),r=axis('W','x','sw',w);
  const t=axis('H','y','sh',0),b=axis('H','y','sh',h);
  // Sample the original at fractional coordinates. Transform before
  // reducing to output size, preserving detail inside the chosen view.
  return `perspective=${l}:${t}:${r}:${t}:${l}:${b}:${r}:${b}:eval=frame:interpolation=cubic,scale=${w}:${h}`;
}

// Encode from originals. Only the transparent graphics pass crosses
// Chromium. Repeated static overlays share a single PNG on disk.
export async function renderSequence(dir,t,tmp,movie,page,meta,stats={}){
  const seq=t.sequence,[w,h]=dimensions(t);
  const cache=new Map(),missing=[],links=[];
  const objects=t.shots[0].objects;
  const hashLayer=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  // Repositioning a portrait title cannot change an existing landscape
  // overlay. Width already separates the two render targets below.
  const fingerprints=new Map(objects.map(o=>{
    const style=o.layout?.[seq.aspect];
    return [o,hashLayer({...o,layout:style&&{...style,cuts:undefined}})];
  }));
  function fingerprint(o,f){
    const moving=o.keys.length||(o.kind==='model'&&(o.orbit.length||o.animation>=0))||f-(o.span?.at??0)<o.entrance;
    const cuts=o.layout?.[seq.aspect]?.cuts;
    const offset=cuts?.[clipAt(t,f).c.id];
    const key=fingerprints.get(o)+(moving?'/'+f:'')+(offset?'/cut/'+offset.dx+'/'+offset.dy:'');
    if(o.kind!=='component')return key;
    const d=definition(t,o);
    // Include the shared definition's actual visual contribution. Holds can
    // reuse one PNG while a changed default invalidates only affected frames.
    return key+'/'+hashLayer([d.width,d.height,sampleMotion(d,forFormat(o,seq.aspect),f)]);
  }
  Object.assign(stats,{painted:0,reused:0,linked:0});
  // Fingerprint the actual typeset glyphs and placement from the export
  // canvas. A new cut or a tracked area can change placement without edits.
  const captions=seq.captions?.burn?(await page.evaluate(()=>window.captionInk()))
    .map(({at,count,...ink})=>({at,count,key:hashLayer(ink)})):[];
  for(let f=0;f<duration(t);f++){
    const deps=objects.filter(o=>!o.span||includesFrame(o.span,f))
      .map(o=>fingerprint(o,f)).concat(captions.filter(c=>includesFrame(c,f)).map(c=>'cc/'+c.key)).join(',');
    const key=t.id+'/'+w+'/'+createHash('sha256').update(deps).digest('hex');
    const png=join(tmp,f+'.png');
    if(cache.has(key)){links.push([cache.get(key),png]);continue;}
    cache.set(key,png);
    // Consume every hit before admitting misses. Otherwise an edited intro
    // can evict the entire unchanged ending before we ever reach it.
    const data=overlays.get(key);
    if(data){
      fs.writeFileSync(png,data);
      stats.reused++;
    }else missing.push({key,f,png});
  }
  for(const {key,f,png} of missing){
    const encoded=await page.evaluate(i=>window.renderAt(i),f);
    const data=Buffer.from(encoded,'base64');
    remember(key,data);
    fs.writeFileSync(png,data);
    stats.painted++;
  }
  for(const [from,to] of links)fs.linkSync(from,to);
  stats.linked=links.length;
  const args=[],filters=[],visual=[],sound=[];
  // Separate input branches keep repeated ranges independent.
  let i=0;
  for(const c of seq.clips){
    const a=assetFor(seq,c),m=meta(a),r=a.ref;
    const {sw,sh,x,y}=framing(m.width,m.height,w,h,c.crop[seq.aspect]);
    const path=cameraPath(c,seq.aspect);
    const view=path?cameraFilter(path,w,h):`scale=${sw}:${sh},crop=${w}:${h}:${x}:${y}`;
    // Strip the input matrix once and rotate pixels explicitly. Some muxers
    // otherwise copy the first input's rotation onto the composed canvas.
    const rotation=m.inventory.streams.find(s=>s.kind==='video').rotationDeg;
    const turn=['','transpose=cclock,','hflip,vflip,','transpose=clock,'][rotation/90];
    const input=inputAt(r.startFrame+c.from);
    args.push(...input.args,...(rotation?['-display_rotation:'+r.videoStream,'0']:[]),'-i',m.filePath);
    filters.push(`[${i}:${r.videoStream}]${turn}${videoCut(input.offset,c.count)},`+
      `${view},setsar=1,format=yuv420p[v${i}]`);
    visual.push(`[v${i++}]`);
  }
  for(const c of seq.sounds.filter(c=>c.gain)){
    const a=assetFor(seq,c),r=a.ref;
    const input=inputAt(r.startFrame+c.from);
    args.push(...input.args,'-i',meta(a).filePath);
    filters.push(`[${i}:${r.audioStream}]`+audioCut(input.offset,c.count)+
      `,${volumeFilter(seq,c)},adelay=${c.at*1600}S:all=1[a${i}]`);
    sound.push(`[a${i++}]`);
  }
  // Concat rounds each clip boundary to microseconds. Rebuild the exact
  // frame grid BEFORE framesync or a short cut can reuse the previous PNG.
  filters.push(visual.join('')+`concat=n=${visual.length}:v=1:a=0,settb=1/30,setpts=N[base]`,
    `[base][${i}:v]overlay=shortest=1[out]`);
  if(sound.length)filters.push(sound.join('')+`amix=inputs=${sound.length}:normalize=0,apad,atrim=end_sample=${duration(t)*1600}[mix]`);
  const graph=filters.join(';'),script=join(tmp,'sequence.ffgraph');
  const useFile=graph.length>12000||args.join(' ').length+graph.length>24000;
  if(useFile)fs.writeFileSync(script,graph);
  await run([...args,'-framerate','30','-i',join(tmp,'%d.png'),
    ...(useFile?['-/filter_complex',script]:['-filter_complex',graph]),
    '-map','[out]',...(sound.length?['-map','[mix]','-c:a','aac','-b:a','192k']:[]),
    ...encode,'-r','30','-fps_mode','cfr','-crf','16','-preset','veryfast',movie]);
  const check=await probeMedia(movie);
  if(check.nbFrames!==duration(t)||check.width!==w||check.height!==h||check.hasAudio!==!!sound.length||
    check.fps!==30||check.videoEndMs!==Math.round(duration(t)*1000/30))
    throw new Error('导出画面帧数、画幅或音轨不符 · '+[check.nbFrames,check.width,check.height,check.hasAudio,check.fps,check.videoEndMs].join(' / '));
  await verifySequence(dir,seq);
}
