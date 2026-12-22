import {execFileSync} from 'node:child_process';
import {join} from 'node:path';

export const ff=(args,input)=>execFileSync('ffmpeg',['-nostdin','-v','error','-n',...args],{input,maxBuffer:32e6,windowsHide:true});
export const streams=file=>JSON.parse(execFileSync('ffprobe',['-v','error','-of','json','-show_streams',file])).streams;
const digits=['75557','26227','71747','71717','55711','74717','74757','71111','75757','75717'];

export function phone(dir,late=false){
  const name=late?'late':'phone';
  const plain=join(dir,name+'-raw.mp4'),out=join(dir,name+'.mp4');
  const input=Buffer.alloc(320*180*3*60);
  for(let n=0;n<60;n++){
    const box=(x,y,w,h,color)=>{
      for(let r=y;r<y+h;r++){
        const offset=((n*180+r)*320+x)*3;
        input.fill(Buffer.from(color),offset,offset+w*3);
      }
    };
    const label=(number,x,y)=>{
      for(const digit of String(number)){
        for(const [j,v] of [...digits[digit]].entries())for(let i=0;i<3;i++){
          if(Number(v)&(4>>i))box(x+i*3,y+j*3,3,3,[0,0,0]);
        }
        x+=14;
      }
    };
    box(0,0,320,180,[72,92,111]);
    for(const [i,c] of [[255,20,20],[10,255,15],[20,20,255],[255,244,0]].entries()){
      const x=(i%2)*284,y=(i>>1)*144;
      box(x,y,36,36,c);label(i+1,x+12,y+11);
    }
    box(120,60,80,60,n===30?[255,255,255]:[125,155,168]);
    label(n<30?n:30+(n-30)/2|0,144,81);
  }
  const tone=(hz,rate,delay)=>['-f','lavfi','-i',
    `sine=f=${hz}:r=${rate}:d=${2-delay},volume=0:enable='between(t,${.80-delay},${1-delay})'`];
  ff(['-f','rawvideo','-pixel_format','rgb24','-video_size','320x180','-framerate','30','-i','-',
    ...tone(440,48000,0),...(late?['-itsoffset','0.14322']:[]),...tone(880,44100,late?.12:0),
    '-map','0:v','-map','1:a','-map','2:a','-ac:a:0','2','-vf',"select='lt(n,30)+gte(n,30)*not(mod(n,2))'",
    '-fps_mode','vfr','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',plain],input);
  ff(['-display_rotation:v:0','90','-i',plain,'-map','0','-c','copy',out]);
  return out;
}
export function pcm(file){
  return ff(['-i',file,'-map','0:a:0','-ac','1','-ar','48000','-f','s16le','-']);
}
export function db(samples,offset=0){
  function amplitude(hz){
    let a=0,b=0;
    for(let i=0;i<9600;i++){
      const v=samples.readInt16LE(2*(i+48*(offset+250)));
      const angle=2*Math.PI*hz*i/48000;
      a+=v*Math.sin(angle);b+=v*Math.cos(angle);
    }
    return Math.hypot(a,b);
  }
  return 20*Math.log10(amplitude(880)/amplitude(440));
}
