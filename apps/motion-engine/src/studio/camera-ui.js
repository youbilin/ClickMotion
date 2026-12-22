import {dimensions,kinds,pinned,fitCrop,frameView,cameraSummary,cameraPath} from './regions.js';

const $=id=>document.getElementById(id);
const panel=()=>$('cameraPanel');

export function cameraEditor(redraw){
  const target=$('cameraTarget'),zoom=$('cameraZoom'),smooth=$('cameraSmooth');
  const screen=$('cameraFrame'),compare=$('cameraCompare'),stats=$('cameraStats'),resume=$('cameraResume');
  const ctx=screen.getContext('2d');
  let camera,aspect,clip,original=false;
  const draft=()=>Object.keys(camera).length?camera:undefined;
  const reset=()=>{original=false;compare.setAttribute('aria-pressed',false);};
  function init(c){
    camera=structuredClone(c.camera??{});reset();
  }
  function remove(n){
    for(const [mode,v] of Object.entries(camera)){
      if(v.region===n)delete camera[mode];
      else if(v.region>n)v.region--;
    }
    reset();
  }
  function sync(c,mode){
    clip=c;aspect=mode;
    const show=mode!=='full';
    $('cameraViews').dataset.mode=mode;
    $('cameraMonitor').hidden=!show;
    panel().hidden=!show||!c.protect;
    if(!show)return;
    const [w,h]=dimensions({aspect});
    if(screen.width!==w||screen.height!==h){screen.width=w;screen.height=h;}
    if(panel().hidden)return;
    const fixed=pinned(c,mode),v=camera[mode];
    const options=[fixed?'已固定':'关闭',...c.protect.regions.map((r,i)=>kinds[r.kind]+' '+(i+1))];
    target.replaceChildren(...options.map((label,i)=>{
      const o=document.createElement('option');o.textContent=label;o.value=i;return o;
    }));
    target.value=fixed?0:v?.region??0;
    target.disabled=fixed;
    zoom.disabled=smooth.disabled=compare.disabled=!v||fixed;
    zoom.value=v?.zoom??115;smooth.value=v?.smooth??12;
    refresh();
  }
  function refresh(){
    zoom.nextElementSibling.textContent=zoom.value+'%';
    smooth.nextElementSibling.textContent=smooth.value+' 帧';
    const v=camera[aspect],c={...clip,camera},fixed=pinned(c,aspect);
    const r=c.protect.regions[v?.region-1],s=cameraSummary(c,aspect);
    const held=s?.heldFrom!==undefined;
    resume.hidden=fixed||r?.stop===undefined;
    stats.classList.toggle('warn',held||!!s?.lost);
    stats.textContent=fixed?'请先在镜头属性中解除当前画幅的取景固定。':
      !v?'选择跟随目标。横版和竖版可以使用不同的设置。':
      !s?'目标在剪口外，请调整生效范围。':
      held?'第 '+(clip.at+s.heldFrom)+' 帧起停住 · '+(resume.hidden?'轨迹突变，请修正关键帧。':'请先检查后续轨迹。'):
      '出框 '+s.lost+' / '+clip.count+' 帧　峰值 '+s.peakPx+' px/帧　最大 '+s.zoomPct+'%';
  }
  target.onchange=()=>{
    if(+target.value)camera[aspect]={region:+target.value,zoom:+zoom.value,smooth:+smooth.value};
    else delete camera[aspect];
    reset();sync(clip,aspect);redraw();
  };
  zoom.oninput=smooth.oninput=()=>{
    Object.assign(camera[aspect],{zoom:+zoom.value,smooth:+smooth.value});
    reset();refresh();redraw();
  };
  resume.onclick=()=>{
    delete clip.protect.regions[camera[aspect].region-1].stop;
    refresh();redraw();
  };
  compare.onclick=()=>{
    original=!original;compare.setAttribute('aria-pressed',original);
    redraw();
  };

  function preview(ctx,video,i,size,scale){
    const c={...clip,camera:original?undefined:draft()};
    const [ow,oh]=dimensions({aspect});
    if(!original)c.crop={...c.crop,[aspect]:fitCrop({aspect},c)};
    const {sw,sh,x,y,zoom,held}=frameView(c,aspect,i,size);
    const {width:w,height:h}=ctx.canvas;
    const l=w*x/sw,r=w*(x+ow)/sw,top=h*y/sh,b=h*(y+oh)/sh;
    ctx.fillStyle='#0a0c17b8';
    ctx.fillRect(0,0,l,h);ctx.fillRect(r,0,w-r,h);
    ctx.fillRect(l,0,r-l,top);ctx.fillRect(l,b,r-l,h-b);
    ctx.strokeStyle='#ffffffdd';ctx.lineWidth=scale;
    ctx.strokeRect(l,top,r-l,b-top);
    const path=cameraPath(c,aspect);
    if(path){
      // A fading trail of previous optical centres on the uncut source.
      ctx.save();ctx.lineWidth=2*scale;ctx.lineCap='round';
      for(let j=Math.max(1,i-38);j<=i;j++){
        ctx.strokeStyle='rgba(255,225,145,'+(.88-(i-j)*.022)+')';
        ctx.beginPath();
        for(const p of [path[j-1],path[j]])ctx.lineTo(w*(p.x+ow/2)/p.sw,h*(p.y+oh/2)/p.sh);
        ctx.stroke();
      }
      ctx.restore();
    }
    screen.getContext('2d').drawImage(video,-x,-y,sw,sh);
    $('regionCrop').textContent=original?'原取景':pinned(c,aspect)?'已固定取景':
      path?(held?'已暂停':'跟随 '+camera[aspect].region)+' · '+Math.round(zoom*100)+'%':'建议取景 · 暗部会裁掉';
  }
  function clear(){ctx.clearRect(0,0,screen.width,screen.height);clip=camera=null;}
  return {init,draft,sync,preview,reset,remove,clear};
}
