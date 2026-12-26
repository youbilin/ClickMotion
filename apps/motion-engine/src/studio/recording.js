import {projectDeliveryTiming} from '../../../../packages/cvcap/src/media-proxy.js';
import {readDeliveryTiming,TIMING_SCHEMA} from '../../../../packages/cvcap/src/timing.js';
import {parseLines} from './timed-lines.mjs';

const $=id=>document.getElementById(id);
export function recordingMarks(seq,clip){
  const asset=seq.assets.find(a=>a.id===clip.asset);
  const data=seq.recordings?.[asset.ref.assetDigest];
  if(!data)return null;
  return projectDeliveryTiming(data,asset.ref,clip);
}

// The grant is local to a specific occurrence and source slice. Never
// substitute a different clip or disclose the unused portion of the index.
export function grantFor(asset,clip){
  return [clip.id,asset.ref.assetDigest,asset.ref.videoStream,asset.ref.startFrame+clip.from,clip.count].join('/');
}
export function actionBrief(t,{offset=0,clipId}={}){
  if(!t.sequence||t.aiScope)throw new Error('SCOPE_MISMATCH');
  if(!Number.isSafeInteger(offset)||offset<0)throw new Error('INVALID_OFFSET');
  const seq=t.sequence,rows=[];
  let at=0,seen=0;
  for(const c of seq.clips){
    const asset=seq.assets.find(a=>a.id===c.asset);
    if((clipId===undefined||c.id===clipId)&&c.actionShare===grantFor(asset,c)){
      const fields=recordingMarks(seq,{...c,at});
      if(fields){
        const ticks=n=>Math.round(n/fields.timeScale);
        const {clicks,gaps}=fields;
        let i=0,j=0;
        while(i<clicks.length||j<gaps.length){
          const click=(clicks[i]??Infinity)<=(gaps[j]?.[0]??Infinity);
          if(seen++>=offset){
            if(rows.length===6)return {projectId:t.id,baseRevision:t.revision,needsReview:true,items:rows,nextOffset:offset+6};
            if(click)rows.push({clipId:c.id,clickMs:ticks(clicks[i])});
            else rows.push({clipId:c.id,gapMs:gaps[j].map((n,k)=>k?Math.ceil(n/fields.timeScale):Math.floor(n/fields.timeScale))});
          }
          if(click)i++;else j++;
        }
      }
    }
    at+=c.count;
  }
  return {projectId:t.id,baseRevision:t.revision,needsReview:true,items:rows,nextOffset:null};
}

export function setupSearch(jump){
  const timing=$('reelTiming'),sub=$('reelSubtitle'),query=$('reelSearch'),note=$('reelNote');
  let serial=0,hits=[],frames,inventory,recording,loading,failed;
  function render(){
    const q=query.value.trim().toLowerCase();
    const filtered=hits.filter(row=>row.text.toLowerCase().includes(q));
    $('reelHits').replaceChildren(...filtered.slice(0,36).map(row=>{
      const b=document.createElement('button');
      b.textContent=(row.from/30).toFixed(2)+'s　'+row.text;
      b.title=row.text;
      b.onclick=()=>jump(row.from,row.to);
      return b;
    }));
    note.textContent=failed|| (loading?'读取中…':hits.length?'匹配 '+filtered.length+' 项，点选定位后加入。'+
      (filtered.length>36?'显示前 36 项，请缩小范围。':''):'可选配套的 .timing.json 或原片 SRT / VTT');
  }
  async function update(){
    const id=++serial;
    failed='';loading=true;hits=[];recording=null;render();
    const index=timing.files[0],subtitle=sub.files[0],digest=inventory.assetDigest;
    const rows=[];
    const span=(from,to,text)=>{
      from=Math.max(0,from);to=Math.min(frames,to);
      if(to>from)rows.push({from,to,text});
    };
    try{
      if(index?.size>524288||subtitle?.size>524288)throw new Error('单个索引或字幕最多 512 KB');
      const [a,b]=await Promise.all([index?.text(),subtitle?.text()]);
      if(id!==serial)return;
      if(index){
        const clean=readDeliveryTiming(JSON.parse(a),digest);
        if(Math.abs(clean.durationMs-frames*1000/30)>100)throw new Error('索引时长与原片不一致');
        recording={...clean,schema:TIMING_SCHEMA,videoSha256:digest};
        for(const ms of clean.clicksMs){
          const frame=Math.floor(ms*.03);
          span(frame-30,frame+60,'点击 · '+(ms/1000).toFixed(2)+'s');
        }
        for(const [l,r] of clean.cameraGapsMs)span(Math.floor(l*.03),Math.ceil(r*.03),'摄像头空档');
      }
      if(subtitle){
        const ref={schema:'clickvideo.media-proxy/1',assetDigest:digest,proxyDigest:digest,
          videoStream:inventory.streams.find(s=>s.kind==='video').streamIndex,audioStream:'mute',fps:30,startFrame:0,frameCount:frames};
        for(const line of parseLines(ref,b,null,10000))span(line.from,line.from+line.count,line.text);
      }
      hits=rows.sort((a,b)=>a.from-b.from);
    }catch(e){if(id===serial)failed='无法读取文件，请检查原片与时间码。'+e.message;}
    finally{if(id===serial){loading=false;render();}}
  }
  timing.onchange=sub.onchange=update;
  query.oninput=render;
  return {
    init(source,count){
      ++serial;inventory=source.inventory;frames=count;
      query.value=timing.value=sub.value='';hits=[];recording=null;loading=false;failed='';
      $('reelFind').open=false;render();
    },
    get(){
      if(loading||failed)throw new Error(failed||'请等待读取完成');
      return recording;
    }
  };
}

export function markTrack(s,clips,len,choose){
  if(!s.recordings)return;
  const row=document.createElement('div'),strip=document.createElement('div'),label=document.createElement('span');
  row.className='track';strip.className='strip recordingStrip';label.textContent='录屏操作';
  let masked=false;
  const columns=new Set();
  function mark(c,tick,end,label){
    const key=Math.floor(1500*tick/(len*1000));
    if(!end&&columns.has(key))return;
    if(!end)columns.add(key);
    const b=document.createElement('button');
    b.className=end?'recGap':'recClick';
    b.title=label+' · '+(tick/30000).toFixed(3)+' s';
    b.setAttribute('aria-label',b.title);
    b.style.left=tick/10/len+'%';
    if(end)b.style.width=(end-tick)/10/len+'%';
    b.onclick=()=>choose(c.id,Math.floor(tick/1000));
    strip.append(b);
  }
  for(const c of clips){
    const m=recordingMarks(s,c);
    if(!m)continue;
    masked||=m.hasRedactions;
    for(const [a,b] of m.gaps)mark(c,a,b,'摄像头空档');
    for(const a of m.clicks)mark(c,a,0,'录屏点击');
  }
  if(masked)label.textContent='录屏 · 遮挡';
  label.title='青色为原始点击，琥珀色为相机空档。操作位置可能已被裁切。遮挡标识只针对原片。';
  if(strip.childElementCount||masked){row.append(label,strip);$('lanes').append(row);}
}
