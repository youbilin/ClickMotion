import {createHash} from 'node:crypto';
import {EVIDENCE_SCHEMA,queryEvidence} from '../../../../packages/cvcap/index.js';
import {verifySequence} from './sequence-media.mjs';
import {soundActivity} from './select-media.mjs';

import {parseLines} from './timed-lines.mjs';
export {parseLines};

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
