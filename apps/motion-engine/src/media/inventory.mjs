import {execFileSync} from 'node:child_process';
import {validateMediaIndex,displaySize,locateMediaFrame,mediaTimeMs} from '../../../../packages/cvcap/index.js';

const decimal=v=>Number.isSafeInteger(v)?String(v):null;
const ratio=v=>/^[1-9]\d*[:/][1-9]\d*$/.test(v)?v.split(/[:/]/):null;
function orientation(s){
  const data=s.side_data_list?.find(d=>d.side_data_type==='Display Matrix');
  const deg=((Number(data?.rotation??s.tags?.rotate??0)%360)+360)%360;
  if(![0,90,180,270].includes(deg))return null;
  if(data){
    const m=data.displaymatrix?.trim().split('\n').flatMap(row=>row.split(':')[1]?.trim().split(/\s+/).map(Number));
    const [a,b]=[[1,0],[0,1],[-1,0],[0,-1]][deg/90];
    if(!m||m.length!==9||[a*65536,-b*65536,0,b*65536,a*65536,0,0,0,1073741824].some((v,i)=>m[i]!==v))return null;
  }
  return deg;
}
function stream(s){
  const kind=s.disposition?.attached_pic?'cover':
    ['video','audio','data','subtitle'].includes(s.codec_type)?s.codec_type:'unknown';
  const common={streamIndex:s.index,kind,codec:s.codec_name||'unknown',default:!!s.disposition?.default,
    timeBase:ratio(s.time_base),startPts:decimal(s.start_pts),durationPts:s.duration_ts>0?decimal(s.duration_ts):null,
    ...(s.tags?.language&&{language:s.tags.language})};
  if(kind==='audio')return {...common,sampleRate:Number(s.sample_rate)||null,channels:s.channels||null,layout:s.channel_layout||null};
  if(kind!=='video')return common;
  const v={...common,rotationDeg:orientation(s),codedSize:[s.width,s.height],
    pixelAspect:s.sample_aspect_ratio?ratio(s.sample_aspect_ratio):['1','1'],
    aspectSource:s.sample_aspect_ratio?'stream':'assumed-square',frameRateMode:'unknown',
    averageRate:ratio(s.avg_frame_rate),colorSpace:s.color_space??null};
  return {...v,displaySize:displaySize(v)};
}
export function inventory(info,assetDigest,durationMs){
  return validateMediaIndex({schema:'clickvideo.media-index/1',assetDigest,assetId:assetDigest.slice(0,16),
    generator:'clickmotion/1',parameters:'ffprobe-streams-v1',
    originUs:decimal(Math.round(Number(info.format?.start_time)*1e6)),durationMs:durationMs||null,
    streams:info.streams.map(stream)});
}

// Seek to the preceding keyframe, inspect a bounded packet window and sort by
// presentation time. No decoding. A partial window cannot imply a frame number.
export function locate(meta,timeMs,bin='ffprobe',timeScale=1){
  if(!Number.isSafeInteger(timeMs)||timeMs<0)throw new Error('INVALID_TIME');
  const ms=timeMs/timeScale;
  const index=meta.inventory;
  const video=index.streams.find(s=>s.kind==='video');
  const {streamIndex,startPts,durationPts}=video;
  if(!startPts||!durationPts||!video.timeBase||index.originUs===null)throw new Error('UNKNOWN_CLOCK');
  const last=String(BigInt(startPts)+BigInt(durationPts));
  if(ms>=mediaTimeMs(index,streamIndex,last)||ms<mediaTimeMs(index,streamIndex,startPts))return null;
  const sec=(Number(index.originUs)/1e6+ms/1000);
  const raw=execFileSync(bin,['-v','error','-select_streams',String(streamIndex),
    '-read_intervals',Math.max(0,sec-1)+'%'+(sec+2),'-show_packets','-show_entries','packet=pts','-of','csv=p=0',meta.filePath],
    {encoding:'utf8',windowsHide:true});
  const pts=raw.trim().split(/\r?\n/).map(row=>row.split(',')[0]).filter(v=>/^-?\d+$/.test(v)&&BigInt(v)<BigInt(last))
    .sort((a,b)=>Number(BigInt(a)-BigInt(b)));
  if(!pts.length)throw new Error('NO_PRESENTATION_TIMESTAMPS');
  const end=sec+2>=Number(index.originUs)/1e6+mediaTimeMs(index,streamIndex,last)/1000?last:pts.pop();
  const match=locateMediaFrame(index,streamIndex,pts,timeMs,end,timeScale);
  if(!match)return null;
  const {offset,...frame}=match;
  return {...frame,streamIndex,...(pts[0]===startPts&&{frameIndex:offset})};
}

export function streamChoice(meta,audioStream){
  const streams=meta.inventory.streams;
  const videos=streams.filter(s=>s.kind==='video'), audio=streams.filter(s=>s.kind==='audio');
  if(videos.length!==1 || !videos[0].displaySize || videos[0].pixelAspect[0]!==videos[0].pixelAspect[1])
    throw new Error('UNSUPPORTED_VIDEO_LAYOUT');
  if(audioStream===undefined){
    if(audio.length>1)throw new Error('SELECT_AUDIO_STREAM');
    audioStream=audio[0]?.streamIndex??'mute';
  }
  if(audioStream!=='mute'&&!audio.some(s=>s.streamIndex===audioStream))throw new Error('INVALID_AUDIO_STREAM');
  const videoStream=videos[0].streamIndex;
  const decisions=streams.map(({streamIndex,kind})=>({streamIndex,kind,
    decision:streamIndex===videoStream||streamIndex===audioStream?'keep':
      kind==='audio'?(audioStream==='mute'?'mute':'not-selected'):'unsupported'}));
  return {videoStream,audioStream,decisions};
}
