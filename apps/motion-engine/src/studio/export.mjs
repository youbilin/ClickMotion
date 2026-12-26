import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { launchBrowser } from '../render/browser.mjs';
import { startStageHost } from '../render/stage-host.mjs';
import {renderSequence,verifySequence} from './sequence-media.mjs';
import {verifyModels} from './model-file.mjs';
import { verifyClip } from './footage.mjs';
import { fps, validateScene } from './scene.js';

import {duration} from './sequence.js';
import {visible,member} from './components.js';

// The studio renderer gets PNG frames, so it never needs a browser video
// decoder. Prefer the same lightweight shell as the timeline renderer.
// Keep explicit browser overrides and machines with only Edge working.
async function launchExportBrowser(){
  if(!process.env.CLICKVIDEO_CHROMIUM_PATH&&!process.env.CHROMIUM_PATH){
    try{return await launchBrowser({headlessShell:true});}
    catch { /* Optional Playwright shell unavailable. */ }
  }
  return launchBrowser();
}

export async function exportMovie(scene, output, instanceId,stats,quality=720) {
  if(![720,1080,2160].includes(quality))throw new Error('请选择输出分辨率');
  const scale=quality/720,frames=duration(scene);
  validateScene(scene);
  if(scene.series){
    if(!member(scene,instanceId))throw new Error('请选择有效的片头版本');
    const objects=visible(scene,instanceId).map(({instance,...o})=>o);
    scene={...scene,series:undefined,shots:[{id:'main',objects}]};
  }
  if (fs.existsSync(output) || !/\.mp4$/i.test(output)) throw new Error('请选择新 MP4 文件');
  const tmp=fs.mkdtempSync(path.join(path.dirname(output),'.render-'));
  const movie=path.join(tmp,'movie.mp4');
  let host, browser;
  try {
    const {clip,sequence}=scene;
    const dir=path.dirname(output);
    const meta=sequence && await verifySequence(dir,sequence);
    const mix=[];
    if(clip){
      const media=await verifyClip(path.dirname(output),clip);
      await promisify(execFile)('ffmpeg',['-nostdin','-v','error','-i',media,'-map','0:v:0',
        '-vf',"scale=w='min("+1280*scale+",iw)':h='min("+720*scale+",ih)':force_original_aspect_ratio=decrease",
        '-frames:v',String(clip.nbFrames),'-fps_mode','passthrough','-start_number','0',path.join(tmp,'clip-%d.png')],{windowsHide:true});
      if(clip.hasAudio){
        const delay=clip.atFrame*48000/fps;
        mix.push('-i',media,'-filter_complex',`[1:a:0]aresample=48000,atrim=end_sample=${clip.nbFrames*48000/fps},`+
          `adelay=${delay}S:all=1,apad,atrim=end_sample=${frames*48000/fps}[sound]`,
          '-map','0:v:0','-map','[sound]','-c:a','aac');
      }
    }
    const assetMounts=verifyModels(dir,scene);
    host=await startStageHost({assetMounts});
    browser=await launchExportBrowser();
    const page=await browser.newPage();
    await page.goto(host.baseUrl+'/apps/motion-engine/src/studio/frame.html');
    await page.evaluate(([t,scale])=>window.useProject(t,scale),[scene,scale]);
    if(sequence){
      await renderSequence(dir,scene,tmp,movie,page,meta,stats,scale);
      verifyModels(dir,scene);
      fs.linkSync(movie,output);
      return output;
    }
    for(let f=0;f<frames;f++){
      let picture=null;
      if(clip && f>=clip.atFrame && f<clip.atFrame+clip.nbFrames)
        picture=fs.readFileSync(path.join(tmp,'clip-'+(f-clip.atFrame)+'.png'),'base64');
      const png=await page.evaluate(([i,p])=>window.renderAt(i,p),[f,picture]);
      fs.writeFileSync(path.join(tmp,f+'.png'),Buffer.from(png,'base64'));
    }
    await promisify(execFile)('ffmpeg',['-nostdin','-v','error','-framerate',String(fps),
      '-i',path.join(tmp,'%d.png'),...mix,'-c:v','libx264','-crf','16','-pix_fmt','yuv420p',
      '-movflags','+faststart',movie],{windowsHide:true});
    verifyModels(dir,scene);
    if(clip)await verifyClip(path.dirname(output),clip);
    fs.linkSync(movie,output);
    return output;
  } finally {
    await browser?.close();
    await host?.close();
    fs.rmSync(tmp,{force:true,recursive:true});
  }
}
