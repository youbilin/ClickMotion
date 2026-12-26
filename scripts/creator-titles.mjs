// node scripts/creator-titles.mjs [saved.motion.json] [new closing title]
import {composeStudio} from '../apps/motion-engine/src/studio/creator-project.mjs';

const [file,closing]=process.argv.slice(2);
const result=composeStudio({file,name:'山海之间 · 可编辑题签'},({title,frames})=>{
  const half=Math.floor(frames/2);
  if(half<1)throw new Error('至少需要两帧');
  if(!closing)title('intro',{title:'出发之前',kicker:'山海之间   /   01'},{at:0,count:half,label:'开场题签'});
  title('outro',{title:closing||'下一站，海边',kicker:'山海之间   /   02',accent:'#ffc394'},
    {at:half,count:frames-half,label:'收尾题签'});
});
console.log(JSON.stringify(result));
