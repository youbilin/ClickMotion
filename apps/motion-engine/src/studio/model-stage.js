import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {viewAt} from './model.js';

async function load(model,base){
  const response=await fetch(base+model.digest+'.glb');
  if(!response.ok)throw new Error('找不到 GLB 原件');
  const data=await response.arrayBuffer();
  const digest=await crypto.subtle.digest('SHA-256',data);
  if(Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')!==model.digest)
    throw new Error('GLB 已被更换');
  const manager=new T.LoadingManager();
  let missing=false;
  manager.onError=()=>{missing=true;};
  manager.setURLModifier(url=>{
    if(!url.startsWith('blob:'))throw new Error('不支持 GLB 外部资源');
    return url;
  });
  const {scene:root,animations,parser}=await new GLTFLoader(manager).parseAsync(data,'');
  if(missing)throw new Error('GLB 贴图读取失败');
  const center=new T.Vector3();
  const box=new T.Box3().setFromObject(root,true);
  box.getCenter(center);
  const radius=box.getSize(new T.Vector3()).length()/2;
  if(!Number.isFinite(radius)||radius<1e-8)throw new Error('GLB 无可见几何体');
  const wrapper=new T.Group(),materials=new Map(),resources=new Set();
  wrapper.scale.setScalar(1/radius);
  wrapper.position.copy(center).multiplyScalar(-1/radius);
  wrapper.add(root);
  root.traverse(child=>{
    if(!child.isMesh)return;
    resources.add(child.geometry);
    if(child.skeleton)resources.add(child.skeleton);
    for(const m of [child.material].flat()){
      const slot=parser.associations.get(m)?.materials??-1;
      const i=model.materials.findIndex(v=>v.slot===slot);
      if(i<0||!m.isMeshStandardMaterial)throw new Error('无法识别模型部件或 PBR 材质');
      materials.set(m,i);
      resources.add(m);
      for(const v of Object.values(m))if(v?.isTexture)resources.add(v);
    }
  });
  if(new Set(materials.values()).size!==model.materials.length)throw new Error('模型材质与部件不一致');
  const mixer=new T.AnimationMixer(root);
  let active=-1;
  return {
    wrapper,
    update(o,frame){
      for(const [m,i] of materials){
        const v=i===o.material?o:o.finishes[i]??o.model.materials[i];
        m.color.set(v.color);
        m.metalness=v.metalness/100;
        m.roughness=v.roughness/100;
      }
      if(active!==o.animation){
        mixer.stopAllAction();
        active=o.animation;
        if(active>=0)mixer.clipAction(animations[active]).reset().play();
      }
      if(active>=0)mixer.setTime((frame-(o.span?.at??0))/30);
    },
    dispose(){
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
      wrapper.removeFromParent();
      for(const r of resources){r.dispose();r.image?.close?.();}
    }
  };
}

export function stage(){
  const renderer=new T.WebGLRenderer({alpha:true,antialias:true});
  renderer.toneMapping=T.ACESFilmicToneMapping;
  renderer.toneMappingExposure=1.05;
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(35,1,.05,40);
  const room=new RoomEnvironment(),pmrem=new T.PMREMGenerator(renderer);
  const env=pmrem.fromScene(room,.04);
  pmrem.dispose();room.dispose();
  scene.environment=env.texture;
  scene.environmentIntensity=.74;
  const key=new T.DirectionalLight(0xffefde,2.3),rim=new T.DirectionalLight(0xc5dfff,2.9);
  rim.position.set(2,2,-3);
  scene.add(key,rim);
  const assets=new Map();
  let current;
  const radians=Math.PI/180;
  return {
    async sync(models,base){
      for(const [id,asset] of assets)if(!models.has(id)){
        assets.delete(id);
        asset.dispose();
      }
      for(const [id,model] of models)if(!assets.has(id))assets.set(id,await load(model,base));
    },
    draw(ctx,o,f,x,y,scale,outputScale=1){
      const asset=assets.get(o.model.digest);
      if(!asset)throw new Error('模型尚未加载');
      if(current!==asset){
        current?.wrapper.removeFromParent();
        scene.add(asset.wrapper);
        current=asset;
      }
      asset.update(o,f);
      const {yaw,pitch,zoom}=viewAt(o,f);
      const w=ctx.canvas.width/outputScale,h=ctx.canvas.height/outputScale,canvas=renderer.domElement;
      const rw=Math.round(ctx.canvas.width*scale),rh=Math.round(ctx.canvas.height*scale);
      if(rw!==canvas.width||rh!==canvas.height)renderer.setSize(rw,rh,false);
      camera.position.setFromSphericalCoords(4.5,(90-pitch)*radians,yaw*radians);
      camera.lookAt(0,0,0);
      camera.zoom=2*4.5*Math.tan(camera.fov*radians/2)*o.size*zoom/(100*h);
      camera.setViewOffset(w,h,w/2-x,h/2-y,w,h);
      key.position.setFromSphericalCoords(3,50*radians,o.light*radians);
      key.intensity=2.6*o.power/100;
      scene.environmentRotation.y=-o.light*radians;
      renderer.render(scene,camera);
      if(renderer.getContext().isContextLost())throw new Error('WebGL 上下文已丢失，请重新打开作品');
      ctx.drawImage(canvas,0,0,w,h);
    },
    dispose(){
      for(const asset of assets.values())asset.dispose();
      env.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    }
  };
}
