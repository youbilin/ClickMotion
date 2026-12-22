import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {phone,streams,db,pcm,ff} from './phone-fixture.mjs';
import {inspectMedia,sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {handleToolCall} from '../apps/motion-engine/mcp/server.mjs';

function work(t){
  const root=process.env.STUDIO_RESULTS||os.tmpdir();
  const dir=fs.mkdtempSync(path.join(root,'phone-'));
  if(!process.env.STUDIO_RESULTS)t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function timestamps(file){
  return JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-of','json',
    '-show_frames','-show_entries','frame=pts_time',file])).frames.map(f=>f.pts_time);
}
function marker(audio,ms){
  let first=ms-80;
  for(;first<ms+80;first++){
    const at=first*48;
    if(Array.from({length:48},(_,i)=>Math.abs(audio.readInt16LE((at+i)*2))).some(n=>n>800))break;
  }
  assert.ok(Math.abs(first-ms)<=33,'tone resumed at '+first+' vs '+ms);
}
const focus={kind:'focus',startMs:500,durationMs:400,bbox:{nx:0,ny:0,nw:.2,nh:.2}};
const clips=[{startMs:200,endMs:1700}];
const call=(assetPath,workspaceDir)=>async(action,args={})=>(await handleToolCall('edit_media',
  {action,workspaceDir,assetPath,...args})).structuredContent;

test('VFR inventory and time lookup stay inside the inspection grant without sending images',async t=>{
  const dir=work(t),assetPath=phone(dir);
  const inspect=(action,timeMs,authScope={allowed:true})=>inspectMedia({action,timeMs,authScope,assetPath,ffmpegBin:'never-run'});
  assert.equal((await inspect('inventory',0,{})).error,'AUTH_DENIED');
  assert.equal((await inspect('inventory',0,{allowed:true,assetDigest:'stale'})).error,'SOURCE_CHANGED');
  const info=await inspect('inventory');
  assert.equal(info.sentImages,0);
  const {streams:s}=info.inventory;
  assert.deepEqual(s.map(t=>t.streamIndex),[0,1,2]);
  assert.deepEqual(s[0].codedSize,[320,180]);assert.deepEqual(s[0].displaySize,[180,320]);
  assert.equal(info.inventory.durationMs,2000);
  assert.equal((await inspect('locate',999)).frame.frameIndex,29);
  assert.equal((await inspect('locate',1000)).frame.frameIndex,30);
  assert.equal((await inspect('locate',1900)).frame,null);
  for(const timeMs of [999,1000]){
    const detail=await inspectMedia({assetPath,action:'detail',timeMs,outDir:dir,
      authScope:{allowed:true,allowImages:true},clientCapabilities:{vision:true}});
    const pixel=ff(['-i',detail.framePath,'-vf','crop=2:2:92:176','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.equal(pixel[0]>200,timeMs===1000);
  }
});

test('Choose exactly one of two real signals or mute across cut, original and focus with reopen',async t=>{
  const dir=work(t),assetPath=phone(dir),videoSha256=await sha256File(assetPath);
  const pts=timestamps(assetPath);
  for(const audioStream of [1,2,'mute']){
    const edit=call(assetPath,path.join(dir,'ws-'+audioStream));
    const opts={baseRevision:0,videoSha256,audioStream};
    assert.equal((await edit('propose',{clips})).error,'SELECT_AUDIO_STREAM');
    assert.equal((await edit('patch',{...opts,audioStream:9,patch:focus})).error,'INVALID_AUDIO_STREAM');
    assert.equal((await edit('export',{outputPath:path.join(dir,'no.mp4')})).error,'SELECT_AUDIO_STREAM');
    const proposal=await edit('propose',{...opts,clips,outputFps:30});
    assert.equal(proposal.draft.streams.audioStream,audioStream);
    const patch=await edit('patch',{...opts,patch:focus});
    const check=async(kind,draftId)=>{
      const outputPath=path.join(dir,kind+'-'+audioStream+'.mp4');
      const rendered=await edit(draftId?'render':'export',{draftId,outputPath});
      assert.equal(rendered.ok,true,JSON.stringify(rendered.error));
      const s=streams(outputPath);
      assert.equal(s.length,audioStream==='mute'?1:2);
      if(audioStream!=='mute'){
        const samples=pcm(outputPath),gain=db(samples);
        assert.ok(audioStream===1?gain<-30:gain>30,String(gain));
        marker(samples,kind==='cut'?800:1000);
      }
      assert.equal(s[0].nb_frames,'45');
      if(kind==='cut')assert.equal(+s[0].duration,1.5);
      else assert.deepEqual(timestamps(outputPath),pts);
      if(audioStream===2){
        const raw=ff(['-i',outputPath,'-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','-']);
        const pixel=(f,x,y)=>[...raw.subarray(((f*320+y)*180+x)*3,((f*320+y)*180+x)*3+3)];
        const bright=(x,y)=>pixel(0,x,y).map(v=>v>200?1:0).join('');
        assert.deepEqual([bright(4,4),bright(175,4),bright(4,315),bright(175,315)],['010','110','100','001']);
        const first=Array.from({length:45},(_,f)=>pixel(f,92,176)[0]).findIndex(v=>v>220);
        assert.equal(first,kind==='cut'?24:30);
        if(kind==='focus'){
          for(const f of [14,16,26,27])assert.equal(pixel(f,53,4)[1]>200,f>=15&&f<27);
        }
      }
    };
    await check('cut',proposal.draft.draftId);
    await check('focus',patch.draftId);
    assert.equal((await edit('select',opts)).revision,1);
    await check('full');
    assert.equal((await edit('apply',{draftId:patch.draftId})).error,'DRAFT_STALE');
    const current=await edit('patch',{videoSha256,baseRevision:1,patch:focus});
    assert.equal((await edit('apply',{draftId:current.draftId})).revision,2);
    assert.equal((await edit('undo')).activeClips[0].patches,undefined);
    assert.equal((await edit('redo')).activeClips[0].audioStream,audioStream);
    assert.equal((await edit('export',{outputPath:path.join(dir,'full-'+audioStream+'.mp4')})).error,'EXPECTED_NEW_MP4');
  }
  assert.equal(await sha256File(assetPath),videoSha256);
});

test('A late track retains the common clock when copied or trimmed',async t=>{
  const dir=work(t),assetPath=phone(dir,true),edit=call(assetPath,dir);
  const videoSha256=await sha256File(assetPath);
  const opts={baseRevision:0,videoSha256,audioStream:2};
  const full=path.join(dir,'full.mp4'),cut=path.join(dir,'cut.mp4');
  const result=await edit('cut',{...opts,clips:[{startMs:0,endMs:1700}],outputPath:cut});
  assert.ok(result.ok);
  assert.equal((await edit('select',opts)).revision,1);
  assert.ok((await edit('export',{outputPath:full})).ok);
  const start=f=>Number(streams(f).at(-1).start_time);
  assert.ok(Math.abs(start(assetPath)-.12)<.005);
  assert.ok(Math.abs(start(full)-start(assetPath))<.005);
  const samples=pcm(cut);
  assert.ok(samples.subarray(0,100*96).every(b=>b===0));
  marker(samples,1000);
});
