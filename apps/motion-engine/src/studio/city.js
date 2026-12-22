import {project} from './scene.js';
import {compileSeries} from './components.js';

// Original miniature travel posters. Silhouettes are intentionally stylized.
// All geometry is baked to editable ClickMotion layer data, without assets.
const cities=[
  ['shanghai','上海','Shanghai   /   外滩','#fa9b73'],
  ['hangzhou','杭州','Hangzhou   /   西湖','#99d3be'],
  ['chongqing','重庆','Chongqing   /   两江','#faad85'],
  ['beijing','北京','Beijing   /   景山','#f9ba6d'],
  ['guangzhou','广州','Guangzhou   /   珠江','#8dc7dd'],
  ['wuhan','武汉','Wuhan   /   长江','#e7aaa4'],
  ['suzhou','苏州','Suzhou   /   金鸡湖','#aacdc4'],
  ['xian','西安','Xi’an   /   城墙','#f1bc87'],
  ['shenzhen','深圳','Shenzhen   /   深圳湾','#99bddc'],
  ['chengdu','成都','Chengdu   /   锦江','#c6b7d9']
];
export const rows=cities.map(([id,city,route,theme])=>({id,params:{city,route,theme,entrance:28}}));
const ink='#102e3b', jade='#255663', paper='#fff2d1';
const shape=(d,fill,opacity=1,stroke)=>({d,fill,opacity,stroke});
const circle=(x,y,r)=>`M${x-r} ${y}a${r} ${r} 0 1 0 ${r*2} 0a${r} ${r} 0 1 0 ${-r*2} 0`;
const drift=(x,y,dx,dy=0)=>[{frame:0,x,y},{frame:179,x:x+dx,y:y+dy}];
const vector=(slot,label,paths,props={})=>({slot,label,kind:'vector',x:0,y:0,paths,...props});
function tower(index){
  if(index===0)return 'M784 488L844 309H852L912 488H896L848 345L800 488ZM840 324L845 157L848 103L851 157L856 324Z'+
    circle(848,312,31)+circle(848,191,17)+'M937 475L952 234L973 206L993 466ZM1011 460L1021 182L1043 166Q1035 240 1064 460Z';
  if(index===4)return 'M860 478Q915 284 876 168L898 163L897 99L903 162L924 156Q882 306 948 478Z';
  if(index===2)return 'M763 460L750 311L790 291L811 460ZM817 460L794 231L835 221L859 460ZM964 460L999 235L1042 247L1007 460ZM1021 460L1055 310L1097 330L1063 460ZM738 308Q925 207 1110 324L1103 344Q930 236 742 328Z';
  if(index===3)return 'M795 467V382H1006V467ZM829 395V323H971V395ZM900 209Q934 289 1020 302L992 323H805L775 302Q858 291 900 209ZM893 233V185H907V233Z'+circle(900,190,13);
  if(index===6)return 'M779 469Q776 247 895 222Q1014 247 1011 469H945Q963 347 895 309Q825 347 846 469Z';
  if(index===7)return 'M654 466V393H834V329H960V393H1160V466ZM897 238Q971 293 1028 275L998 303H793L765 275Q821 293 897 238ZM821 304H974V329H821Z';
  if(index===9)return 'M820 467L887 345L842 272L884 253L896 153L909 253L952 272L906 345L970 467H953L896 366L837 467Z'+circle(896,280,46);
  if([1,5].includes(index)){
    let d='M882 466L893 239L898 211L903 239L916 466Z';
    for(let k=0;k<5;k++){
      if(index===5&&k%2===1)continue;
      const y=247+k*40, w=42+k*10;
      d+=`M898 ${y-21}q${w-9} 30 ${w} 19l-9 10h-${w*2-18}l-9 -10q9 11 ${w} -19ZM${898-w/2} ${y}h${w}v33h-${w}Z`;
    }
    return d;
  }
  return 'M883 480L900 194L934 165L948 480ZM968 480V253L1007 213V480ZM830 468L834 267L863 240L868 468Z';
}

function draw(id){
  const n=rows.findIndex(row=>row.id===id);
  const line=Array.from({length:38},(_,i)=>{
    const h=Math.round(16+Math.sin(i*1.81+n)*23+Math.abs(Math.cos(i+n))*68);
    return `M${366+25*i} 487v-${h}h22v${h}Z`;
  }).join('');
  const ripples=Array.from({length:34},(_,i)=>{
    const x=Math.round(914+Math.sin(i*3.8)*i*3);
    return `M${x} ${487+i*4}h${Math.round(Math.sin(i)*54+85-i*.7)}`;
  }).join('');
  const serial=String(n+1).padStart(2,'0');
  return [
    vector('sky','天光',[shape('M0 0H1280V720H0Z'),
      shape('M0 387H1280V720H0Z',paper,.22),
      shape('M0 244H1280V720H0Z',paper,.13)],{bind:{color:'theme'}}),
    vector('sun','日轮',[shape(circle(0,0,175),paper),shape(circle(0,0,186),paper,.62,1.5),
      shape(circle(0,0,199),paper,.4,1)],{keys:drift(934,322,-18,-78)}),
    vector('horizon','远山',[
      shape('M-40 420Q180 350 296 399T630 338Q749 286 850 351T1150 298L1350 206V510H-40Z',jade,.23),
      shape('M-40 333Q138 360 342 424T660 392Q788 348 960 390T1320 295V490H-40Z',jade,.41),
      shape('M523 213Q544 210 557 222Q558 204 582 195Q559 211 558 230Q546 217 523 213ZM608 174Q621 170 627 178Q630 165 648 164Q630 171 628 183Z',ink)
    ],{keys:drift(-15,0,34)}),
    vector('cityscape','城市剪影',[
      shape(line,jade),shape(tower(n),ink),
      ...(n===0?[shape(circle(848,312,31)+circle(848,191,17),ink)]:[]),
      shape('M-40 427Q248 388 425 451T749 470Q907 436 1061 451L1300 380V507H-40Z',ink),
      shape('M-40 485H1340V720H-40Z',jade),
      shape('M-40 486H1340M650 494H1268M172 510H629M791 536H1157M430 553H669',paper,.64,1.5),
      shape(ripples,paper,.66,2)
    ],{keys:drift(11,0,-24)}),
    vector('bank','近岸',[
      shape('M-100 440Q70 464 184 521T462 604Q691 667 1067 603L1360 506V750H-100Z',ink),
      shape('M48 642H1250',paper,.49,1.5),
      shape('M1178 679H1240M1227 667L1240 679L1227 691',paper,1,2)
    ]),
    {slot:'number',kind:'text',label:'卷号',text:'城市漫游    /    '+serial+'    —    10',size:22,x:202,y:84,color:ink},
    {slot:'route',kind:'text',label:'路线',size:24,x:235,y:678,color:paper,bind:{text:'route'},editable:['x','y','size']},
    {slot:'title',kind:'text',label:'城市标题',size:148,x:244,y:234,color:ink,
      bind:{text:'city',entrance:'entrance'},editable:['x','y','size','color']}
  ];
}

export const cityComponent={type:'city',version:1,parameters:{city:'text',route:'text',theme:'color',entrance:'frames'},draw};
export function cityProject(){
  return compileSeries({...project(),name:'城市漫游 · 十城片头',background:ink},cityComponent,rows);
}
