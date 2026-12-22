import { spawn } from 'node:child_process';
import { prepareLab, startLab } from '../apps/motion-engine/src/review-player/patch-lab.mjs';

const [action, ...args] = process.argv.slice(2);
if (action === 'prepare' && args.length >= 3) {
  console.log(await prepareLab(args[0],args[1],args[2],Number(args[3] ?? 3)));
} else if (action === 'serve' && args[0]) {
  const { url } = await startLab(args[0]);
  console.log('ClickMotion · 局部修改\n'+url+'\n关闭此窗口或按 Ctrl+C 停止本机预览。');
  if (args.includes('--open') && process.platform === 'win32') {
    spawn('explorer.exe',[url],{stdio:'ignore',windowsHide:true}).unref();
  }
} else {
  console.error('node scripts/patch-lab.mjs prepare <movie.mp4> <alternate.mp4> <new-folder> [click-number]\nnode scripts/patch-lab.mjs serve <folder> [--open]');
  process.exitCode = 1;
}
