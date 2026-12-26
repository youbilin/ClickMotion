// node scripts/creator-film.mjs plan.json [existing.motion.json]
// Relative input paths are resolved beside the recipe, never in Studio.
import fs from 'node:fs';
import {dirname,resolve} from 'node:path';
import {composeStudio,studioFootage,studioModel} from '../apps/motion-engine/src/studio/creator-project.mjs';

const [input,file]=process.argv.slice(2);
if(!input)throw new Error('请选择本地创作清单 JSON');
const recipe=JSON.parse(fs.readFileSync(input,'utf8'));
const local=p=>resolve(dirname(input),p);
const dir=file?dirname(resolve(file)):resolve('output/studio');
const reels=[],models=[];
if(file&&recipe.revision===undefined)throw new Error('更新旧作请填入当前 revision，原片与剪口以工作台为准');
if(!file)for(const item of recipe.video??[]){
  const options={dir,ranges:item.ranges,audioStream:item.audioStream,name:item.name};
  if(item.subtitles)options.subtitles=fs.readFileSync(local(item.subtitles),'utf8');
  if(item.timing)options.recording=JSON.parse(fs.readFileSync(local(item.timing),'utf8'));
  reels.push(await studioFootage(local(item.file),options));
}
for(const model of recipe.models??[])models.push(await studioModel(local(model.file),dir));
const result=composeStudio({dir,file,name:recipe.name,revision:recipe.revision,
  frames:reels.length?undefined:recipe.frames},studio=>{
  for(const reel of reels)studio.append(reel);
  if(!reels.length&&!file&&!recipe.layers?.length&&!models.length)throw new Error('清单没有可编辑内容');
  for(const definition of recipe.definitions??[])studio.install(definition);
  const keys=new Set();
  function reserve(key){
    if(typeof key!=='string'||!/^[a-z][a-z0-9_-]{0,31}$/.test(key)||keys.has(key))throw new Error('请使用不同的图层键');
    keys.add(key);
  }
  for(const item of recipe.layers??[]){
    reserve(item.key);
    if(item.motion)studio.component(item.key,item.motion,item.values,item.place);
    else studio.title(item.key,item.values,item.place);
  }
  for(const [i,item] of (recipe.models??[]).entries()){
    reserve(item.key);
    studio.model(item.key,models[i],item.values,item.place);
  }
  if(!file)for(const item of recipe.groups??[])studio.group(item.name,item.keys);
});
console.log(JSON.stringify(result));
