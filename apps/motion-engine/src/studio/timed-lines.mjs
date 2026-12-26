import {proxyCueRange} from '../../../../packages/cvcap/src/media-proxy.js';

function milliseconds(value){
  const m=/^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/.exec(value);
  if(!m)throw new Error('请检查字幕时间码');
  return ((Number(m[1]??0)*60+Number(m[2]))*60+Number(m[3]))*1000+Number(m[4]);
}

// A plain-text SRT / WebVTT subset. No HTML rendering, sidecar paths or
// subtitle files in the project. Retain only cues intersecting this import.
export function parseLines(ref,text,ranges,max=120){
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
    if(!range||ranges&&!ranges.some(([a,b])=>a*1000<endMs*ref.fps&&b*1000>startMs*ref.fps))continue;
    const value=rows.join(' ').replace(/<[^<>]*>/g,'')
      .replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&').replace(/\s+/g,' ').trim();
    if(!value||value.length>240||/[\u0000-\u001f\u007f]/.test(value))throw new Error('每条字幕应包含 1–240 个字符');
    lines.push({...range,startMs,endMs,text:value});
    if(lines.length>max)throw new Error('当前窗口最多 '+max+' 条字幕');
  }
  if(!lines.length)throw new Error('导入窗口内没有字幕，请使用原片时间码');
  return lines.sort((a,b)=>a.startMs-b.startMs);
}
