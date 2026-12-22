// The gallery and the example generators use exactly the same public format
// as an imported file. Looping here emits parts once, never during playback.
import {defineMotion} from './motion.js';

const number=(label,value,min,max)=>({label,type:'number',default:value,min,max});
const color=(label,value)=>({label,type:'color',default:value});
const text=(label,value)=>({label,type:'text',default:value});

export function phase(){
  return defineMotion({
    schema:'clickmotion.component/1',id:'phase',version:1,name:'相位线圈',width:740,height:660,
    inputs:{ink:color('线条','#ff714a'),light:color('高光','#ffe0a1'),tilt:number('旋转角',106,-240,240)},
    parts:Array.from({length:46},(_,i)=>{
      const t=i/45;
      return {kind:'ellipse',color:i%6===0?'$light':'$ink',stroke:i%6===0?2:3,
        width:512,height:160+130*t,opacity:.76+t*.24,
        x:[[0,-92+t*184],[90,-55+t*110,'smooth'],[179,-92+t*184,'smooth']],
        y:48-96*t,angle:[[0,-53+108*t],[90+i,'$tilt','smooth'],[179,-53+108*t,'smooth']],
        scale:[[0,.5],[15+i,1,'out'],[145,1],[179,.5,'smooth']]};
    })
  });
}

export function titleCard(version=1){
  const accent=version===1?'#f5ff98':'#93ffe5';
  return defineMotion({
    schema:'clickmotion.component/1',id:'liner',version,name:'唱片题签',width:460,height:246,
    inputs:{title:text('标题','Phase'),subtitle:text('副标题','相 位    /    立 体 声'),code:text('编号','A   01'),
      accent:color('强调色',accent),size:number('字号',116,52,136)},
    parts:[
      {kind:'rect',width:[[0,24],[22,400,'out']],height:2,y:-72,color:'$accent'},
      {kind:'rect',width:84,height:30,x:-158,y:-88,color:'$accent',radius:version===1?0:15},
      {kind:'text',text:'$code',width:68,size:17,x:-158,y:-88,color:'#111321'},
      ...Array.from({length:10},(_,i)=>({kind:'rect',x:129+i*7,y:-91,width:3,
        height:[[0,2],[9+i,8+i%4*4,'out'],[48,16-i%3*6,'smooth'],[80,8+i%5*3,'smooth']],
        color:'$accent'})),
      {kind:'text',text:'$title',width:406,size:'$size',y:[[0,34],[23,-4,'out']],color:'#fff8e9',
        opacity:[[0,.2],[17,1]]},
      {kind:'text',text:'$subtitle',width:398,size:22,y:[[0,110],[30,91,'out']],color:'$accent',
        opacity:[[0,0],[9,0],[27,1]]}
    ]
  });
}

export function meter(){
  return defineMotion({
    schema:'clickmotion.component/1',id:'meter',version:1,name:'节拍标尺',width:604,height:150,
    inputs:{tone:color('节拍色','#9ce3ff'),height:number('波峰',104,42,144)},
    parts:Array.from({length:49},(_,i)=>({
      kind:'rect',width:6,radius:3,x:(i-24)*12,color:'$tone',
      height:[[0,4],...Array.from({length:8},(_,k)=>[5+i%8+20*k,
        (i+k)%7===0?'$height':6+28*(1+Math.sin(i*.5+k*2)),'smooth']),[179,4,'smooth']]
    }))
  });
}
export const builtins=()=>[phase(),titleCard(),meter()];
