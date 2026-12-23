import test from 'node:test';
import assert from 'node:assert/strict';
import {project,openProject} from '../apps/motion-engine/src/studio/scene.js';
import {appendAsset,movePicture,sourcesAt} from '../apps/motion-engine/src/studio/sequence.js';
import {parseLines} from '../apps/motion-engine/src/studio/dialogue-media.mjs';
import {dialogueCopy} from '../apps/motion-engine/src/studio/rough-cut.js';
import {reviewCut} from '../apps/motion-engine/src/studio/cut-edit.mjs';
import {captionRows,captionSrt,putCaption,readCaptions,reviewCaptions,applyCaptions} from '../apps/motion-engine/src/studio/captions.js';

const a={id:crypto.randomUUID(),name:'local',source:crypto.randomUUID()+'.mp4',media:crypto.randomUUID()+'.mp4',
  ref:{schema:'clickvideo.media-proxy/1',assetDigest:'a'.repeat(64),proxyDigest:'b'.repeat(64),
    videoStream:0,audioStream:1,fps:30,startFrame:30,frameCount:300}};
function fixture(){
  const t=project();
  for(const from of [0,30,0,90])appendAsset(t,a,from,30,false);
  const lines=parseLines(a.ref,'00:01.223 --> 00:02.456\n甲：几点？\n\n00:01.985 --> 00:03.000\n乙：九点。\n\n00:03.000 --> 00:04.000\n秘密\n\n00:04.000 --> 00:04.400\n再见');
  lines[2].shared=true;
  t.sequence.dialogue={asset:a.id,proxy:a.ref.proxyDigest,durationMs:11000,lines,versions:[[{from:0,count:30}],[]]};
  t.sequence.captions={burn:true,edits:[]};
  return t;
}
test('joined source edge, overlapping speakers, partial repeats and removed lines in the sidecar',()=>{
  const t=fixture(),s=t.sequence;
  const rows=captionRows(s);
  assert.deepEqual(rows.map(r=>r.ms),[[223,1456],[985,2000],[2223,3000],[2985,3000],[3000,3400]]);
  assert.deepEqual(rows.map(r=>r.cutOut),[false,false,true,true,false]);
  assert.equal(rows[0].clips.length,2);
  assert.equal(rows[3].frames,1);
  assert.equal(rows[3].at,89);
  putCaption(s,rows[2],{text:'重播'});
  const srt=captionSrt(s);
  assert.match(srt,/3\r\n00:00:02,223 --> 00:00:03,000\r\n重播/);
  assert.ok(!srt.includes('秘密'));
  assert.equal((srt.match(/几点/g)||[]).length,1);
  assert.equal(captionRows(s)[0].text,'甲：几点？');
  const literal='A < B & C > D';
  putCaption(s,rows[0],{text:literal});
  assert.equal(parseLines({...a.ref,startFrame:0},captionSrt(s))[0].text,literal);
  assert.throws(()=>readCaptions(t),/NOT_SHARED/);
  assert.throws(()=>openProject({...t,sequence:{...s,captions:{burn:true,edits:[...s.captions.edits,...s.captions.edits]}}}));
});
test('a unique whole line survives splitting a full take into a second new shot',()=>{
  const t=fixture(),s=t.sequence;
  s.clips=[{...s.clips[0],count:120}];
  s.focus=s.clips[0].id;
  s.dialogue.versions[0]=[{from:0,count:60},{from:90,count:30}];
  putCaption(s,captionRows(s).at(-1),{text:'下次见',shared:true});
  const copy=dialogueCopy(t,s.dialogue,0);
  const last=captionRows(copy.getState().timeline.sequence).at(-1);
  assert.equal(last.text,'下次见');
  assert.equal(last.at,60);
  assert.equal(last.shared,false);
  assert.equal(captionRows(copy.undo().timeline.sequence).at(-1).at,90);
});
test('move unequal takes with exact sync audio, keep an independent bed and reject locked movement',()=>{
  const t=fixture(),s=t.sequence;
  s.clips=[];s.sounds=[];
  appendAsset(t,a,0,60);appendAsset(t,a,90,30);
  const bed={...s.sounds[0],id:crypto.randomUUID(),independent:true};
  s.sounds.push(bed);
  const doc=openProject(t);
  doc.change(n=>movePicture(n.sequence,1,-1,true));
  const swapped=doc.getState().timeline.sequence;
  for(let f=0;f<90;f++){
    const [v,sound]=sourcesAt(swapped,f);
    assert.equal(v.sourceFrame,sound.sourceFrame);
  }
  assert.equal(captionRows(swapped)[0].text,'再见');
  assert.deepEqual(swapped.sounds.at(-1),bed);
  assert.deepEqual(doc.undo().timeline.sequence,s);
  doc.change(n=>n.sequence.sounds[0].locked=true);
  assert.throws(()=>doc.change(n=>movePicture(n.sequence,0,1,true)),/锁定/);
  doc.change(n=>movePicture(n.sequence,0,1,false));
  assert.equal(doc.getState().timeline.sequence.sounds[0].at,0);
});
test('repeated identical takes retain separate mixes and edited text when swapping slots',()=>{
  const t=fixture(),s=t.sequence;
  s.clips=[];s.sounds=[];
  appendAsset(t,a,0,60);appendAsset(t,a,0,60);
  s.sounds[1].gain=33;
  putCaption(s,captionRows(s)[2],{text:'第二遍'});
  const doc=openProject(t);
  doc.change(n=>movePicture(n.sequence,0,1,true));
  const result=doc.getState().timeline.sequence;
  assert.deepEqual(result.sounds.map(v=>[v.at,v.gain]),[[60,80],[0,33]]);
  assert.equal(captionRows(result)[0].text,'第二遍');
  assert.equal(captionRows(result)[2].text,'甲：几点？');
  assert.deepEqual(doc.undo().timeline.sequence,s);
});
test('reorder and save preserve the edited use, conflict identifies a precise frame and undo restores',()=>{
  const t=fixture(),s=t.sequence;
  putCaption(s,captionRows(s)[2],{text:'第二次',portrait:'top',shared:true});
  const doc=openProject(t);
  doc.change(n=>{
    const [first,tail,repeat,end]=n.sequence.clips;
    n.sequence.clips=[end,repeat,first,tail];
  });
  const reopened=openProject(doc.serialize());
  const u=reopened.getState().timeline,rows=captionRows(u.sequence);
  assert.equal(rows[1].text,'第二次');
  assert.equal(rows[1].portrait,'top');
  assert.equal(rows[1].shared,false);
  assert.deepEqual(rows[1].ms,[1223,2000]);
  const before=reopened.serialize();
  const prop={projectId:t.id,baseRevision:u.revision,cut:{clipId:rows[1].clips[0],assetId:a.id,from:150,count:30}};
  const {report}=reviewCut(reopened,prop,true);
  assert.equal(report.conflicts[0].at,rows[1].at);
  assert.equal(report.conflicts[0].reason,'CAPTION_EDIT');
  assert.equal(report.applied,false);
  assert.throws(()=>reopened.change(n=>n.sequence.clips.splice(1,1)),/第 2 句/);
  assert.throws(()=>reopened.change(n=>n.sequence.dialogue.lines[0].text='new'),/第 2 句/);
  assert.deepEqual(reopened.serialize(),before);
  assert.deepEqual(reopened.undo().timeline.sequence,s);
  assert.deepEqual(reopened.redo().timeline.sequence,u.sequence);
});
test('AI only sees allowed output occurrences and a revision-bound proposal cannot edit anything else',()=>{
  const t=fixture(),s=t.sequence;
  putCaption(s,captionRows(s)[0],{portrait:'top',shared:true});
  const page=readCaptions(t,{local:true});
  assert.deepEqual(page.items,[{id:1,ms:[223,1456],text:'甲：几点？'}]);
  assert.ok(Buffer.byteLength(JSON.stringify(page))<200);
  const change={id:1,text:'现在几点？'};
  const request={projectId:t.id,baseRevision:t.revision,captions:[change]};
  for(const patch of [{baseRevision:0},{projectId:'other'},{cut:{}},{captions:[change,change]},
    {captions:[change,{id:3,text:'no'}]},{captions:[{...change,shared:true}]},{captions:[{...change,text:'\n'}]}])
    assert.throws(()=>reviewCaptions(t,{...request,...patch}));
  const doc=openProject(t);
  doc.change(n=>applyCaptions(n,request));
  const u=doc.getState().timeline,rows=captionRows(u.sequence);
  assert.throws(()=>reviewCaptions(u,request),/STALE/);
  assert.throws(()=>readCaptions(u),/NOT_SHARED/);
  assert.equal(rows[0].portrait,'top');
  assert.equal(rows[0].text,change.text);
  assert.equal(rows[2].text,'甲：几点？');
  assert.deepEqual(doc.undo().timeline.sequence,s);
  const copy=dialogueCopy(t,s.dialogue,0);
  assert.throws(()=>readCaptions(copy.getState().timeline),/NOT_SHARED/);
  assert.throws(()=>readCaptions(copy.undo().timeline),/NOT_SHARED/);
});
