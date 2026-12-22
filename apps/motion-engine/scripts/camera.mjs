// Original geometry for the Studio product study. No downloaded assets.
import * as T from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';

export function camera(){
  const scene=new T.Scene();
  function surface(name,color,metalness,roughness){
    return new T.MeshStandardMaterial({name,color,metalness,roughness});
  }
  const shell=surface('机身 · 日落橙','#ff632c',.26,.34);
  const black=surface('石墨框架','#282a32',.64,.39);
  const soft=surface('握把','#171b20',.12,.73);
  const alloy=surface('铝合金','#d2cfc6',.84,.24);
  const glass=surface('光学玻璃','#213b5d',.66,.17);
  const ink=surface('刻度','#ffefda',.18,.46);
  const glow=surface('指示灯','#fb4213',.2,.19);
  glow.emissive.set('#ff4900');
  function mesh(g,m,x,y,z,parent=scene){
    const o=new T.Mesh(g,m);o.position.set(x,y,z);parent.add(o);return o;
  }
  const box=(w,h,d,r,m,x,y,z)=>mesh(new RoundedBoxGeometry(w,h,d,3,r),m,x,y,z);
  function disk(r,d,m,x,y,z,top=false){
    const o=mesh(new T.CylinderGeometry(r,r,d,80),m,x,y,z);
    if(!top)o.rotation.x=Math.PI/2;
    return o;
  }
  const ring=(r,s,m,z)=>mesh(new T.TorusGeometry(r,s,10,100),m,.39,-.06,z);
  box(4,2.20,.92,.25,shell,0,0,0);
  box(4.012,.45,.95,.138,black,0,.92,0);
  box(3.974,.13,.946,.055,black,0,-1.07,0);
  box(.56,1.69,.64,.21,soft,-1.62,-.17,.27);
  for(let i=0;i<8;i++)box(.022,1.33,.022,.01,black,-1.745+i*.036,-.16,.59);
  box(2.65,1.58,.05,.024,black,.22,-.12,-.47);
  box(2.51,1.44,.02,.009,glass,.22,-.12,-.503);
  box(.68,.375,.16,.076,alloy,1.43,.889,.424);
  box(.61,.31,.08,.04,soft,1.43,.889,.488);
  box(.456,.214,.04,.02,glass,1.43,.889,.527);
  box(.45,.18,.03,.014,ink,-.69,.91,.464);
  for(let i=0;i<11;i++)box(.01,.15,.01,.004,alloy,-.88+i*.038,.91,.48);
  disk(.068,.025,glow,-1.115,.91,.47);
  for(const [x,r] of [[-1.51,.285],[-.84,.192],[1.42,.255]]){
    disk(r,.105,alloy,x,1.18,0,true);
    disk(r*.86,.037,black,x,1.244,0,true);
    disk(r*.66,.032,x< -1?shell:soft,x,1.27,0,true);
  }
  disk(.105,.03,black,1.66,.43,.466);
  disk(.075,.04,glass,1.66,.43,.478);
  // Inlaid rising sun mark, three stepped bars.
  for(let i=0;i<3;i++)box(.054,.12+.068*i,.027,.013,ink,-1+i*.088,.36,.467);
  for(const [r,z,m] of [[.956,.464,soft],[.915,.535,alloy],[.86,.61,black],[.82,.68,soft],
    [.79,.76,black],[.78,.86,black],[.775,.96,black],[.77,1.05,black],
    [.705,1.12,soft],[.58,1.16,black],[.51,1.18,glass],[.356,1.186,soft],[.306,1.192,glass]])
    disk(r,.105,m,.39,-.06,z);
  ring(.84,.023,shell,.645);ring(.745,.018,alloy,1.096);
  ring(.55,.014,alloy,1.206);ring(.476,.032,soft,1.218);
  ring(.386,.014,black,1.24);ring(.286,.014,glass,1.248);
  const lens=mesh(new T.SphereGeometry(.271,64,32),glass,.39,-.06,1.232);
  lens.scale.z=.31;
  const iris=surface('镀膜','#485f98',.62,.23);
  ring(.186,.012,iris,1.291);
  const pupil=mesh(new T.SphereGeometry(.17,48,24),glass,.39,-.06,1.283);
  pupil.scale.z=.23;
  const gleam=mesh(new T.SphereGeometry(.042,20,12),alloy,.305,.04,1.312);
  gleam.scale.set(1,.63,.14);
  const focus=new T.Group();
  focus.name='FocusRing';focus.position.set(.39,-.06,.903);scene.add(focus);
  const rib=new T.BoxGeometry(.024,.041,.31),mark=new T.BoxGeometry(.016,.057,.008);
  for(let i=0;i<88;i++){
    const a=i*2*Math.PI/88;
    mesh(rib,soft,.784*Math.sin(a),.784*Math.cos(a),0,focus).rotation.z=-a;
    if(i%2===0){
      const tick=mesh(mark,i===0?glow:ink,.646*Math.sin(a),.646*Math.cos(a),.276,focus);
      tick.rotation.z=-a;
      if(i%8)tick.scale.y=.45;
    }
  }
  const points=[0,.83,1.35,.1,0].flatMap(a=>[0,0,Math.sin(a/2),Math.cos(a/2)]);
  const track=new T.QuaternionKeyframeTrack('FocusRing.quaternion',[0,1.6,2.8,4.3,5],points);
  return {scene,animations:[new T.AnimationClip('对焦环 · 5 秒',5,[track])]};
}

// Binary-only FileReader adapter for the offline fixture generator in Node.
export async function cameraGlb(){
  const {scene,animations}=camera();
  const shim=!globalThis.FileReader;
  if(shim)globalThis.FileReader=class {
    async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend();}
  };
  try{
    const data=await new GLTFExporter().parseAsync(scene,{binary:true,animations});
    return Buffer.from(data);
  }finally{if(shim)delete globalThis.FileReader;}
}
