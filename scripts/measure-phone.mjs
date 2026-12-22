// Offline smoke benchmark. No camera, audio device, user media or model.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {phone} from '../tests/phone-fixture.mjs';
import {sha256File} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {createMediaEditSession} from '../apps/motion-engine/src/media/edit-media.mjs';
import {inventory,locate} from '../apps/motion-engine/src/media/inventory.mjs';

const round=n=>Math.round(n*100)/100;
async function measure(file,output){
  const start=performance.now();
  const digest=await sha256File(file);
  const hashed=performance.now();
  const info=JSON.parse(execFileSync('ffprobe',['-v','error','-print_format','json','-show_format','-show_streams',file]));
  const index=inventory(info,digest,Math.round(+info.format.duration*1000));
  const probed=performance.now();
  const frame=locate({filePath:file,inventory:index},1000);
  const located=performance.now();
  const session=await createMediaEditSession({assetPath:file});
  const result=session.propose({baseRevision:0,videoSha256:digest,audioStream:2,outputFps:30,clips:[{startMs:200,endMs:1700}]});
  const ready=performance.now();
  const movie=await session.renderDraft(result.draft.draftId,output);
  const done=performance.now();
  if(frame?.frameIndex!==30||!movie.ok||movie.outputMeta.nbFrames!==45)throw new Error('Unexpected media output');
  return {hash:round(hashed-start),probe:round(probed-hashed),locate:round(located-probed),
    session:round(ready-located),render:round(done-ready)};
}
if(process.argv[2]==='--worker'){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motion-meter-'));
  try{
    const input=phone(dir);
    const first=await measure(input,path.join(dir,'a.mp4'));
    const repeat=await measure(input,path.join(dir,'b.mp4'));
    console.log(JSON.stringify({first,repeat}));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}else{
  const runs=Array.from({length:3},()=>JSON.parse(execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--worker'])));
  const median=k=>Object.fromEntries(Object.keys(runs[0][k]).map(op=>[op,runs.map(r=>r[k][op]).sort((a,b)=>a-b)[1]]));
  console.log(JSON.stringify({unit:'ms',processCold:median('first'),processWarm:median('repeat'),runs},null,2));
}
