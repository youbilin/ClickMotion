import fs from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {createMediaEditSession} from '../media/edit-media.mjs';
import {probeMedia,sha256File} from '../media/inspect-media.mjs';
import {fps} from './scene.js';

const key=()=>randomUUID()+'.mp4';
const requireOk=result=>{
  if(!result.ok) throw new Error(result.error);
  return result;
};

export async function importMovie(req,file){
  const bytes=Number(req.headers['content-length']);
  if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>2**31)throw new Error('请选择 2 GB 以内的 MP4');
  const source=key(), target=file(source);
  try{
    await pipeline(req,fs.createWriteStream(target,{flags:'wx'}));
    const header=Buffer.alloc(12);
    const fd=fs.openSync(target,'r');
    try { fs.readSync(fd,header,0,12,0); } finally { fs.closeSync(fd); }
    if(header.toString('ascii',4,8)!=='ftyp')throw new Error('需要 MP4 容器');
    const meta=await probeMedia(target);
    if(!meta.videoEndMs||meta.inventory.streams.filter(s=>s.kind==='video').length!==1)
      throw new Error('暂仅支持一条视频流');
    return {source,videoEndMs:meta.videoEndMs,inventory:meta.inventory};
  } catch(error){
    fs.rmSync(target,{force:true});
    throw new Error('导入失败，请检查 MP4 格式和视频轨道。',{cause:error});
  }
}

export async function prepareClip({source,videoSha256,audioStream,startMs,endMs,atFrame,bbox,frames=180},file){
  if(!/^[0-9a-f-]{36}\.mp4$/.test(source) || typeof videoSha256!=='string' ||
    !Number.isInteger(frames)||frames<1||frames>5400||![startMs,endMs,atFrame].every(Number.isSafeInteger) || atFrame<0 || startMs<0 || endMs-startMs<100 ||
    (endMs-startMs)*fps>(frames-atFrame)*1000) throw new Error('片段超出时间线，请调整剪口或起始帧');
  const session=await createMediaEditSession({assetPath:file(source)});
  const {draft}=requireOk(session.propose({baseRevision:0,videoSha256,audioStream,outputFps:fps,clips:[{startMs,endMs}]}));
  const cut=key();
  let result=requireOk(await session.renderDraft(draft.draftId,file(cut)));
  let media=cut, focus;
  if(bbox){
    const local=await createMediaEditSession({assetPath:file(cut)});
    focus={kind:'focus',startMs:0,durationMs:Math.min(500,result.outputMeta.videoEndMs),bbox};
    const proposal=requireOk(await local.proposeLocal({baseRevision:0,videoSha256:result.outputMeta.digest,patch:focus}));
    media=key();
    result=requireOk(await local.renderDraft(proposal.draftId,file(media)));
  }
  const {digest,nbFrames,hasAudio}=result.outputMeta;
  if(!nbFrames || atFrame+nbFrames>frames) throw new Error('输出帧数超出时间线');
  return {media,digest,source,videoSha256,audioStream:draft.streams.audioStream,videoStream:draft.streams.videoStream,
    atFrame,startMs,endMs,nbFrames,hasAudio,focus};
}

export async function verifyClip(dir,clip){
  const file=join(dir,clip.media);
  if(fs.lstatSync(file).isSymbolicLink()||await sha256File(file)!==clip.digest)
    throw new Error('视频片段已改变，请重新导入');
  return file;
}
