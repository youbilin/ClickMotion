import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLines,readDialogue} from '../apps/motion-engine/src/studio/dialogue-media.mjs';
import {makeDraft,splitLines,whole,quiet,lengthOf,plan} from '../apps/motion-engine/src/studio/dialogue.js';
import {applyDialogue,dialogueCopy} from '../apps/motion-engine/src/studio/rough-cut.js';
import {appendAsset,sourcesAt,duration} from '../apps/motion-engine/src/studio/sequence.js';
import {openProject,project} from '../apps/motion-engine/src/studio/scene.js';

const a={id:crypto.randomUUID(),name:'local',source:crypto.randomUUID()+'.mp4',media:crypto.randomUUID()+'.mp4',
  ref:{schema:'clickvideo.media-proxy/1',assetDigest:'a'.repeat(64),proxyDigest:'b'.repeat(64),
    videoStream:0,audioStream:1,fps:30,startFrame:30,frameCount:840}};
const cues=Array.from({length:8},(_,i)=>{
  const sec=2+Math.floor(i/2)*7+i%2*2;
  return (i+1)+'\r\n00:00:'+String(sec).padStart(2,'0')+',000 --> 00:00:'+
    String(sec+1).padStart(2,'0')+',900\r\n<b>Line '+i+'</b>\r\ncontinued';
}).join('\r\n\r\n');
function scene(){
  const t=project();
  appendAsset(t,a,0,840);
  const lines=parseLines(a.ref,cues);
  const signal=Array.from({length:840},(_,f)=>Number(lines.some(l=>l.from-4<=f&&l.from+l.count+4>f)));
  t.sequence.dialogue=makeDraft(a,lines,signal,30000);
  return {t,d:t.sequence.dialogue,signal};
}
test('timed text subset, clipping, overlap closure and true contiguous seams',()=>{
  const vtt='WEBVTT\n\nNOTE x\n\nlabel\n00:00.100 --> 00:01.100 line:0\nhello\n\n00:29.000 --> 00:30.000\noutside';
  const lines=parseLines(a.ref,vtt);
  assert.equal(lines.length,1);
  assert.equal(lines[0].cutIn,true);
  assert.throws(()=>whole({from:0,count:1},lines),/导入/);
  for(const bad of ['hello','00:61.000 --> 00:62.000\nabc','00:01.000 --> 00:01.000\nabc',
    '00:00.000 --> 00:01.000\na','00:01.000 --> 00:02.000\n'+'x'.repeat(241)])assert.throws(()=>parseLines(a.ref,bad));
  const both=[{from:60,count:48},{from:20,count:48}];
  assert.deepEqual(whole({from:21,count:2},both),{from:20,count:88});
  const first={from:5,count:58};
  assert.equal(splitLines(both,[first]).length,2);
  assert.equal(splitLines(both,[first,{from:63,count:45}]).length,0);
});
test('10/20s plans avoid audible edges, repeat original, preserve gain, support undo and private copies',()=>{
  const {t,d,signal}=scene();
  const s=t.sequence;
  s.sounds[0].gain=38;
  d.lines[0].shared=true;
  const short=d.versions[0];
  assert.ok(short[0].from<d.lines[0].from);
  assert.ok(short.at(-1).from+short.at(-1).count>d.lines.at(-1).from+d.lines.at(-1).count);
  assert.ok(Math.abs(d.lines[0].from-short[0].from-(short[0].from+short[0].count-d.lines[1].from-d.lines[1].count))<=1);
  for(const [i,picks] of d.versions.entries()){
    assert.equal(lengthOf(picks),(i+1)*300);
    assert.equal(splitLines(d.lines,picks).length,0);
    assert.ok(picks.length>=2);
    const fork=dialogueCopy(t,d,i);
    const next=fork.getState().timeline;
    assert.notEqual(next.id,t.id);
    assert.throws(()=>readDialogue(next),/NOT_SHARED/);
    assert.equal(duration(next),lengthOf(picks));
    for(const p of picks){
      assert.ok(quiet(signal,p.from)&&quiet(signal,p.from+p.count));
    }
    for(let f=0;f<duration(next);f++){
      const [v,sound]=sourcesAt(next.sequence,f);
      assert.equal(v.sourceFrame,sound.sourceFrame);
    }
    assert.ok(next.sequence.sounds.every(v=>v.gain===38));
    const restored=openProject(fork.serialize());
    assert.equal(duration(restored.undo().timeline),840);
    assert.deepEqual(restored.redo().timeline.sequence,next.sequence);
  }
  assert.equal(duration(t),840);
  assert.equal(quiet(null,0),null);
  assert.equal(lengthOf(plan(113,[],null,300)),113);
  assert.equal(lengthOf(plan(840,[],null,300)),300);
});
test('independent bed at identical coordinates needs trim consent, locks and deleted sync survive',()=>{
  const {t,d}=scene(),s=t.sequence;
  const bed={...s.sounds[0],gain:12,id:crypto.randomUUID(),independent:true};
  s.sounds.push(bed);
  assert.throws(()=>dialogueCopy(t,d,0),/收尾/);
  bed.locked=true;
  assert.throws(()=>dialogueCopy(t,d,0,true),/锁定/);
  bed.locked=false;
  s.sounds.shift();
  const doc=openProject(t);
  doc.change(n=>applyDialogue(n,d,0,true));
  const next=doc.getState().timeline;
  assert.deepEqual(next.sequence.sounds,[{...bed,count:300}]);
  assert.deepEqual(doc.undo().timeline.sequence,s);
  s.clips[0].locked=true;
  assert.throws(()=>dialogueCopy(t,d,0,true),/锁定/);
});
test('caption queries reveal only consented lines, with original ms and bounded pages',()=>{
  const {t,d}=scene();
  assert.throws(()=>readDialogue(t,{local:true}),/NOT_SHARED/);
  for(const l of d.lines.slice(1))l.shared=true;
  const result=readDialogue(t,{local:true});
  assert.equal(result.nextOffset,6);
  assert.deepEqual(result.items[0],{ms:[4000,5900],text:'Line 1 continued'});
  assert.doesNotMatch(JSON.stringify(result),/Line 0|proxy|mp4|local/);
  assert.equal(readDialogue(t,{offset:6}).items.length,1);
  for(const change of [v=>v.proxy='x',v=>v.lines[0].shared=1,v=>v.lines[0].from++,v=>v.versions[0][0].count=0]){
    const next=structuredClone(t);
    change(next.sequence.dialogue);
    assert.throws(()=>openProject(next),/对白/);
  }
});
