import {execFileSync} from 'node:child_process';
import {runTracking} from '../apps/motion-engine/src/studio/tracking.js';
import {syncMarks} from '../apps/motion-engine/src/studio/track-marks.js';

export const frames=120;
// Ground truth for scoring. Tracking gets only two boxes and decoded
// pixels. The first runner changes pace after the crossing.
export function pose(f){
  const phase=f*Math.PI/10;
  const x=38+2*f+(f>60?10*Math.sin(Math.PI*(f-60)/30):0);
  const y=111-1.6*Math.cos(2*phase);
  return {x,y,phase,f};
}
export function mark(f){
  const {x,y}=pose(f);
  return {frame:f,x:Math.round((x-5)*10000/320),y:Math.round((y-25)*10000/180),w:438,h:1056};
}
export function decode(file,w,h){
  return execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,'-vf','scale='+w+':'+h,
    '-pix_fmt','rgba','-f','rawvideo','-'],{windowsHide:true,maxBuffer:48*1024*1024});
}
export function passes(proxy){
  const pixels=decode(proxy,320,180),size=320*180*4;
  if(pixels.length!==frames*size)throw new Error('预览帧数不符');
  const tile=f=>({width:320,height:180,data:pixels.subarray(f*size,(f+1)*size)});
  const range={from:0,count:frames};
  function track(r,frame,both){
    const scan=runTracking(r,range,frame,tile(frame),both);
    let step=scan.next();
    while(!step.done)step=scan.next(tile(step.value.frame));
    return step.value;
  }
  const first=track({...range,kind:'subject',keys:[mark(0)]},0,false);
  const anchor=structuredClone(first.region);
  anchor.keys.push(mark(60));syncMarks(anchor,60);
  const start=performance.now(),fixed=track(anchor,60,true);
  return {ms:performance.now()-start,first,anchor,fixed};
}
