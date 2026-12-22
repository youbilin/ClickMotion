import fs from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {probeMedia} from '../apps/motion-engine/src/media/inspect-media.mjs';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {formats,asFormat} from '../apps/motion-engine/src/studio/layout.js';
import {dimensions} from '../apps/motion-engine/src/studio/sequence.js';
import {withLayoutPage,readLayout} from '../apps/motion-engine/src/studio/layout-brief.mjs';
import {studioTool} from '../apps/motion-engine/src/studio/studio-tools.mjs';

const base=resolve(process.argv[2]),assetPath=base+'.motion.json';
const original=fs.readFileSync(assetPath),studio=openProject(JSON.parse(original));
const result=await studioTool({action:'studio-read',view:'layout',assetPath},assetPath);
assert.ok(result.ok&&!result.truncated);
assert.equal(result.total,0,JSON.stringify(result));
const scene=studio.getState().timeline,prior=studio.undo().timeline;
const before=await readLayout(prior);
assert.ok(before.ok&&before.total>0);
assert.deepEqual(studio.redo().timeline.shots,scene.shots);
assert.deepEqual(original,fs.readFileSync(assetPath));
console.log({projectBytes:original.length,reportBytes:Buffer.byteLength(JSON.stringify(result)),before:before.total,after:result.total});
await withLayoutPage(async page=>{
  for(const mode of formats){
    const t=asFormat(scene,mode),[w,h]=dimensions(t),file=base+'-'+mode+'.mp4';
    const m=await probeMedia(file);
    assert.deepEqual([m.width,m.height,m.nbFrames,m.durationMs,m.fps,m.hasAudio],[w,h,180,6000,30,false]);
    const reference=await page.evaluate(async t=>{
      const {paint}=await import('./scene.js');
      const {dimensions}=await import('./sequence.js');
      const {placement}=await import('./layout.js');
      const canvas=document.createElement('canvas');
      [canvas.width,canvas.height]=dimensions(t);
      const ctx=canvas.getContext('2d');
      const objects=t.shots[0].objects.filter(o=>o.kind==='text');
      paint(ctx,{...t,shots:[{id:'main',objects}]},88,undefined,undefined,true);
      const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      return objects.map(o=>{
        const {x,y,type}=placement(ctx,t,o,88),mask=[];
        const left=Math.floor(x-type.w/2)-2,top=Math.floor(y-type.h/2)-2;
        const right=Math.ceil(x+type.w/2)+2,bottom=Math.ceil(y+type.h/2)+2;
        for(let row=top;row<bottom;row++)for(let col=left;col<right;col++){
          const i=row*canvas.width+col;
          if(data[i*4+3]>145)mask.push(i);
        }
        return {mask,left,top,right,bottom,lines:type.lines.length,name:o.label};
      });
    },t);
    const ff=args=>execFileSync('ffmpeg',['-v','error','-nostdin','-i',file,...args,'-pix_fmt','rgb24','-f','rawvideo','-'],
      {windowsHide:true,maxBuffer:32*1024*1024});
    const rgb=ff(['-vf','select=eq(n\\,88)','-frames:v','1']);
    assert.equal(rgb.length,w*h*3);
    const diff=[];
    for(const {mask,left,top,right,bottom,lines,name} of reference){
      const ink=new Set(mask);
      let mismatch=0;
      for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
        const i=y*w+x;
        const visible=name==='字幕'?rgb[3*i+1]>132:rgb[3*i+1]<149;
        if(ink.has(i)!==visible)mismatch++;
      }
      const ratio=mismatch/ink.size;
      console.log(mode,name,{lines,ink:ink.size,mismatch:ratio.toFixed(4)});
      assert.ok(ink.size>500&&ratio<.15,'Check title, caption or background at frame 88');
      diff.push(lines);
    }
    assert.equal(diff[1],mode==='portrait'?2:1);
    // Track the bright red carriages through the full decoded movie.
    const width=w/4,height=h/4,n=width*height*3,data=ff(['-vf','scale='+width+':'+height]);
    assert.equal(data.length,n*180);
    const positions=[];
    for(let f=0;f<180;f++){
      let sum=0,count=0;
      for(let y=Math.floor(height*.58);y<height*.66;y++)for(let x=0;x<width;x++){
        const i=f*n+(y*width+x)*3;
        if(data[i]>170&&data[i+1]<120&&data[i+2]<100){sum+=x;count++;}
      }
      if(count>20)positions.push(sum/count/width);
    }
    console.log(mode,{trainFrames:positions.length,first:positions[0],last:positions.at(-1)});
    assert.ok(positions.length>110&&positions[0]<.18&&positions.at(-1)>.82);
  }
});
