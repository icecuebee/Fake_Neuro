import {priority,chooseCook,digest,saveNeeds} from './life.js';
import {context,invitationReply} from './social.js';
import {objectGoal,sameGoal} from './objectLife.js';
import {fallbackPlan} from '../brain/index.js';
import {anchor,bookmark,canResume,reconsider,resumeSolo} from './resume.js';
import {cooperate} from './cooperation.js';

// One scheduler for rest, the kitchen and the workshop. Session owns interruption.
export function createDaily({actors,roster,kitchen,workshop,pair,media,perform,respondWithMotion,
    now,pause,log,interrupt,refresh,available,begin,end,moveFor}){
  let lifeEnabled=false,cooperation=null;
  const pending=new Map();
  const first=()=>pending.values().next().value;
  const retryDelay=9;
  function resumeState(){
    const b=first();
    if(!b)return null;
    return {id:b.actor,label:b.label,stage:b.stage,attempts:b.attempts,detail:b.detail,
      seconds:b.due===null?null:Math.max(0,Math.ceil(b.due-now())),decisions:b.decisions};
  }
  function revisit(){
    const b=first();
    if(!b||planning)return;
    b.due=now();nextLife=now();
  }
  function forget(b=first()){
    if(!b||planning)return;
    pending.delete(b.actor);
    if(kitchen?.paused&&kitchen.actor.id===b.actor)kitchen.cancel();
    const who=roster.find(x=>x.id===b.actor);
    who.life.objectDelay=75;who.life.goal='已取消';who.life.cooldown=75;
    if(b.goal?.kind==='help')cooperation=null;
    log(null,who.name+' · 已取消'+b.label+'，保留现有物品状态。');
  }
  function pauseCooking(){
    if(!kitchen?.suspend())return false;
    const chef=kitchen.actor;
    if(!pending.has(chef.id)){
      const b=bookmark(chef,null);
      b.stage=kitchen.snapshot().phase;
      b.detail='暂停做饭，保留当前烹饪步骤';
      b.due=now()+retryDelay;
      pending.set(chef.id,b);
      log(null,chef.name+' · '+b.detail);
    }
    return true;
  }
  function afterPlayer(){
    for(const b of pending.values())if(b.due!==null)b.due=now()+retryDelay;
  }
  function heard(a,text){
    if(!/取消(?:原来|之前|刚才)?(?:的)?任务|不用继续|别再(?:浇|做|开|拿)|放弃任务|别继续|^(?:取消|别做了)[。！!]*$/.test(text))return false;
    const b=[...pending.values()].find(b=>b.actor===a.id||b.peer===a.id);
    if(!b)return false;
    forget(b);return true;
  }
  async function decide(a,signal,text,peerTurn,bodyContext,options){
    if(media.mode!=='llm')return {decision:'act',text};
    const result=await media.think(a,'',{signal,stream:false,sceneContext:context(a),requestBudgetMs:pending.has(a.id)?24000:15000,
      peerTurn,bodyContext});
    const reply=invitationReply(result,options);
    if(result.failure||!result.validation?.ok||!result.execution?.decision)
      reply.failure=result.failure||'missing-decision';
    return reply;
  }
  async function speak(a,text,signal){
    const plan=fallbackPlan(1);
    plan.utterance.text=text;
    return perform({a,plan},signal);
  }
  let planning=null,nextLife=0;
  function lifeLabel(a){
    const l=a.life;
    if(!lifeEnabled)return '已暂停';
    if(pending.has(a.id)&&planning!==a)return '记着 · '+pending.get(a.id).label;
    if(l.restSeat&&a.move?.seated)return '坐着恢复精力';
    if(l.objectDelay>0&&l.lastUse&&l.goal)return l.goal;
    const meal=priority(a,pair.carrying(a)),goal=objectGoal(a);
    if(goal&&(!kitchen||goal.score>meal.score))return {help:'想请同伴帮忙',irrigate:'想浇花',inspect:'想看看盒子',store:'想收好物品',drink:'想喝水',tidy:'想整理桌面',rest:'想坐下'}[goal.kind];
    if(kitchen&&meal.score>0)return meal.goal;
    if(a.mind.boundary||a.mind.rest>0)return '先安静一会儿';
    if(pair.carrying(a))return '手里拿着物品';
    if(a.move?.seated)return '坐着休息';
    if(a.mind.energy<.32)return '就地休息';
    if(l.thirst>=65)return '还没找到水';
    return kitchen?meal.goal:'自由活动';
  }
  function setLife(on){
    lifeEnabled=(!!kitchen||workshop)&&on;
    nextLife=now()+4;
    for(const a of roster){
      a.living=lifeEnabled;
      if(!lifeEnabled)a.life.restSeat=null;
    }
    if(!lifeEnabled&&(planning||kitchen?.autonomous))interrupt();
    if(lifeEnabled)afterPlayer();
  }
  function adjustNeed(id,key,value){
    const a=actors.find(b=>b.id===id);
    if(!a||!Number.isFinite(value)||kitchen?.actor||planning)return;
    const n=Math.max(0,Math.min(100,value));
    if(key==='fatigue')a.mind.energy=1-n/100;
    else if(key==='thirst')a.life.thirst=n;
    else if(key==='hunger'){a.life.hunger=n;a.life.cooldown=0}
    else return;
    a.life.objectDelay=0;a.life.goal='';
    saveNeeds(a);nextLife=now()+3;
  }
  function updateLife(dt,t){
    if(!lifeEnabled||document.hidden||document.querySelector('dialog[open]'))return;
    for(const a of actors)digest(a,dt);
    if(t<nextLife||kitchen?.actor&&!kitchen.paused||pair.active||!available()||document.getElementById('line').value.trim())return;
    nextLife=t+1;
    const rested=actors.find(a=>a.life.restSeat&&a.move.seated&&a.mind.energy>=.82&&!a.mind.boundary);
    if(rested){
      rested.life.restSeat=null;
      void rested.move.run('stand');
      return;
    }
    for(const book of pending.values()){
      if(book.due===null||t<book.due||kitchen?.paused&&book.actor!==kitchen.actor.id)continue;
      const a=actors.find(x=>x.id===book.actor);
      if(!a||book.peer&&!actors.some(x=>x.id===book.peer)){
        book.due=null;book.detail='参与者不在场，先等一等';continue;
      }
      void planLife(a,book.goal,book);return;
    }
    // Give the interrupted turn its full quiet window before new work starts.
    if(kitchen?.paused||[...pending.values()].some(b=>b.due!==null))return;
    const free=actors.filter(x=>![...pending.values()].some(b=>b.actor===x.id||b.peer===x.id||b.goal?.kind==='help'));
    const cook=kitchen&&chooseCook(free,p=>pair.carrying(p));
    let best=cook?priority(cook,false).score:0,chosen=cook,goal=null;
    for(const resident of free){
      const candidate=objectGoal(resident);
      if(candidate?.kind==='help'&&pending.size)continue;
      if(candidate&&candidate.score>best){best=candidate.score;chosen=resident;goal=candidate}
    }
    if(chosen)void planLife(chosen,goal);
  }
  async function planLife(a,goal,previous){
    const book=previous??bookmark(a,goal);
    if(previous){book.attempts++;book.due=null;book.detail='重新观察周围';a.life.objectDelay=0}
    planning=a;a.task=true;
    const signal=begin();
    let acted=false,decision='act';
    a.life.steps=[];
    a.life.goal=a.status=goal?'考虑'+({help:'向同伴求助',irrigate:'浇花',inspect:'开盒检查',store:'收好物品',drink:'喝水',rest:'休息',tidy:'整理'})[goal.kind]:'考虑做饭';
    const io={actors,signal,refresh,log,pair,decide,speak,pause,book,moveFor,
      delivered(){
        const once=document.getElementById('pause-delivery');
        if(once?.checked){once.checked=false;interrupt()}
      }};
    try{
      if(previous){
        if(goal?.kind==='rest'&&a.move?.seated){
          a.life.restSeat=a.seat;acted=true;return;
        }
        if(!canResume(a,goal?.kind==='rest')){
          book.detail='当前状态不适合继续，先休息';return;
        }
        if(!goal&&kitchen?.paused){
          if(kitchen.actor!==a||a.life.hunger<25){book.detail='现在不适合继续做饭';return}
          if(await reconsider(a,'从暂停的步骤继续做饭',io)&&canResume(a)&&!signal.aborted)
            acted=kitchen.resume(a);
          return;
        }
        a.handlingObjects=true;
        const approach=book.approach;
        if(approach){
          const worker=actors.find(x=>x.id===approach.id);
          if(!worker||!canResume(worker)||!(await pair.regroup(worker,approach.at,signal)).ok){
            book.detail='暂时无法回到观察位置';return;
          }
          book.approach=null;
        }
        await pause(300);
        if(signal.aborted)return;
        refresh();
        if(goal&&goal.kind!=='help'){
          acted=await resumeSolo(a,io);
          return;
        }
      }
      if(goal?.kind==='help'){
        cooperation={phase:'考虑求助',detail:goal.reason,decisions:[],legs:[],status:'pending'};
        acted=await cooperate(a,goal,cooperation,io);
        if(previous)book.detail=cooperation.detail;
        decision=cooperation.decisions[0]?.decision??'decline';
        return;
      }
      const plan=fallbackPlan(1);
      const reply=await decide(a,signal,goal?'我想'+goal.reason+'。':'有点饿了，我去炒个菜。',
          goal?'这是你自己的生活决定，玩家没有发言。可考虑的打算是「'+goal.reason+'」。根据自己的感受、性格与所见，决定现在做或暂缓。必须给 utterance.execution 对象，decision 选 act 或 decline，order 为 before。':'这是你自己的生活决定，玩家没有发言。根据饥饿、精力和心情决定是否现在为自己做饭。必须填 utterance.execution 对象，decision 选 act 或 decline，order 为 before。',
          goal?'用一句自然的第一人称短句表达打算或拒绝。不要猜测未观察到的内容。只能决定这件事，不能假装已完成、改做别的事或替别人决定。骨骼由场景执行，utterance.body 给 []。':'厨房空闲，可以炒一盘菜。愿意现在去做饭就用 act，否则 decline。只说简短打算，别宣称已经做好或替同伴决定。系统负责做菜和上菜，utterance.body 给 []。');
      decision=reply.decision;plan.utterance.text=reply.text;
      if(signal.aborted||!lifeEnabled)return;
      while(a.phone&&a.phone.mode!=='pocket'&&!signal.aborted)await pause(35);
      if(signal.aborted)return;
      if(decision!=='act'){await perform({a,plan},signal);return}
      if(goal){
        refresh();
        if(!sameGoal(goal,objectGoal(a)))return;
      }
      a.life.goal=goal?goal.reason:'去厨房做饭';
      if(goal&&goal.kind!=='rest')anchor(book,a);
      acted=await respondWithMotion({a,plan,book,move:goal?null:'cook',autonomous:true,goal,
        interaction:{source:'local',validation:{ok:true},execution:{decision,order:'before'}}},signal);
      if(goal){
        if(acted&&goal.kind==='tidy')a.mind.energy=Math.max(0,a.mind.energy-.07);
      }else if(kitchen.actor===a){
        a.mind.energy=Math.max(0,a.mind.energy-.08);
        a.life.goal='做饭中';
      }
    }catch(err){if(!signal.aborted){console.error(err);log(null,a.name+' 暂时没能完成计划。')}}
    finally{
      if(goal){
        a.life.lastUse={kind:goal.kind,decision,item:goal.item,to:goal.to,acted:!!acted,cancelled:signal.aborted};
        a.life.objectDelay=acted?(goal.kind==='inspect'?9:18):75;
        a.life.goal=acted?({help:'已合作完成',irrigate:'已浇花',inspect:'已取出展示',store:'已收好合盖',drink:'喝过水了',tidy:'整理好了',rest:'坐下休息'})[goal.kind]:
          signal.aborted?'已中断':decision==='act'?'暂未完成':'暂缓行动';
        a.status='';
      }else if(kitchen.actor!==a){a.life.goal='稍后再安排';a.life.cooldown=75;a.status=''}
      if(acted&&book.unneeded)a.life.goal='现在不需要了';
      if(signal.aborted&&!acted){
        book.due=now()+retryDelay;
        book.detail='已记住进度，等玩家说完再看现场';
        pending.set(a.id,book);
        log(null,a.name+' · 暂停'+book.label+'，保留任务进度。');
      }else if(previous){
        if(acted){
          pending.delete(a.id);
          log(null,a.name+' · 已处理之前的'+book.label+'任务。');
        }else{
          book.due=null;
          log(null,a.name+' · '+book.detail);
        }
      }
      a.handlingObjects=false;a.task=false;planning=null;end();nextLife=now()+(goal?4:12);
    }
  }
  return {setLife,adjustNeed,revisit,forget,pauseCooking,afterPlayer,heard,resumeState,lifeLabel,updateLife,delay(t){nextLife=t},
    get enabled(){return lifeEnabled},get planning(){return planning},get cooperation(){return cooperation}};
}
