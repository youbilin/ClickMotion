import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {modelLayers} from './model.js';

const limit=32*1024*1024;
const check=(ok,msg='GLB 文件结构无效')=>{if(!ok)throw new Error('模型 · '+msg);};
const label=(s,fallback)=>String(s||fallback).slice(0,48);
const index=(a,n)=>Array.isArray(a)&&Number.isSafeInteger(n)&&n>=0&&n<a.length;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const hash=data=>createHash('sha256').update(data).digest('hex');
function rgb(values){
  return '#'+values.map(v=>{
    const c=v<=.0031308?v*12.92:1.055*Math.pow(v,1/2.4)-.055;
    return Math.round(255*c).toString(16).padStart(2,'0');
  }).join('');
}

// Bound decoded pixels before allocating a browser texture. The GLB byte
// limit alone says little about a highly compressed image.
function imageSize(data,type){
  if(type==='image/png'){
    check(data.length>=33&&data.readUInt32BE(0)===0x89504e47&&data.readUInt32BE(12)===0x49484452,'PNG 贴图损坏');
    return [data.readUInt32BE(16),data.readUInt32BE(20)];
  }
  check(data[0]===255&&data[1]===216,'JPEG 贴图损坏');
  let pos=2;
  while(pos+9<data.length&&data[pos]===255){
    while(data[pos]===255)pos++;
    const marker=data[pos++];
    if(pos+7>data.length||marker===218||marker===217)break;
    const length=data.readUInt16BE(pos);
    if(length<2||pos+length>data.length)break;
    if([192,193,194].includes(marker)&&length>=7)
      return [data.readUInt16BE(pos+5),data.readUInt16BE(pos+3)];
    pos+=length;
  }
  throw new Error('模型 · 无法读取 JPEG 尺寸');
}

// Inspect the container before any browser loader sees the bytes. Only
// embedded binary resources are supported. No author scripts or resolvers.
export function inspectGlb(data){
  check(data.length>=48&&data.length<=limit&&data.toString('ascii',0,4)==='glTF'&&
    data.readUInt32LE(4)===2&&data.readUInt32LE(8)===data.length,'请选择 32 MB 以内的 GLB 2.0 文件');
  const end=20+data.readUInt32LE(12);
  check(end%4===0&&end<=4*1024*1024&&end+8<data.length&&data.readUInt32LE(16)===0x4e4f534a);
  const bytes=data.readUInt32LE(end);
  check(end+8+bytes===data.length&&data.readUInt32LE(end+4)===0x004e4942);
  const g=JSON.parse(data.toString('utf8',20,end));
  const {buffers,bufferViews,accessors,nodes,meshes,scenes,materials=[],animations=[],images=[],textures=[]}=g;
  check(g.asset?.version==='2.0'&&buffers?.length===1&&positive(buffers[0].byteLength)&&
    buffers[0].byteLength<=bytes&&bytes-buffers[0].byteLength<=3&&!('uri' in buffers[0]),'仅支持内嵌二进制资源');
  const supported=['KHR_materials_clearcoat','KHR_materials_ior','KHR_materials_emissive_strength',
    'KHR_materials_specular','KHR_texture_transform','KHR_mesh_quantization'];
  const unsupported=(g.extensionsUsed??[]).concat(g.extensionsRequired??[]).find(e=>!supported.includes(e));
  check(!unsupported,'暂不支持扩展 '+label(unsupported,'未知')+'，请导出普通 PBR 模型');
  check([bufferViews,accessors,nodes,meshes,materials,animations,images,textures].every(Array.isArray)&&
    index(scenes,g.scene??0)&&nodes.length<=4096&&meshes.length<=1024&&materials.length<=64&&
    animations.length<=32&&images.length<=16&&textures.length<=32,'请检查场景，最多 64 种材质、32 段动画、16 张贴图');
  for(const v of bufferViews)check(v.buffer===0&&positive(v.byteLength)&&Number.isSafeInteger(v.byteOffset??0)&&
    (v.byteOffset??0)>=0&&(v.byteOffset??0)+v.byteLength<=buffers[0].byteLength);
  let elements=0;
  for(const a of accessors){
    check(positive(a.count)&&(elements+=a.count)<=8000000&&!a.sparse&&index(bufferViews,a.bufferView),
      '数据过大或含稀疏访问器');
    const view=bufferViews[a.bufferView];
    const width=({5120:1,5121:1,5122:2,5123:2,5125:4,5126:4})[a.componentType]*
      ({SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16})[a.type];
    const stride=view.byteStride??width,offset=a.byteOffset??0;
    check(positive(width)&&Number.isSafeInteger(offset)&&offset>=0&&positive(stride)&&stride>=width&&
      offset+(a.count-1)*stride+width<=view.byteLength,'顶点或动画数据越界');
  }
  let pixels=0;
  for(const img of images){
    check(!('uri' in img)&&index(bufferViews,img.bufferView)&&
      ['image/png','image/jpeg'].includes(img.mimeType),'请将 PNG / JPEG 贴图嵌入 GLB');
    const view=bufferViews[img.bufferView],start=end+8+(view.byteOffset??0);
    const [w,h]=imageSize(data.subarray(start,start+view.byteLength),img.mimeType);
    check(positive(w)&&positive(h)&&w<=4096&&h<=4096&&(pixels+=w*h)<=32*1024*1024,
      '贴图单边最多 4096 像素，总面积不能超过 32 Mi 像素');
  }
  for(const tex of textures)check(index(images,tex.source),'找不到内嵌贴图');
  const slots=new Set(),seen=new Set();
  let triangles=0;
  function visit(id,depth=0){
    check(index(nodes,id)&&!seen.has(id)&&depth<=128,'场景节点无效或重复');
    seen.add(id);
    const node=nodes[id];
    if(node.mesh!==undefined){
      check(index(meshes,node.mesh),'找不到模型部件');
      for(const p of meshes[node.mesh].primitives){
        check((p.mode??4)===4&&index(accessors,p.attributes?.POSITION)&&
          (p.indices===undefined||index(accessors,p.indices)),'仅支持三角网格');
        triangles+=accessors[p.indices??p.attributes.POSITION].count/3;
        check(triangles<=1000000,'请先简化到 100 万三角面以内');
        check(p.material===undefined||index(materials,p.material),'找不到部件材质');
        slots.add(p.material??-1);
      }
    }
    for(const child of node.children??[])visit(child,depth+1);
  }
  for(const id of scenes[g.scene??0].nodes??[])visit(id);
  check(triangles>=1&&slots.size<=64,'默认场景为空或材质过多');
  for(const clip of animations){
    check(Array.isArray(clip.channels)&&clip.channels.length>0&&clip.channels.length<=4096,'动画通道无效');
    for(const channel of clip.channels){
      check(index(clip.samplers,channel.sampler)&&seen.has(channel.target?.node)&&
        ['translation','rotation','scale','weights'].includes(channel.target.path),'动画引用了未知部件或属性');
      const s=clip.samplers[channel.sampler];
      check(index(accessors,s.input)&&index(accessors,s.output)&&
        ['LINEAR','STEP','CUBICSPLINE'].includes(s.interpolation??'LINEAR'),'动画采样器无效');
    }
  }
  const surfaces=Array.from(slots,slot=>{
    const m=materials[slot],p=m?.pbrMetallicRoughness??{};
    for(const tex of [p.baseColorTexture,p.metallicRoughnessTexture,m?.normalTexture,m?.emissiveTexture,m?.occlusionTexture])
      check(!tex||index(textures,tex.index),'找不到材质贴图');
    const base=p.baseColorFactor??[1,1,1,1],metal=p.metallicFactor??1,rough=p.roughnessFactor??1;
    check(Array.isArray(base)&&base.length===4&&[...base,metal,rough].every(n=>Number.isFinite(n)&&n>=0&&n<=1),'材质参数无效');
    return {slot,name:label(m?.name,slot===-1?'默认材质':'材质 '+(slot+1)),color:rgb(base.slice(0,3)),
      metalness:metal*100,roughness:rough*100};
  });
  return {digest:hash(data),materials:surfaces,animations:animations.map((a,i)=>label(a.name,'动画 '+(i+1)))};
}

export const glbName=/^[a-f0-9]{64}\.glb$/;
function file(dir,digest){
  check(glbName.test(digest+'.glb'));
  const path=join(dir,digest+'.glb');
  const stat=fs.lstatSync(path,{throwIfNoEntry:false});
  check(!stat||stat.isFile()&&stat.size<=limit,'不支持链接或超大模型');
  return path;
}

export async function importGlb(dir,stream){
  const chunks=[];
  let size=0;
  for await(const data of stream){
    check((size+=data.length)<=limit,'GLB 超过 32 MB');
    chunks.push(data);
  }
  const data=Buffer.concat(chunks),model=inspectGlb(data);
  const path=file(dir,model.digest);
  if(fs.existsSync(path))check(hash(fs.readFileSync(path))===model.digest,'已有模型副本被更换');
  else fs.writeFileSync(path,data,{flag:'wx'});
  return model;
}

export function verifyModels(dir,scene){
  const mounts={},checked=new Map();
  for(const {model} of modelLayers(scene)){
    const key=model.digest+'.glb';
    if(!checked.has(key)){
      const path=file(dir,model.digest);
      check(fs.existsSync(path),'找不到 GLB 原件 '+key.slice(0,10));
      const data=fs.readFileSync(path);
      check(hash(data)===model.digest,'GLB 已被更换');
      checked.set(key,inspectGlb(data));
      mounts[key]=path;
    }
    check(JSON.stringify(checked.get(key))===JSON.stringify(model),'材质或动画清单与 GLB 不一致');
  }
  return mounts;
}
