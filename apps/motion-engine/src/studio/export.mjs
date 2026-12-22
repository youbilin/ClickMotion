import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { launchBrowser } from '../render/browser.mjs';
import { startStageHost } from '../render/stage-host.mjs';
import { frames, fps, validateScene } from './scene.js';

export async function exportMovie(scene, output) {
  validateScene(scene);
  if (fs.existsSync(output) || !/\.mp4$/i.test(output)) throw new Error('请选择新 MP4 文件');
  const tmp=fs.mkdtempSync(path.join(path.dirname(output),'.render-'));
  const movie=path.join(tmp,'movie.mp4');
  let host, browser;
  try {
    host=await startStageHost();
    browser=await launchBrowser();
    const page=await browser.newPage();
    await page.goto(host.baseUrl+'/apps/motion-engine/src/studio/frame.html');
    for(let f=0;f<frames;f++){
      const png=await page.evaluate(([s,i])=>window.renderFrame(s,i),[scene,f]);
      fs.writeFileSync(path.join(tmp,f+'.png'),Buffer.from(png,'base64'));
    }
    await promisify(execFile)('ffmpeg',['-nostdin','-v','error','-framerate',String(fps),
      '-i',path.join(tmp,'%d.png'),'-c:v','libx264','-crf','16','-pix_fmt','yuv420p',
      '-movflags','+faststart',movie],{windowsHide:true});
    fs.linkSync(movie,output);
    return output;
  } finally {
    await browser?.close();
    await host?.close();
    fs.rmSync(tmp,{force:true,recursive:true});
  }
}
