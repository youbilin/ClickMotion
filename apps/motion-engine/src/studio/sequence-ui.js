import {markTrack,recordingMarks,grantFor} from './recording.js';
import {aspectOf,duration,dimensions,pictures,assetFor,maxFrames,reelLimit,appendReel,appendAsset,sourcesAt,includesFrame,movePicture} from './sequence.js';
import {guideSpans,soundCurve} from './audio-mix.js';
import {setupRegions} from './region-ui.js';
import {pinned} from './regions.js';
import {project} from './scene.js';

const $=id=>document.getElementById(id);
const el=(tag,text='')=>{const e=document.createElement(tag);e.textContent=text;return e;};
const secs=f=>(f/30).toFixed(2)+' s';
function field(id,name,value,change,disabled=false,max=reelLimit){
  const l=el('label',name),input=el('input');
  input.id=id;input.type='number';input.value=value;input.min=0;input.max=max;
  input.disabled=disabled;
  input.onchange=()=>change(input.valueAsNumber);
  l.append(input);
  return l;
}

export function setupSequence({button,reselect,get,modify,edit,select,seek,load,player,api,run,stop,reviewCut}){
  const mark=setupRegions({get,modify,seek,stop,button});
  let linkSound=true;
  const control=(fn)=>modify(t=>fn(t.sequence,t));
  const choose=(id,frame)=>{select(id);seek(frame);};
  function append(input,stock=false){
    const {asset,from,count}=input;
    const owner=get().scene;
    if(!owner.sequence&&!stock&&$('keepLayers').checked&&!$('keepLayersLabel').hidden){
      modify(t=>{
        if(input.cuts)appendReel(t,input);
        else appendAsset(t,asset,from,count);
        const len=duration(t);
        for(const o of t.shots[0].objects){
          if(o.span&&o.span.at+o.span.count>len||[...o.keys,...(o.orbit??[])].some(k=>k.frame>=len))
            throw new Error('请选更长的视频以保留现有图层，或取消勾选保留图层');
        }
      });
      seek(0);return;
    }
    if(input.cuts){
      if(!get().scene.sequence){
        const t=project();t.name='我的旅途';appendReel(t,input);load(t);
      }else{
        const at=duration(get().scene);
        modify(t=>appendReel(t,input));seek(at);
      }
      return;
    }
    const {scene}=get();
    if(stock)return control(s=>s.assets.push(asset));
    if(!scene.sequence){
      const t=project();t.name='我的短片';
      appendAsset(t,asset,from,count);
      load(t);
    }else{
      const start=duration(scene);
      modify(t=>appendAsset(t,asset,from,count));
      seek(start);
    }
  }
  for(const mode of ['landscape','portrait'])$(mode).onclick=()=>{
    if(mode!==aspectOf(get().scene))modify(t=>{(t.sequence??t).aspect=mode;});
  };
  $('trace').onclick=run(async()=>{
    stop();
    const {scene,frame}=get();
    const hits=await api('trace',{data:scene,frame});
    if(get().scene!==scene||get().frame!==frame)return;
    const list=$('matches');
    const original=el('video'),hit=hits.find(h=>h.kind==='video');
    const seq=scene.sequence,c=seq.clips.find(v=>v.id===hit.id);
    original.muted=true;
    original.onloadedmetadata=()=>original.currentTime=(hit.startMs+hit.endMs)/2000;
    original.src=assetFor(seq,c).source;
    list.replaceChildren(el('h3','成片第 '+frame+' 帧　'+secs(frame)),original);
    for(const hit of hits){
      const video=hit.kind==='video';
      const b=button((video?'画面':'声音')+'　'+hit.name+'　'+(hit.sourceMs/1000).toFixed(3)+' s',()=>{
        $('origin').close();choose(hit.id,frame);
      });
      list.append(b,el('p','流 '+hit.stream+'　'+(video?'PTS '+hit.pts+'　'+
        hit.startMs.toFixed(2)+'–'+hit.endMs.toFixed(2)+' ms':'音量 '+hit.gain+'%')+'　'+hit.version));
    }
    $('origin').showModal();
  });
  $('origin').onclose=()=>$('matches').replaceChildren();
  $('dismiss').onclick=()=>$('origin').close();
  function clock(scene,frame){
    const hits=scene.sequence?sourcesAt(scene.sequence,frame):[];
    const text=hits.map(h=>(h.kind==='audio'?'♫ ':'')+h.asset.name+' '+secs(h.sourceFrame)).join('　');
    $('sourceTime').textContent=$('sourceTime').title=text;
  }

  function dragSound(b,c,len){
    let start,at;
    b.onpointerdown=e=>{
      if(e.button!==0)return;
      start=e.clientX;at=c.at;
      b.setPointerCapture(e.pointerId);
    };
    b.onpointermove=e=>{
      if(start==null||Math.abs(e.clientX-start)<4 && at===c.at)return;
      at=Math.max(0,Math.min(len-c.count,c.at+Math.round((e.clientX-start)*len/b.parentElement.clientWidth)));
      b.style.left=at/len*100+'%';
      b.querySelector('span').textContent='第 '+at+' 帧';
    };
    b.onpointercancel=()=>{start=null;b.style.left=c.at/len*100+'%';b.querySelector('span').textContent=b.dataset.label;};
    b.onpointerup=()=>{
      if(start==null)return;
      start=null;
      if(at===c.at){b.onpointercancel();return;}
      b.onclick=null;
      control(s=>{
        s.sounds.find(v=>v.id===c.id).at=at;
        s.focus=c.id;
      });
      seek(at);
    };
  }
  function layers(t,len,selected){
    // Group by kind and time, leaving z order in the layer list untouched.
    const rows=$('rows'),items=[...t.shots[0].objects].reverse();
    const tiles=[...rows.querySelectorAll('.clip')].map((clip,i)=>({
      o:items[i],clip,...(items[i].span||{at:0,count:len})
    }));
    rows.replaceChildren();
    for(const [kind,label] of [['component','组件'],['model','模型'],['text','文字'],['circle','圆形'],['vector','图形']]){
      const lines=[];
      for(const {o,clip,at,count} of tiles.filter(v=>v.o.kind===kind).sort((a,b)=>a.at-b.at)){
        let line=lines.find(l=>l.end<=at);
        if(!line){
          const row=el('div'),strip=el('div');
          row.className='track';strip.className='graphics';
          row.append(el('span',label+' '+(lines.length+1)),strip);
          rows.append(row);line={strip};lines.push(line);
        }
        line.end=at+count;
        clip.style.marginLeft='0';
        clip.style.left=100*at/len+'%';
        clip.classList.toggle('chosen',o.id===selected);
        clip.title=(o.label||o.text||label)+'　'+at+'–'+(line.end-1)+' 帧';
        clip.append(el('span',o.text||o.label||label));
        line.strip.append(clip);
      }
    }
  }
  function mixControls(s,c,update){
    const box=el('div');
    box.id='soundMix';
    const wave=el('canvas');
    wave.width=440;wave.height=98;
    const ctx=wave.getContext('2d'),curve=soundCurve(s,c);
    const spans=c.independent?guideSpans(s,c).filter(([a,b])=>a<c.at+c.count&&b>c.at):[];
    const x=f=>f/c.count*wave.width;
    ctx.fillStyle='#423450';
    if(c.duckDb)for(const [a,b] of spans)ctx.fillRect(x(a-c.at),0,x(b-a),98);
    ctx.strokeStyle='#92e9d3';ctx.lineWidth=3;
    ctx.beginPath();
    for(const [f,y] of curve)ctx.lineTo(x(f),91-84*y/(c.gain/100||1));
    ctx.stroke();
    const number=(key,name,max,disabled=false)=>field(key,name,c[key]??0,n=>update(item=>{
      if(n===0)delete item[key];
      else item[key]=n;
    }),disabled,max);
    const apply=button('柔和收尾',()=>update(item=>{
      item.fadeIn=Math.min(9,Math.floor(c.count/2));
      item.fadeOut=Math.min(18,c.count-item.fadeIn);
    }));
    const clear=button('还原曲线',()=>update(item=>{
      delete item.fadeIn;delete item.fadeOut;delete item.duckDb;
      delete item.duckSource;delete item.attack;delete item.release;
    }));
    const tools=el('div');tools.className='tools';tools.append(apply,clear);
    box.append(el('h3','音量曲线'),wave,tools,
      number('fadeIn','淡入 · 帧',c.count-(c.fadeOut??0)),
      number('fadeOut','淡出 · 帧',c.count-(c.fadeIn??0)));
    if(!c.independent){
      const asset=assetFor(s,c);
      const threshold=el('select');
      for(const n of [-48,-42,-36,-30,-24])threshold.append(new Option(n+' dB',n));
      threshold.value=asset.activity?.thresholdDb??-36;
      const label=el('label','有声门限');label.append(threshold);
      const measure=button(c.guide?'重新分析原声':'用这段原声引导配乐',run(async()=>{
        const t=get().scene,db=+threshold.value;
        stop();measure.disabled=true;measure.textContent='分析中…';
        const activity=await player.activity(asset,db);
        if(get().scene.id!==t.id||get().scene.revision!==t.revision)throw new Error('工程已变化，请重新选择声音');
        update((item,seq)=>{
          assetFor(seq,item).activity=activity;
          item.guide=true;
        });
      }));
      box.append(label,measure,el('p','按双声道实际音量判断有声区间，不识别说话人。同一预览素材共用门限。'));
      if(c.guide)box.append(button('取消引导',()=>update(item=>{delete item.guide;})));
    }else{
      const source=el('select'),label=el('label','避让依据');
      source.append(new Option('字幕与同步原声','dialogue'),new Option('标记的有声区间','activity'));
      source.value=c.duckSource??'dialogue';
      source.onchange=()=>update(item=>item.duckSource=source.value);
      label.append(source);box.append(label);
      const toggle=button(c.duckDb?'关闭避让':c.duckSource==='activity'?'配乐避让有声区间':'配乐避让对白',()=>update(item=>{
        if(item.duckDb)delete item.duckDb;
        else item.duckDb=12;
      }));
      toggle.id='duckToggle';toggle.setAttribute('aria-pressed',!!c.duckDb);
      toggle.disabled=!c.duckDb&&!spans.length;
      box.append(toggle);
      if(c.duckDb)box.append(number('duckDb','压低 · dB',30),
        field('attack','提前 · 帧',c.attack??5,n=>update(item=>item.attack=n||5),false,90),
        field('release','恢复 · 帧',c.release??10,n=>update(item=>item.release=n||10),false,90));
      box.append(el('p',spans.length?'匹配到 '+spans.length+' 个区间，只压低本轨。':
        c.duckSource==='activity'?'请选中原声并开启引导。':'没有与字幕同步的原声。'));
    }
    return box;
  }
  function inspect(s,c){
    const a=assetFor(s,c),r=a.ref,video=!!c.crop;
    const update=fn=>control(seq=>fn([...seq.clips,...seq.sounds].find(item=>item.id===c.id),seq));
    const start=r.startFrame+c.from;
    const panel=$('cut');
    const lock=button(c.locked?'解除锁定':video?'锁定镜头':'锁定声音',()=>update(item=>item.locked=!item.locked));
    lock.id='lockClip';
    panel.append(el('h3',(video?'镜头 '+(s.clips.findIndex(v=>v.id===c.id)+1):'声音')+'　'+a.name),
      el('small','原片 '+secs(start)+' — '+secs(start+c.count)),lock);
    if(c.locked)return;
    if(video){
      const revise=button('换镜与调整时长',()=>reviewCut({id:c.id}));
      revise.id='revise';
      const regions=button('标记主体'+(c.protect?' · '+c.protect.regions.length+' 个区域':''),()=>mark(c));
      regions.id='markSubject';
      const browse=button('从原片继续选段',()=>reselect(a));
      browse.id='browseOriginal';
      const streams=button('添加原片的其他音轨…',run(async()=>{
        stop();streams.disabled=true;
        const current=get().scene;
        const {inventory}=await api('source',{data:{source:a.source}});
        if(inventory.assetDigest!==r.assetDigest)throw new Error('原片已变化');
        const options=inventory.streams.filter(v=>v.kind==='audio');
        streams.textContent=options.length?'选择需要分开编辑的声音':'原片没有音轨';
        for(const opt of options){
          const audioStream=opt.streamIndex;
          const text='流 '+audioStream+' · '+opt.channels+' 声道'+(opt.language?' · '+opt.language:'');
          const add=button('＋ '+text,run(async()=>{
            add.disabled=true;
            const existing=s.assets.find(v=>v.ref.assetDigest===r.assetDigest&&v.ref.audioStream===audioStream&&
              start>=v.ref.startFrame&&start+c.count<=v.ref.startFrame+v.ref.frameCount);
            const other=existing??await api('window',{data:{source:a.source,assetDigest:r.assetDigest,
              startFrame:r.startFrame,frameCount:r.frameCount,audioStream,name:a.name.slice(0,55)+' · 流 '+audioStream}});
            if(current.id!==get().scene.id||current.revision!==get().scene.revision)throw new Error('工程已更改');
            control(seq=>{
              if(!existing)seq.assets.push(other);
              const id=crypto.randomUUID();
              seq.sounds.push({id,asset:other.id,from:start-other.ref.startFrame,at:c.at,count:c.count,gain:65,independent:true});
              seq.focus=id;
            });
          }));
          add.disabled=s.sounds.some(v=>{
            const ref=assetFor(s,v).ref;
            return ref.assetDigest===r.assetDigest&&ref.audioStream===audioStream&&
              ref.startFrame+v.from===start&&v.count===c.count&&v.at===c.at;
          });
          streams.parentElement?.insertBefore(add,streams.nextSibling);
        }
      }));
      panel.append(revise,browse,streams,regions);
      const marks=recordingMarks(s,c);
      if(marks){
        const active=c.actionShare===grantFor(a,c);
        const grant=button(active?'停止共享本镜操作时间':'仅向 AI 共享本镜操作时间',()=>update(item=>{
          if(active)delete item.actionShare;
          else item.actionShare=grantFor(a,c);
        }));
        grant.setAttribute('aria-pressed',active);
        const label=el('p',marks.clicks.length+' 次原始点击 · '+marks.gaps.length+' 段摄像头空档。只共享成片时间，不含图像。修改剪口后重新授权。');
        panel.append(label,grant);
        if(marks.clicks.length){
          panel.append(button('下一次点击',()=>{
            const next=marks.clicks.find(v=>Math.floor(v/1000)>get().frame)??marks.clicks[0];
            seek(Math.floor(next/1000));
          }));
        }
      }
      if(c.protect){
        const mode=s.aspect,subject=c.camera?.[mode]?.region;
        const camera=button('智能运镜 · '+(mode==='portrait'?'竖版':'横版')+
          (pinned(c,mode)?'已固定':subject?'跟随 '+subject:''),()=>mark(c,mode));
        camera.id='cameraOpen';panel.append(camera);
      }
    }
    panel.append(
      field('sourceIn','原片入点 · 帧',start,n=>{
        if(!video)return update(item=>item.from=n-r.startFrame);
        $('sourceIn').value=start;
        reviewCut({id:c.id,from:n-r.startFrame});
      },false,r.startFrame+r.frameCount-1),
      field('length','时长 · 帧',c.count,n=>{
        if(!video)return update(item=>item.count=n);
        $('length').value=c.count;
        reviewCut({id:c.id,count:n});
      }),
      field('position','成片起帧',c.at,n=>update(item=>item.at=n),video),
      el('p','可用原片范围 '+r.startFrame+'–'+(r.startFrame+r.frameCount-1)+' 帧，流 '+(video?r.videoStream:r.audioStream)));
    if(video){
      const k=s.aspect,index=s.clips.findIndex(v=>v.id===c.id);
      const tools=el('div');tools.className='tools';
      if(s.captions||s.longForm){
        const label=el('label','移镜时带上匹配原声'),box=el('input');
        box.type='checkbox';box.id='ccLinkSound';box.checked=linkSound;
        box.onchange=()=>{linkSound=box.checked;};
        label.title='只移动与画面同步、时长相同的非独立原声。独立或手工错开的声音保留在原处。';
        label.append(box);panel.append(label);
      }
      for(const dir of [-1,1]){
        const b=button(dir<0?'左移镜头':'右移镜头',()=>control(seq=>movePicture(seq,index,dir,!!(seq.captions||seq.longForm)&&linkSound)));
        b.disabled=!s.clips[index+dir];
        tools.append(b);
      }
      const remove=button('移除画面，保留声音',()=>control(seq=>{
        seq.clips.splice(index,1);
        seq.focus=seq.clips[Math.min(index,seq.clips.length-1)].id;
      }));
      remove.disabled=s.clips.length===1;
      panel.append(tools,remove,el('hr'),el('h3',(k==='portrait'?'竖版':'横版')+'取景'),
        ...['水平','垂直'].map((name,i)=>field('crop'+i,name+'位置 %',c.crop[k][i],
          n=>update(item=>{item.crop[k][i]=n;(item.cropPinned??={})[k]=true;}),false,100)),
        button(pinned(c,k)?'解除取景固定':c.camera?.[k]?'暂停运镜，使用固定取景':'固定当前取景',()=>update(item=>{(item.cropPinned??={})[k]=!pinned(item,k);})),
        el('p',s.captions||s.longForm?'字幕轨跟随画面。独立或错开的声音保留原位。换镜只改画面，请核对对白。':
          '只调整当前画幅的裁切位置。移动镜头时，原声和固定图层留在原处。'));
    }else{
      const independent=button(c.independent?'独立音轨 · 改为匹配画面':'标为独立音轨',()=>update(item=>{
        item.independent=!item.independent;
        if(!item.independent)delete item.duckDb;
        else delete item.guide;
      }));
      independent.id='independent';
      independent.title='粗剪时独立音轨固定在成片时间，匹配原声跟随画面。';
      panel.append(independent);
      panel.append(field('gain','音量 %',c.gain,n=>update(item=>item.gain=n),false,100),
        mixControls(s,c,update),
        el('p','横向拖动波形或修改成片起帧，调整声音进场时间。音量设为 0 可静音。'),
        button('移除声音',()=>control(seq=>{
          seq.sounds=seq.sounds.filter(v=>v.id!==c.id);
          seq.focus=seq.clips[0].id;
        })));
    }
  }

  function refresh(t,selected,o){
    const s=t.sequence,len=duration(t),[w,h]=dimensions(t);
    document.body.classList.toggle('editing',!!s);
    $('resolution').textContent=w+' × '+h+'　/　30 fps';
    $('total').textContent=secs(len).replace(' s',' 秒');
    $('frame').max=$('seek').max=len-1;
    $('last').textContent='/ '+(len-1);
    $('ticks').replaceChildren(...Array.from({length:7},(_,i)=>el('span',+(i*len/180).toFixed(2)+'s')));
    $('aspect').hidden=!!t.series;
    for(const id of ['landscape','portrait'])$(id).setAttribute('aria-pressed',id===aspectOf(t));
    for(const id of ['library','trace','sourceTime','stock','roughOpen','dialogueOpen'])$(id).hidden=!s;
    for(const id of ['cut','library','lanes','timing'])$(id).replaceChildren();
    $('timing').hidden=!o||!!t.series;
    if(!s&&o&&!t.series){
      const span=o.span??{at:0,count:len};
      $('timing').append(el('hr'),el('h3','显示时间'),
        field('showAt','出现帧',span.at,at=>edit({span:{at,count:Math.min(span.count,len-at)}}),o.locked,len-1),
        field('showFor','持续帧',span.count,count=>edit({span:{...span,count}}),o.locked,len-span.at));
    }
    $('cut').hidden=true;
    $('sequence').hidden=!!t.series;
    $('sequence').querySelector('span').textContent=s?'追加 MP4':'新建多段剪辑';
    player.sync(s);
    if(!s)return;
    $('dialogueOpen').hidden=!!s.dialogue?.sourceWide;
    $('stock').disabled=s.assets.length>=(s.longForm?24:12);
    $('board').textContent=(s.longForm?'长片 · ':'')+s.clips.length+' 个镜头';
    $('import').hidden=$('settings').hidden=$('cities').hidden=$('example').hidden=true;
    const clips=pictures(s);
    for(const a of s.assets){
      const first=clips.find(v=>v.asset===a.id);
      const row=el('div');
      const asset=button(a.name,()=>{if(first)choose(first.id,first.at);});
      asset.replaceChildren(el('span',a.name));
      if(first)asset.prepend(player.poster(a,first));
      asset.title=a.name+' · '+secs(a.ref.frameCount);
      const more=button('＋',()=>append({asset:a,from:0,count:Math.min(a.ref.frameCount,maxFrames(s)-len)}));
      more.title='再用一次画面与原声';more.disabled=len>=maxFrames(s);
      const sound=button('♫',()=>control(seq=>{
        const at=get().frame,id=crypto.randomUUID();
        seq.sounds.push({id,at,asset:a.id,from:0,count:Math.min(a.ref.frameCount,len-at),gain:60,independent:true});
        seq.focus=id;
      }));
      sound.title='从指针处添加独立原声';sound.disabled=a.ref.audioStream==='mute';
      row.append(asset,more,sound);$('library').append(row);
    }
    const current=[...clips,...s.sounds].find(c=>c.id===selected);
    if(current){
      $('hint').hidden=$('kind').hidden=true;
      $('cut').hidden=false;
      inspect(s,current);
    }
    if(o){
      const span=o.span??{at:0,count:len};
      const follow=el('select'),label=el('label','跟随');
      follow.id='follow';
      follow.append(new Option('固定时间',''),...clips.map((c,i)=>new Option((i+1)+' · '+assetFor(s,c).name,c.id)));
      follow.value=o.follow??'';
      follow.disabled=!!o.locked;
      follow.onchange=()=>edit({span,follow:follow.value||undefined});
      label.append(follow);
      $('timing').append(el('hr'),el('h3','显示时间'),
        label,
        field('showAt','出现帧',span.at,at=>edit({span:{at,count:Math.min(span.count,len-at)}}),o.locked),
        field('showFor','持续帧',span.count,count=>edit({span:{...span,count}}),o.locked));
    }

    // Pack non-overlapping sounds into the same row. Overlaps always
    // remain visible and clickable, even if their waveforms are identical.
    const lanes=[];
    for(const c of [...s.sounds].sort((a,b)=>a.at-b.at)){
      let slot=lanes.find(l=>l.at(-1).at+l.at(-1).count<=c.at);
      if(!slot){slot=[];lanes.push(slot);}
      slot.push(c);
    }
    const track=(name,items)=>{
      const row=el('div'),strip=el('div');
      row.className='track';strip.className='strip';
      for(const c of items){
        const a=assetFor(s,c),video=!!c.crop;
        const b=button('',e=>{
          const bounds=b.getBoundingClientRect();
          const f=e.detail?Math.floor(c.count*(e.clientX-bounds.left)/bounds.width):0;
          choose(c.id,c.at+Math.max(0,Math.min(c.count-1,f)));
        });
        b.className=video?'picture':'sound';
        b.dataset.id=c.id;b.setAttribute('aria-pressed',c.id===selected);
        b.style.left=c.at/len*100+'%';b.style.width=c.count/len*100+'%';
        const label=(c.locked?'▣ ':'')+(c.duckDb?'配乐 −'+c.duckDb+' dB · ':c.independent?'独立 · ':'')+a.name+'　'+(video?secs(c.count):c.gain+'%');
        b.dataset.label=label;
        b.title=label+'　'+c.at+'–'+(c.at+c.count-1)+' 帧';
        if(video&&c.protect){
          b.classList.add('protected');
          b.title+='　已标记 '+c.protect.regions.length+' 个区域';
        }
        if(video && c.count/len>.12)b.append(player.poster(a,c));
        if(!video){
          const wave=el('canvas');wave.width=Math.max(8,c.count*3);wave.height=40;
          b.append(wave);player.waveform(wave,a,c,s);
          if(!c.locked)dragSound(b,c,len);
          else b.style.cursor='pointer';
        }
        b.append(el('span',label));
        strip.append(b);
      }
      row.append(el('span',name),strip);$('lanes').append(row);
    };
    layers(t,len,selected);
    track('画面',clips);
    markTrack(s,clips,len,choose);
    lanes.forEach((l,i)=>track((l.every(c=>c.duckDb)?'配乐 ':l.every(c=>c.independent)?'独立 ':'声音 ')+(i+1),l));
  }
  return {append,refresh,clock};
}
