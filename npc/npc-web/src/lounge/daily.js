import {priority,chooseCook,digest,saveNeeds} from './life.js';
import {context,invitationReply} from './social.js';
import {objectGoal,sameGoal} from './objectLife.js';
import {fallbackPlan} from '../brain/index.js';
import {cooperate} from './cooperation.js';

// One scheduler for rest, the kitchen and the workshop. Session owns interruption.
export function createDaily({actors,roster,kitchen,workshop,pair,media,perform,respondWithMotion,
    now,pause,log,interrupt,refresh,available,begin,end}){
  let lifeEnabled=false,cooperation=null;
  async function decide(a,signal,text,peerTurn,bodyContext){
    if(media.mode!=='llm')return {decision:'act',text};
    const result=await media.think(a,'',{signal,stream:false,sceneContext:context(a),requestBudgetMs:15000,
      peerTurn,bodyContext});
    const reply=invitationReply(result);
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
    if(t<nextLife||kitchen?.actor||pair.active||!available()||document.getElementById('line').value.trim())return;
    nextLife=t+1;
    const rested=actors.find(a=>a.life.restSeat&&a.move.seated&&a.mind.energy>=.82&&!a.mind.boundary);
    if(rested){
      rested.life.restSeat=null;
      void rested.move.run('stand');
      return;
    }
    const cook=kitchen&&chooseCook(actors,p=>pair.carrying(p));
    let best=cook?priority(cook,false).score:0,chosen=cook,goal=null;
    for(const resident of actors){
      const candidate=objectGoal(resident);
      if(candidate&&candidate.score>best){best=candidate.score;chosen=resident;goal=candidate}
    }
    if(chosen)void planLife(chosen,goal);
  }
  async function planLife(a,goal){
    planning=a;a.task=true;
    const signal=begin();
    let acted=false,decision='act';
    a.life.steps=[];
    a.life.goal=a.status=goal?'考虑'+({help:'向同伴求助',irrigate:'浇花',inspect:'开盒检查',store:'收好物品',drink:'喝水',rest:'休息',tidy:'整理'})[goal.kind]:'考虑做饭';
    try{
      if(goal?.kind==='help'){
        cooperation={phase:'考虑求助',detail:goal.reason,decisions:[],legs:[],status:'pending'};
        acted=await cooperate(a,goal,cooperation,{actors,signal,refresh,log,pair,decide,speak,pause});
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
      acted=await respondWithMotion({a,plan,move:goal?null:'cook',autonomous:true,goal,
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
      a.task=false;planning=null;end();nextLife=now()+(goal?4:12);
    }
  }
  return {setLife,adjustNeed,lifeLabel,updateLife,delay(t){nextLife=t},
    get enabled(){return lifeEnabled},get planning(){return planning},get cooperation(){return cooperation}};
}
