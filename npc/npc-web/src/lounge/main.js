import {profiles,initialProfile} from './temperament.js';
import {sunset} from './sunset.js';
import {workshopScene} from './workshop.js';
import workshop from './workshop.json';
import base from './lounge.json';
import {bindSocial} from './social.js';
import studio from './studio.json';
import {createWorld,variant} from './world.js';
import {buildStage} from './stage.js';
import {createSession} from './session.js';

const $=q=>document.querySelector(q);
const all=q=>[...document.querySelectorAll(q)];
$('#reset').onclick=()=>location.reload();

async function start(){
  const params=new URLSearchParams(location.search);
  const joint=import.meta.env.MODE==='npc-joint';
  const alternate=params.get('scene')==='studio';
  const lab=params.get('scene')==='workshop';
  const tools=lab&&params.get('kit')==='tools';
  const warm=!lab&&!alternate&&params.get('scene')!=='lounge';
  const kit=params.get('kit')||'large',team=lab&&['garden','loan'].includes(kit);
  const trial=$('#trial');
  if(['none','all'].includes(params.get('trial')))trial.value=params.get('trial');
  const scene=lab?workshopScene(base,workshop,kit,trial.value):alternate?variant(base,studio):warm?sunset(base):base;
  if(lab){
    $('#kit').value=kit;
    if(tools){
      $('#trial-options').hidden=false;
      trial.onchange=()=>{params.set('trial',trial.value);location.search=params};
    }
    if(team||tools||kit==='tasks'){
      $('#task-tools').hidden=false;
      $('#empty-cup').onclick=()=>run.emptyCup();
    }
    if(team){
      $('[data-focus="water"]').textContent='交接近景';
      $('[data-focus="box"]').textContent=kit==='garden'?'浇花近景':'开盒近景';
      $('#team').hidden=false;
      $('#delivery-option').hidden=false;
    }
    $('#kit').onchange=e=>{params.set('kit',e.target.value);location.search=params;};
    $('#workshop').hidden=false;
    $('[data-place]').parentElement.style.display='none';
    $('.hint').textContent='右侧选择角色 · 请她拿放物品 · 切换大小会重置场景';
  }
  if(warm){
    document.querySelector('canvas').parentElement.querySelector('.hint')?.replaceChildren('选择落座对象后点沙发或吧椅 · 再点起身 · 点厨具走近');
    $('#screen').hidden=true;
    $('#screen').style.display='none';
    for(const id of ['left','right'])document.querySelector('[data-place="'+id+'"]').textContent=id==='left'?'边桌':'茶几';
  }
  $('#title').textContent='多人互动';
  document.title=scene.name+' · 多角色体验 · 统一版';
  $('#preset').value=lab?'workshop':alternate?'studio':warm?'sunset':'lounge';
  $('#preset').onchange=e=>{location.search='?scene='+e.target.value;};
  const world=createWorld(scene);
  const badges=new Map();
  const cards=new Map();
  const cast=$('#cast');
  let changing=false;
  for(const actor of world.actors.values()){
    if(actor.kind!=='npc')continue;
    cast.add(new Option('1 位 · '+actor.name,actor.id));
    const card=document.createElement('div');
    card.className='card';
    card.style.setProperty('--ink',actor.color);
    card.innerHTML='<div><span></span><em></em><b></b></div><p></p><p></p>';
    card.querySelector('span').textContent=actor.name;
    if(warm||lab){
      const controls=warm?{hunger:'饥饿',thirst:'口渴',fatigue:'疲劳'}:{thirst:'口渴',fatigue:'疲劳'};
      for(const [key,name] of Object.entries(controls)){
        const control=document.createElement('label');
        control.className='need';
        control.innerHTML='<output></output><input type="range" min="0" max="100">';
        const slider=control.querySelector('input');
        slider.id=key+'-'+actor.id;
        slider.dataset.key=key;slider.dataset.label=name;
        slider.setAttribute('aria-label',actor.name+'的'+name+'程度');
        slider.oninput=()=>run.adjustNeed(actor.id,key,slider.valueAsNumber);
        card.append(control);
      }
      card.querySelector('.need').append(document.createElement('strong'));
    }
    const trait=document.createElement('select');
    trait.className='trait';trait.disabled=true;
    trait.setAttribute('aria-label',actor.name+'的性格');
    for(const style of Object.keys(profiles))trait.add(new Option(style,style));
    trait.value=initialProfile(actor);
    trait.onchange=()=>run.profile(actor.id,trait.value);
    card.querySelector('em').before(trait);
    const badge=document.createElement('div');
    badge.className='badge';
    badge.textContent=actor.name;
    badge.style.color=actor.color;
    badge.style.setProperty('--ink',actor.color);
    $('.tools').before(badge);
    badges.set(actor.id,badge);
    cards.set(actor.id,card);
    $('#cards').append(card);
  }
  function log(actor,msg,to){
    const row=document.createElement('p'),who=document.createElement('strong');
    who.style.color=actor?.color??'#627369';
    who.textContent=(actor?.name??'提示')+(to?' → '+(world.actors.get(to)?.name??'大家'):'');
    row.append(who,msg);
    const list=$('#log');
    list.append(row);
    if(list.childElementCount>100)list.firstChild.remove();
    list.scrollTop=list.scrollHeight;
  }
  const stage=await buildStage($('canvas'),world);
  const run=await createSession(stage,world,log);
  for(const picker of all('.trait'))picker.disabled=false;
  const pauseSocial=bindSocial(run,log);
  if(warm||lab){
    $('#life-hint').textContent=(team?'开启自主生活。按 Esc 或发言打断，稍后自动评估。也可勾选交接后暂停，再试着移杯或倒空。蓝色桌垫是交接位置。':tools?'开启自主生活，看她们接水、用磁吸棒开盒。红灯表示尝试失败，切换故障会重置场景。':lab?$('#kit').value==='tasks'?'开启自主生活，观察最后一口水和盒内探索。青绿色桌垫是展示区。':'调高口渴或疲劳试试。青绿色桌垫是收纳区。':'还会根据饥饿、口渴和疲劳决定做饭、喝水或休息。')+'API 模式开启自主生活会产生费用。';
    $('#life').hidden=$('#life-hint').hidden=false;
    $('#revisit').onclick=()=>run.revisit();
    $('#cancel-task').onclick=()=>run.forget();
    $('#move-away').onclick=()=>run.place('left');
    $('#move-right').onclick=()=>run.place('right');
    $('#life').onclick=()=>{run.setLife(!run.snapshot().lifeEnabled);show(run.snapshot())};
  }
  let shelfKey='';
  function showObjects(state){
    const a=state.actors.find(x=>x.id===$('#observer').value);
    if(!a)return;
    if(!$('#task-tools').hidden){
      $('#empty-cup').disabled=state.busy||!['left','right','storage','relay'].includes(state.holder);
      const current=state.actors.find(b=>b.id===state.planning);
      const note=current?current.name+' · '+(current.status||current.life.goal):
        state.lifeEnabled?state.actors.map(b=>b.name+' · '+b.life.goal).join('　'):'点击上方「自主生活关」开始';
      if(team){
        const info=state.cooperation;
        const message=!state.lifeEnabled?'点「自主生活关」开始':
          current&&info?.status!=='pending'?note:info?.phase||note;
        if($('.hint').textContent!==message)$('.hint').textContent=message;
        const detail=info?.detail||'双方各自观察，等有需要时开口求助。';
        if($('#team-note').textContent!==detail)$('#team-note').textContent=detail;
      }
      if(tools){
        const blocked=current?.life.steps?.at(-1)?.blocked;
        const message=current?[current.name,blocked,current.life.goal].filter(Boolean).join(' · '):
          state.lifeEnabled?note:'点「自主生活关」开始 · 红灯表示尝试失败';
        if($('.hint').textContent!==message)$('.hint').textContent=message;
      }
      if($('#task-note').textContent!==note)$('#task-note').textContent=note;
    }
    const key=JSON.stringify([a.id,a.seated,a.held,state.busy,a.objects.map(o=>[o.id,o.possible,o.holder,o.occupied,o.servings,o.opened,o.support,o.failed,o.latched])]);
    if(shelfKey===key)return;
    shelfKey=key;
    const shelf=$('#shelf');
    shelf.replaceChildren();
    const action=(row,label,command)=>{
      const btn=document.createElement('button');
      btn.textContent=label;
      btn.disabled=state.busy;
      btn.onclick=()=>say(command,a.id);
      row.append(btn);
    };
    const held=a.objects.find(o=>o.holder==='npc');
    if(a.seated)action(shelf,'站起来','站起来');
    for(const o of a.objects){
      const row=document.createElement('div'),info=document.createElement('span');
      info.textContent=o.name+(o.holder==='npc'?' · 手中':o.occupied?' · 已占用':o.container?'':o.hands===2?' · 双手':o.hands?' · 单手':'');
      if(o.type==='planter')info.textContent+=o.dry?' · 缺水':' · 湿润';
      if(o.use==='drink')info.textContent+=o.servings?' · 余'+o.servings+'口':' · 空杯';
      if(o.container)info.textContent+=o.latched?' · 磁吸扣紧':o.opened?' · 已打开':' · 未打开';
      if(o.failed)info.textContent+=' · 故障';
      else if(o.type==='dispenser'&&!o.possible.includes('refill'))info.textContent+=' · 暂不可用';
      if(o.type==='ball'&&o.support)info.textContent+=' · '+a.objects.find(t=>t.id===o.support)?.name;
      info.title=o.purpose;
      row.append(info);
      if(!a.seated){
        if(o.possible.includes('pick_up'))action(row,'拿起','拿起'+o.name);
        if(held&&(o.type==='table'||o.opened&&o.accepts===held.type)&&o.possible.includes('support'))action(row,o.container?'放回盒里':o.receives?'放到'+o.name:'放到这里','把'+held.name+'放回'+o.name+'上');
        if(o.possible.includes('sit')&&o.id===a.seat)action(row,'坐下','坐下');
      }
      shelf.append(row);
    }
    if(!shelf.childNodes.length)shelf.textContent='暂时没看到可用物品';
  }
  function updateCast(){
    const state=run.snapshot();
    const solo=state.actors.length===1;
    const ids=state.actors.map(a=>a.id);
    if(warm){
      $('#seat-picker').hidden=false;
      const picker=$('#seat-actor'),selected=picker.value;
      picker.replaceChildren(new Option('玩家','player_1'),...state.actors.map(a=>new Option(a.name,a.id)));
      if(ids.includes(selected))picker.value=selected;
      picker.onchange=()=>picker.blur();
    }
    if(lab){
      const picker=$('#observer'),old=picker.value;
      picker.replaceChildren(...state.actors.map(a=>new Option(a.name+'的视野',a.id)));
      if(ids.includes(old))picker.value=old;
      picker.onchange=()=>showObjects(run.snapshot());
      $('#inspect').onclick=()=>say('你能用什么？',picker.value);
    }
    cast.value=solo?ids[0]:'all';
    for(const [id,card] of cards){
      card.hidden=!ids.includes(id);
      if(card.hidden)badges.get(id).hidden=true;
    }
    const to=$('#to'),old=to.value;
    to.replaceChildren();
    if(!solo)to.add(new Option('对大家说','all'));
    for(const a of state.actors)to.add(new Option('对'+a.name+'说',a.id));
    if(!solo&&ids.includes(old)&&!to.disabled)to.value=old;
    to.disabled=solo;
    $('#line').placeholder='试试「（点头）你好」或「'+state.actors.at(-1).name+'，坐下」';
    for(const el of all('#proposal,#chat,#auto'))el.hidden=solo;
    $('#solo').hidden=!solo;
    if(solo)pauseSocial();
    show(state);
  }
  cast.onchange=async()=>{
    changing=true;
    cast.disabled=true;
    try{await run.setRoster(cast.value);}
    finally{changing=false;updateCast();}
    cast.blur();
  };
  updateCast();
  if(joint&&parent!==window){
    window.addEventListener('message',e=>{
      if(e.source!==parent||e.origin!=='http://127.0.0.1:4180'||e.data?.type!=='npc-panel')return;
      $('#media').showModal();
    });
  }
  window.__lounge=()=>structuredClone(run.snapshot());
  $('#interrupt').onclick=()=>run.interrupt();
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!document.querySelector('dialog[open]'))run.interrupt();
  });
  const say=async (text,to=$('#to').value)=>{
    try{await run.say(text,to);}
    catch(err){console.error(err);log(null,'这次对话中断了。'+err.message);}
  };
  $('form').onsubmit=e=>{
    e.preventDefault();
    if(!run.snapshot().busy||run.social()||run.snapshot().planning){
      say($('#line').value.trim());
      $('#line').value='';
      $('#line').blur();
    }
  };
  for(const btn of all('[data-say]'))btn.onclick=()=>say(btn.dataset.say);
  for(const btn of all('[data-place]'))btn.onclick=()=>run.place(btn.dataset.place);
  for(const id of ['screen','light'])$('#'+id).onclick=()=>run.toggle(id);
  $('#home').onclick=run.home;
  $('#wave').onclick=run.wave;
  let overhead=false;
  const focusButtons=all('[data-focus]');
  const markView=key=>focusButtons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.focus===key)));
  markView('all');
  for(const button of focusButtons)button.onclick=()=>{
    const key=button.dataset.focus;
    overhead=false;
    $('#view').textContent='俯视';
    markView(key);
    stage.view(false,key);
  };
  $('#view').onclick=()=>{
    markView(overhead?'all':'');
    stage.view(overhead=!overhead);
    $('#view').textContent=overhead?'平视':'俯视';
  };
  function show(state){
    for(const a of state.actors){
      const card=cards.get(a.id);
      if(warm||lab){
        for(const slider of card.querySelectorAll('.need input')){
          const {key,label}=slider.dataset;
          const n=key==='fatigue'?100-a.energy:a.life[key];
          slider.disabled=!!state.cooking?.actor||!!state.planning;
          if(!slider.matches(':active'))slider.value=n;
          slider.previousElementSibling.textContent=label+' '+n+'%';
        }
        card.querySelector('.need strong').textContent=a.life.goal;
      }
      card.querySelector('em').textContent=a.mood+' · 精力 '+a.energy+'%';
      card.title='精力 '+a.energy+'% · '+a.reason;
      card.querySelector('b').textContent=a.status||(a.speaking?'说话中':a.seated?'坐着':a.crouched?'蹲着':a.held?'手持'+a.held:'站立');
      const [sight,cup]=card.querySelectorAll('p');
      const seen=[...(a.seen?['你']:[]),...a.peers];
      sight.textContent=seen.length?'看见了'+seen.join('、'):'暂时没看见人';
      const f=a.fact;
      cup.textContent=!f?'杯子 · 位置未知':'杯子 · '+(a.sees?'亲眼看到':f.source==='self'?'上次看到':'听'+f.source+'说')+'在'+f.where;
    }
    if(lab)showObjects(state);
    for(const btn of all('[data-place]'))btn.setAttribute('aria-pressed',btn.dataset.place===state.holder);
    for(const btn of all('[data-say],#send'))btn.disabled=state.busy&&!state.social&&!state.planning;
    cast.disabled=changing||(state.busy&&!state.social);
    cast.title=cast.disabled?'当前回应结束后可调整人数':'留在本场景，选择在场的 NPC';
    $('#proposal').disabled=state.busy;
    $('#life').setAttribute('aria-pressed',state.lifeEnabled);
    const saved=state.resume;
    $('#reminder').hidden=!saved;
    if(saved){
      const name=state.actors.find(x=>x.id===saved.id)?.name??'离场角色';
      $('#remembered').textContent=name+' · '+saved.label;
      $('#recheck').textContent=state.planning?'评估与执行中':!state.lifeEnabled?'生活已暂停':state.busy?'等待交流结束':
        saved.seconds===null?'等待再评估':saved.seconds?saved.seconds+' 秒后评估':'等待空闲';
      const detail=state.cooperation?.status==='pending'?state.cooperation.detail:saved.detail;
      if($('#resume-note').textContent!==detail)$('#resume-note').textContent=detail;
      $('#revisit').disabled=state.busy||!state.lifeEnabled;
      $('#cancel-task').disabled=state.busy;
      $('#change-desk').hidden=!team||state.busy||!['relay','left','right'].includes(state.holder);
      $('#move-away').disabled=state.holder==='left';
      $('#move-right').disabled=state.holder==='right';
    }
    $('#life').textContent=state.lifeEnabled?'自主生活开':'自主生活关';
    $('#interrupt').hidden=(!state.busy&&!state.cooking?.actor)||state.social;
    $('#screen').textContent=state.screen?'收起屏风':'展开屏风';
    $('#light').textContent=state.light?'关闭落地灯':'打开落地灯';
    $('#state').textContent=(state.mode==='llm'?'API':'本地模拟')+(state.busy?' · 互动中':' · 共 '+(state.actors.length+1)+' 人');
    $('#signal').textContent=(state.live?'真人跟踪':joint?'等待动捕 · 可打字':'键盘模式')+(state.voice?' · 朗读中':'');
    $('#chat').disabled=!!state.cooking?.actor||state.busy&&!state.social;
    $('#chat').textContent=state.social?'结束交谈':$('#proposal').value==='talk'?'让她们聊聊':'发出邀请';
    $('#wave').disabled=state.busy&&!state.social||state.live;
  }
  const bubble=$('#speech'),toggle=$('#balloons'),viewport=$('.viewport');
  const pref='lounge.showSpeech';
  let enabled=true,shown;
  try{enabled=localStorage.getItem(pref)!=='no';}catch{}
  function renderOption(){
    toggle.setAttribute('aria-pressed',enabled);
    toggle.textContent=enabled?'气泡开':'气泡关';
    if(!enabled)bubble.hidden=true;
  }
  renderOption();
  toggle.onclick=()=>{
    enabled=!enabled;
    renderOption();
    try{localStorage.setItem(pref,enabled?'yes':'no');}catch{}
  };
  function balloon(line,p){
    const actor=world.actors.get(line.id);
    if(shown!==line){
      shown=line;
      bubble.dataset.actor=line.id;
      bubble.style.setProperty('--ink',actor.color??'#434775');
      bubble.querySelector('b').textContent=actor.name;
      bubble.querySelector('p').textContent=line.text;
    }
    bubble.hidden=false;
    const w=viewport.clientWidth,h=viewport.clientHeight;
    const x=(p.x+1)*w/2,y=(1-p.y)*h/2;
    const bw=bubble.offsetWidth,bh=bubble.offsetHeight;
    const left=Math.max(6,Math.min(w-bw-6,x-bw*.45));
    const below=y<bh+24 && y+bh+65<h;
    bubble.classList.toggle('below',below);
    bubble.style.left=left+'px';
    bubble.style.top=Math.max(6,Math.min(h-bh-6,below?y+58:y-bh-21))+'px';
    bubble.style.setProperty('--tail',Math.max(19,Math.min(bw-19,x-left))+'px');
  }
  let last=performance.now(),paint=-1;
  function frame(t){
    try{
      run.update(Math.min(.08,(t-last)/1000));last=t;
      stage.render();
      let visible=false;
      run.labels((id,p,talking,line)=>{
        const outside=p.z>1||p.z<0||Math.abs(p.x)>1||Math.abs(p.y)>1;
        if(line&&enabled&&!outside){balloon(line,p);visible=true;}
        const badge=badges.get(id);
        if(!badge)return;
        badge.hidden=outside||!!line&&enabled;
        badge.style.left=((p.x+1)*50)+'%';
        badge.style.top=((1-p.y)*50)+'%';
        badge.classList.toggle('talking',talking);
      });
      if(!visible)bubble.hidden=true;
      if(t-paint>120||paint===-1){show(run.snapshot());paint=t;}
      requestAnimationFrame(frame);
    }catch(err){fail(err);}
  }
  $('main').inert=false;
  $('#loading').hidden=true;
  if(team)log(null,'开启自主生活后观察求助、商量和交接。Esc 可以打断，刷新可重置物品。');
  else if(tools)log(null,'开启「自主生活」开始。先看接水近景，再看开盒近景。遇到故障时留意红灯和换用提示。');
  else if(lab&&$('#kit').value==='tasks')log(null,'点「自主生活关」开始。右侧可以切换接水和开盒近景，Esc 可打断动作。');
  else if(lab)log(null,'点右上方「自主生活关」开启。青绿色桌垫是收纳区，切换屏风可以改变视野。');
  else if(alternate)log(null,'这里换了座位。展开屏风，移动杯子，再向两人提问。');
  else if(warm)log(null,'试试“林曳，去厨房做点菜”“小屿，坐到三人沙发上”“林曳，去坐单人沙发”或“坐到吧台中间的椅子上”。');
  else log(null,'试试“杯子在哪？”或打开自主交流。你可以随时打字插话，说“停下”或“继续”。');
  frame(last);
}
function fail(err){
  console.error(err);
  $('#state').textContent='运行中断';
  $('#loading').hidden=false;
  $('#loading').textContent='客厅加载失败，请检查启动窗口。'+err.message;
}
start().catch(fail);
