// node scripts/creator-model.mjs object.glb [saved.motion.json]
import {dirname} from 'node:path';
import {composeStudio,studioModel} from '../apps/motion-engine/src/studio/creator-project.mjs';

const [path,file]=process.argv.slice(2);
if(!path)throw new Error('请选择一个本地 GLB');
const asset=await studioModel(path,file?dirname(file):undefined);
const result=composeStudio({file,name:'模型展示'},({model,frames})=>{
  const orbit=[{frame:0,yaw:-35,pitch:7,zoom:90}];
  if(frames>1)orbit.push({frame:frames-1,yaw:42,pitch:18,zoom:105});
  model('product',asset,{power:110,light:-32},{label:'主角',orbit,size:255});
});
console.log(JSON.stringify(result));
