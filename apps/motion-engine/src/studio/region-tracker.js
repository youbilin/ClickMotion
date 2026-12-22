import {grid} from './regions.js';

function stop(reason,message){
  throw Object.assign(new Error(message),{reason});
}

// Follow a small, textured patch by translation. Always compare to the
// original template so a string of tiny errors cannot redefine the subject.
// This is deliberately independent of video decoding, UI and saved state.
export function makeTracker({width,height,data},key){
  const w=Math.round(key.w*width/grid),h=Math.round(key.h*height/grid);
  if(w<8||h<8)throw new Error('区域太小，请扩大标记框。');
  const x0=Math.min(width-w,Math.round(key.x*width/grid));
  const y0=Math.min(height-h,Math.round(key.y*height/grid));
  const offsets=[],rgb=[],sum=[0,0,0],square=[0,0,0];
  const step=Math.max(1,Math.ceil(Math.max(w,h)/24));
  for(let j=Math.floor(step/2);j<h;j+=step)for(let i=Math.floor(step/2);i<w;i+=step){
    const d=4*(j*width+i),k=4*(y0*width+x0)+d;
    offsets.push(d);
    for(let ch=0;ch<3;ch++){
      const value=data[k+ch];
      rgb.push(value);sum[ch]+=value;square[ch]+=value*value;
    }
  }
  const n=offsets.length;
  const contrast=Math.sqrt(square.reduce((s,v,i)=>s+v/n-(sum[i]/n)**2,0)/3);
  if(contrast<12)throw new Error('颜色过于均匀，请把轮廓或纹理一起框进来。');
  let x=x0,y=y0,previous=data,prior=key.frame,velocity;
  const radius=16,separation=Math.max(4,Math.min(12,Math.floor(Math.min(w,h)*.32)));
  return (image,frame)=>{
    if(image.width!==width||image.height!==height)throw new Error('画面尺寸变化，请重新标记。');
    let best=Infinity,px=x,py=y;
    const scores=[],pixels=image.data;
    // A persistent logo is not evidence of continuity across a hard cut.
    // Check broad change before accepting the template match.
    let changed=0,totalSamples=0;
    for(let j=3;j<height;j+=7)for(let i=3;i<width;i+=7){
      const k=4*(j*width+i);
      const delta=Math.abs(previous[k]-pixels[k])+Math.abs(previous[k+1]-pixels[k+1])+Math.abs(previous[k+2]-pixels[k+2]);
      if(delta>180)changed++;
      totalSamples++;
    }
    if(changed>totalSamples*.72)stop('cut','画面可能发生切换，请分镜头标记。');
    for(let j=Math.max(0,y-radius);j<=Math.min(height-h,y+radius);j++){
      for(let i=Math.max(0,x-radius);i<=Math.min(width-w,x+radius);i++){
        const start=4*(j*width+i);
        let total=0;
        for(let s=0;s<n;s++){
          const q=start+offsets[s],p=s*3;
          // Bound the effect of a few changed pixels (e.g. a moving arm).
          const diff=Math.abs(pixels[q]-rgb[p])+Math.abs(pixels[q+1]-rgb[p+1])+Math.abs(pixels[q+2]-rgb[p+2]);
          total+=Math.min(210,diff);
        }
        const score=total/(n*3);
        scores.push({i,j,score});
        if(score<best){best=score;px=i;py=j;}
      }
    }
    if(best>Math.min(32,contrast*.66)||Math.max(Math.abs(px-x),Math.abs(py-y))>=radius)
      stop('lost','目标外观或速度变化较大，请手动校正。');
    if(scores.some(({i,j,score})=>score<=best*1.12+2&&Math.hypot(i-px,j-py)>=separation))
      stop('similar','附近有相似区域，请手动校正。');
    // A lookalike can replace the target exactly at a crossing. Even a
    // perfect match should not reverse the inferred motion in one step.
    const dt=frame-prior,dx=px-x,dy=py-y;
    const reversal=velocity&&(dx*velocity.x+dy*velocity.y)*dt<=0;
    if(reversal&&Math.hypot(dx-velocity.x*dt,dy-velocity.y*dt)>Math.max(5,separation))
      stop('similar','轨迹突然改变方向，请核对是否跟错目标。');
    if(dt)velocity={x:dx/dt,y:dy/dt};
    prior=frame;
    x=px;y=py;previous=pixels;
    const move=(start,delta,size,extent)=>Math.max(0,Math.min(grid-extent,start+Math.round(delta*grid/size)));
    return {...key,frame,x:move(key.x,x-x0,width,key.w),y:move(key.y,y-y0,height,key.h)};
  };
}
