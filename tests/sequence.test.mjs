import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import os from 'node:os';
import {phone,ff,pcm,db,streams} from './phone-fixture.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {appendAsset,duration,sourcesAt} from '../apps/motion-engine/src/studio/sequence.js';
import {project,layer,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {prepareWindow,traceFrame,verifySequence} from '../apps/motion-engine/src/studio/sequence-media.mjs';
import {exportMovie} from '../apps/motion-engine/src/studio/export.mjs';

test('VFR proxies, one original reused twice, independent audio, history and stale references',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'cm-seq-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const source=crypto.randomUUID()+'.mp4',file=join(dir,source);
  fs.renameSync(phone(dir),file);
  const assetDigest=await sha256File(file);
  const data={source,assetDigest,name:'phone',startFrame:3,frameCount:54,audioStream:2};
  await assert.rejects(prepareWindow(dir,{...data,audioStream:8}),/INVALID_AUDIO/);
  await assert.rejects(prepareWindow(dir,{...data,frameCount:60}),/30/);
  const asset=await prepareWindow(dir,data),scene=project();
  appendAsset(scene,asset,0,27);
  appendAsset(scene,asset,27,25,false);
  const seq=scene.sequence;
  seq.sounds[0].count=36;
  assert.equal(duration(scene),52);
  const mismatched=structuredClone(seq);
  mismatched.assets[0].ref.audioStream=1;
  await assert.rejects(verifySequence(dir,mismatched),/选轨不一致/);
  const moved=structuredClone(seq);
  moved.assets[0].ref.startFrame=2;
  await assert.rejects(verifySequence(dir,moved),/剪口/);
  assert.deepEqual(sourcesAt(seq,27).map(c=>c.sourceFrame),[30,30]);
  assert.deepEqual(sourcesAt(seq,36).map(c=>c.kind),['video']);
  assert.equal((await traceFrame(dir,scene,27))[0].startMs,1000);
  assert.equal((await traceFrame(dir,scene,28))[0].startMs,1000);
  assert.equal((await traceFrame(dir,scene,26))[0].id,seq.clips[0].id);
  assert.equal((await traceFrame(dir,scene,27))[0].id,seq.clips[1].id);
  const ctl=openProject(scene);
  assert.throws(()=>ctl.change(t=>t.sequence.sounds[0].count=53),/声音/);
  assert.throws(()=>ctl.change(t=>t.sequence.clips[1].from=30),/入点/);
  ctl.change(t=>t.sequence.clips[1].crop.portrait=[25,50]);
  ctl.change(t=>t.sequence.sounds[0].gain=20);
  const next=openProject(JSON.parse(JSON.stringify(ctl.serialize())));
  assert.equal(next.undo().timeline.sequence.sounds[0].gain,80);
  assert.deepEqual(next.redo().timeline.sequence.clips[1].crop,{landscape:[50,50],portrait:[25,50]});
  const out=join(dir,'test.mp4');
  await exportMovie(scene,out);
  const [movie]=streams(out);
  assert.equal(movie.nb_frames,'52');
  assert.equal(movie.avg_frame_rate,'30/1');
  assert.equal(movie.duration,'1.733333');
  const audio=pcm(out);
  assert.ok(db(audio)>30);
  assert.ok(audio.subarray(2*1600*40).every(v=>v===0));
  const frames=ff(['-i',out,'-vf',"select='eq(n,26)+eq(n,27)+eq(n,28)+eq(n,29)',crop=2:2:746:466",
    '-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-']);
  assert.deepEqual([0,1,2,3].map(i=>frames[i*12]>210),[false,true,true,false]);
  assert.equal(await sha256File(file),assetDigest);
  const muted=structuredClone(scene);
  muted.sequence.sounds[0].gain=0;
  const silent=join(dir,'silent.mp4');
  await exportMovie(muted,silent);
  assert.deepEqual(streams(silent).map(s=>[s.codec_type,s.duration]),[['video','1.733333']]);
  fs.appendFileSync(join(dir,asset.media),'changed');
  await assert.rejects(verifySequence(dir,seq),/预览副本已更换/);
  fs.appendFileSync(file,'changed');
  await assert.rejects(exportMovie(scene,join(dir,'error.mp4')),/原片已更换/);
  assert.equal(fs.existsSync(join(dir,'error.mp4')),false);
  fs.unlinkSync(file);
  await assert.rejects(verifySequence(dir,seq),/原片缺失/);
});

test('three cuts preserve chosen streams through overlapping J and L edits and portrait export',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'cm-mix-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const scene=project();
  for(const [i,color] of ['red','green','blue'].entries()){
    const source=crypto.randomUUID()+'.mp4',file=join(dir,source);
    ff(['-f','lavfi','-i','color='+color+':s=320x180:r=30:d=2','-f','lavfi','-i',
      'sine=f='+(i===0?440:880)+':r=48000:d=2','-c:v','libx264','-c:a','aac',file]);
    const asset=await prepareWindow(dir,{source,assetDigest:await sha256File(file),name:color,
      startFrame:0,frameCount:60,audioStream:1});
    appendAsset(scene,asset,15,30);
  }
  const seq=scene.sequence;
  seq.aspect='portrait';
  seq.sounds[0].count=45;
  seq.sounds[1].gain=0;
  Object.assign(seq.sounds[2],{at:45,from:0,count:45});
  scene.shots[0].objects.push(layer('circle',{span:{at:60,count:5},color:'#ffffff'}));
  const out=join(dir,'portrait.mp4');
  await exportMovie(scene,out);
  const [v,a]=streams(out);
  assert.deepEqual([v.avg_frame_rate,v.duration,a.duration],['30/1','3.000000','3.000000']);
  assert.deepEqual([v.width,v.height,v.nb_frames,a.sample_rate],[720,1280,'90','48000']);
  const audio=pcm(out);
  assert.ok(db(audio,900)<-30);
  assert.ok(db(audio,1300)>30);
  const raw=ff(['-i',out,'-vf',"select='eq(n,29)+eq(n,30)+eq(n,59)+eq(n,60)+eq(n,65)',crop=2:2:360:640",
    '-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-']);
  assert.deepEqual([0,1,2,3,4].map(i=>[...raw.subarray(i*12,i*12+3)].map(n=>n>95?1:0).join('')),
    ['100','010','010','111','001']);
});
