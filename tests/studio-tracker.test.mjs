import test from 'node:test';
import assert from 'node:assert/strict';
import {makeTracker} from '../apps/motion-engine/src/studio/region-tracker.js';

const key={frame:5,x:2000,y:5000,w:1200,h:1600};
function frame(...boxes){
  const data=new Uint8ClampedArray(100*100*4);
  for(const [x,y] of boxes){
    for(let j=0;j<16;j++)for(let i=0;i<12;i++){
      data.set([i*19,j*14,(j+i)%5*62,255],((y+j)*100+x+i)*4);
    }
  }
  return {width:100,height:100,data};
}

test('Track translation, reject uniform patches, large jumps, loss and duplicate targets',()=>{
  const first=frame([20,50]);
  const next=makeTracker(first,key);
  for(let i=1;i<=6;i++)assert.deepEqual(next(frame([20+7*i,50-5*i]),key.frame+5*i),
    {...key,frame:key.frame+5*i,x:2000+700*i,y:5000-500*i});
  assert.throws(()=>makeTracker(frame(),key),/均匀/);
  assert.throws(()=>makeTracker(first,{...key,w:120}),/小/);
  assert.throws(()=>makeTracker(first,key)(frame([28,50],[12,50]),10),/相似/);
  assert.throws(()=>makeTracker(first,key)(frame([36,50]),10),/速度/);
  assert.throws(()=>next(frame(),50),/外观/);
});

test('A hard cut cannot be bridged by an unchanged on-screen logo',()=>{
  const before=frame([20,50]),after=frame([20,50]);
  for(let y=0;y<100;y++)for(let x=0;x<100;x++){
    if(x<20||x>=32||y<50||y>=66)after.data.fill(230,(y*100+x)*4,(y*100+x)*4+3);
  }
  assert.throws(()=>makeTracker(before,key)(after,10),/切换/);
});

test('Allow periodic vertical motion and a small occluder while the target keeps moving horizontally',()=>{
  const next=makeTracker(frame([20,50]),key);
  for(let i=1;i<=5;i++){
    const x=20+7*i,y=50+(i%2)*4;
    const image=frame([x,y]);
    for(let j=0;j<4;j++)image.data.fill(255,4*((y+j)*100+x),4*((y+j)*100+x+8));
    const result=next(image,5+5*i);
    assert.deepEqual([result.x,result.y],[100*x,100*y]);
  }
});
