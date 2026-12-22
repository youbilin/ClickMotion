// Generate an editable project plus a deliberately stale field for review.
// No code is embedded into the document. Run trusted definitions explicitly.
import fs from 'node:fs';
import path from 'node:path';
import {cityProject,cityComponent,rows} from '../apps/motion-engine/src/studio/city.js';
import {compileSeries,visible} from '../apps/motion-engine/src/studio/components.js';
import {openProject} from '../apps/motion-engine/src/studio/scene.js';
import {reviewChanges,recolor} from '../apps/motion-engine/src/studio/proposals.js';

const dir=path.resolve('output/studio');
fs.mkdirSync(dir,{recursive:true});
const scene=cityProject();
scene.name='城市漫游 · 杭州构图实验';
const studio=openProject(scene);
const request=recolor(scene,'#91cddc');
const title=visible(scene,'hangzhou').at(-1);
request.changes.push({objectId:title.id,patch:{x:244}});
studio.editObject('main',title.id,{x:354,y:261});
studio.change(t=>Object.assign(t,compileSeries(t,cityComponent,rows)));
const {conflicts,diff}=reviewChanges(studio,request);
const base=path.join(dir,scene.id);
const save=(ext,data)=>fs.writeFileSync(base+ext,JSON.stringify(data),{flag:'wx'});
save('.motion.json',studio.serialize());
save('.proposal.json',request);
console.log({base,conflicts,changes:diff.length});
if(process.argv.includes('--render')){
  const {exportMovie}=await import('../apps/motion-engine/src/studio/export.mjs');
  await exportMovie(studio.getState().timeline,base+'-shanghai.mp4','shanghai');
  reviewChanges(studio,request,true);
  await exportMovie(studio.getState().timeline,base+'-hangzhou.mp4','hangzhou');
}
