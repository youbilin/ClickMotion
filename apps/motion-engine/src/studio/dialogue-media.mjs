import {createHash} from 'node:crypto';
import {EVIDENCE_SCHEMA,queryEvidence,proxyCueRange} from '../../../../packages/cvcap/index.js';
import {verifySequence} from './sequence-media.mjs';
import {soundActivity} from './select-media.mjs';

function milliseconds(value){
  const m=/^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/.exec(value);
  if(!m)throw new Error('请检查字幕时间码');
  return ((Number(m[1]??0)*60+Number(m[2]))*60+Number(m[3]))*1000+Number(m[4]);
}

// A plain-text SRT / WebVTT subset. No HTML rendering, sidecar paths or
// subtitle files in the project. Retain only cues intersecting this import.
export function parseLines(ref,text){
  if(typeof text!=='string'||text.length>524288||text.includes('\ufffd'))throw new Error('请用 UTF-8 字幕，最多 512 KB');
  const lines=[];
  for(const block of text.replace(/\r\n?/g,'\n').trim().split(/\n[ \t]*\n+/)){
    const rows=block.trim().split('\n');
    if(/^(WEBVTT|NOTE|STYLE|REGION)(\s|$)/.test(rows[0])&&!block.includes('-->'))continue;
    if(!rows[0].includes('-->'))rows.shift();
    const m=/^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/.exec(rows.shift()?.trim()??'');
    if(!m||rows.some(r=>r.includes('-->')))throw new Error('请检查 SRT / VTT 格式和段间空行');
    const startMs=milliseconds(m[1]),endMs=milliseconds(m[2]);
    if(!(startMs<endMs))throw new Error('字幕结束时间须晚于开始时间');
    const range=proxyCueRange(ref,[startMs,endMs]);
    if(!range)continue;
    const value=rows.join(' ').replace(/<[^<>]*>/g,'')
      .replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&').replace(/\s+/g,' ').trim();
    if(!value||value.length>240||/[\u0000-\u001f\u007f]/.test(value))throw new Error('每条字幕应包含 1–240 个字符');
    lines.push({...range,startMs,endMs,text:value});
    if(lines.length>120)throw new Error('当前窗口最多 120 条字幕');
  }
  if(!lines.length)throw new Error('导入窗口内没有字幕，请使用原片时间码');
  return lines.sort((a,b)=>a.startMs-b.startMs);
}

export async function dialogueMedia(dir,s,{asset,text}={}){
  const a=s?.assets.find(v=>v.id===asset);
  if(!a)throw new Error('请先选择素材');
  const meta=await verifySequence(dir,s);
  const {durationMs}=meta(a);
  const lines=text===undefined?undefined:parseLines(a.ref,text);
  if(lines?.some(l=>l.endMs>durationMs))throw new Error('字幕时间超出原片，请检查时间码');
  return {lines,durationMs,activity:await soundActivity(dir,a)};
}

// Explicitly map public options. Neither the local flag nor an arbitrary
// path, cue ID, analyzer digest or private line count crosses this boundary.
export function readDialogue(t,{offset=0}={}){
  const d=t.sequence?.dialogue;
  if(!d?.lines.some(l=>l.shared===true))throw new Error('DIALOGUE_NOT_SHARED');
  if(!Number.isSafeInteger(offset)||offset<0)throw new Error('INVALID_OFFSET');
  const a=t.sequence.assets.find(v=>v.id===d.asset);
  const analyzer={id:'timed-text',version:'1',inputDigest:createHash('sha256')
    .update(JSON.stringify([a.ref,d.lines])).digest('hex')};
  const records=d.lines.map((l,i)=>({observationId:'cue-'+i,source:'transcript',
    privacyScope:l.shared===true?'summary':'local-only',sourceRangeMs:[l.startMs,l.endMs],
    cueText:l.text,confidence:null,analyzer}));
  const index={schema:EVIDENCE_SCHEMA,kind:'mp4',assetDigest:a.ref.assetDigest,assetId:a.id,
    durationMs:d.durationMs,records};
  const page=queryEvidence(index,{source:'transcript',includeCueText:true,offset});
  return {projectId:t.id,baseRevision:t.revision,
    items:page.items.map(r=>({ms:r.sourceRangeMs,text:r.cueText})),nextOffset:page.nextOffset};
}
