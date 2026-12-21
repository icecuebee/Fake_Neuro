import {senseTargets,perceivedItems,requestObject,resolveObject,descriptions} from './objects.js';
import {initialProfile,relaxedStance,setProfile} from './temperament.js';
import {createKitchen,cookingRequest} from './cooking.js';
import {playerNavigation} from './player-navigation.js';
import {selectSeat} from './sunset.js';
import {phoneQuestion} from './phone-feed.js';
import {makeEmbrace} from '../motion/npc-embrace.mjs';
import {runInteraction} from '../motion/turn-order.mjs';
import {clearView} from '../link/vision.js';
import {createPhone} from './phone.js';
import {searchForPlayer} from './search.js';
import {playerRoute,findPath} from './player-route.js';
import * as T from 'three';
import {createPair} from './pair.js';
import {feeling,recover,react} from './disposition.js';
import {createLipsync} from '../play/lipsync.js';
import {connectPose,live,liveEpoch} from '../link/live.js';
import {createRoleplayPlayer,parseRoleplay} from '../play/roleplay.js';
import {createTurns} from '../play/turns.js';
import {createConversation} from './conversation.js';
import {reactToPlayer} from './reactions.js';
import {connectPlayer} from '../link/panel.js';
import {mediaControls} from './media.js';
import {objectGoal,sameGoal,useObject} from './objectLife.js';
import {needs,digest,feed,saveNeeds,shareMeal,willingGuest,priority,chooseCook} from './life.js';
import {considerInvitation,invitationReply,tasting,context,perceived,remember} from './social.js';
import persona from '../../prompts/persona.json';
import {loadVRM} from '../avatar/load.js';
import {createResident} from '../interaction/resident.js';
import {createPlayerMotion} from '../play/playerMotion.js';
import {createPipeline} from '../perceive/pipeline.js';
import {readEnvironment} from '../perceive/environment.js';
import {fallbackPlan} from '../brain/index.js';
import {roomMotion} from '../motion/room-motion.mjs';

const now=()=>performance.now()/1000;
const hidden={seen:false};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export async function createSession(stage,world,log){
  const {scene,occluder,nodes}=stage;
  const people=[...world.actors.values()];
  const models=new Map(await Promise.all(people.map(async p=>{
    try{return [p.id,await loadVRM(p.model)]}
    catch(error){
      if(p.model!=='/lin-preview.vrm')throw error;
      log(null,'林曳的本地模型不可用，暂用原预览模型。');
      return [p.id,await loadVRM('/npc-preview.vrm')];
    }
  })));
  const roster=people.filter(p=>p.kind==='npc').map(p=>{
    const vrm=models.get(p.id);
    scene.add(vrm.scene);
    vrm.scene.position.set(p.x,0,p.z);
    vrm.scene.updateMatrixWorld(true);
    const style=initialProfile(p),character={...persona,id:p.id,name:p.name};
    const actor={...p,life:needs(p.id,world.decor==='workshop'),persona:character,...createResident({id:p.id,vrm,scene,occluder,style,
      occupied:()=>busy&&!imitating||media.playing||pair.active||document.hidden,
      persona:character}),
      lips:createLipsync({seed:7}),objects:[],speaking:false,observed:null};
    actor.relax=relaxedStance(actor);
    setProfile(actor,style,false);
    return actor;
  });
  const joint=import.meta.env.MODE==='npc-joint'&&parent!==window;
  // Keep loaded models, personalities and voice assignments stable. Only active
  // residents participate in simulation, perception, collisions and dialogue.
  const actors=roster.slice();
  const media=mediaControls(joint,roster,log);
  if(joint)connectPose();
  const me=world.actors.get('player_1');
  const motion=createPlayerMotion({vrm:models.get(me.id),scene,npc:{getHeadWorld:p=>actors[0].rig.getHeadWorld(p)},tintAmount:0});
  const {body,playerAvatar,playerGesture}=motion;
  let lifeEnabled=false;
  const kitchen=world.decor==='sunset'?createKitchen({scene,body,log,available:()=>!busy&&!media.playing,
    onBite:feed,
    onFinish(chef,done){
      chef.life.goal=done?'饭后休息':'稍后再安排';
      chef.life.cooldown=done?45:90;
      nextLife=now()+15;
    },
    diningSeat(a){
      const peer=actors.find(b=>b!==a);
      const seats=['bar1','bar0','bar2'];
      return seats.find(id=>peer&&world.owner(id)===peer.id)??seats.find(id=>!world.owner(id));
    },
    async invite(a,place){
      busy=true;turns.open();
      const signal=turns.signal;
      let guest;
      try{
        if(kitchen.autonomous){
          a.life.goal='自己用餐';
          if(actors.length===1||!shareMeal(a))return;
          a.life.goal='邀请同伴';
        }
        const plan=fallbackPlan(1);
        plan.utterance.text=a.profile.invite;
        const heard=await perform({a,plan},signal);
        if(signal.aborted)return;
        guest=actors.find(b=>b!==a&&heard.has(b.id));
        if(!guest){
          if(kitchen.autonomous)a.life.goal='无人应答，自己吃';
          return;
        }
        guest.task=true;
        const seat=place&&(!world.owner(place)||world.owner(place)===guest.id)?place:null;
        const answer=fallbackPlan(1);
        let accept=!!seat&&!pair.carrying(guest);
        answer.utterance.text=accept?guest.profile.accept:seat?'我手里还拿着东西，先不吃啦。':'没空座了，你们先吃吧。';
        let asked=false;
        if(accept&&kitchen.autonomous&&(guest.mind.boundary||guest.mind.rest>0||guest.mind.energy<.25)){
          accept=false;answer.utterance.text='我想先休息一下，你先吃吧。';
        }else if(accept&&media.mode==='llm'){
          guest.status='考虑是否一起吃饭';
          const reply=await considerInvitation(media,guest,a,plan.utterance.text,'这次邀请是一起吃刚做好的菜。吧台有空位，接受后会坐下尝菜',signal);
          if(signal.aborted)return;
          accept=reply.decision==='act';
          asked=reply.decision==='ask';
          answer.utterance.text=reply.text;
        }else if(accept&&kitchen.autonomous&&!willingGuest(guest)){
          accept=false;
          answer.utterance.text=guest.life.hunger<25?'我还不饿，你先吃吧。':'我先歇歇，你吃吧。';
        }
        const listeners=await perform({a:guest,plan:answer},signal);
        if(signal.aborted)return;
        if(kitchen.autonomous){
          if(!listeners.has(a.id)){a.life.goal='没听清，自己吃';return}
          a.life.goal=accept?'分餐，等同伴先尝':asked?'先留一份':'自己用餐';
          if(!accept){
            if(asked)kitchen.savePortion();
            const follow=fallbackPlan(1);
            follow.utterance.text=asked?'那我先吃，给你留一点。':'好，那我先自己吃啦。';
            await perform({a,plan:follow},signal);
          }
        }
        if(!accept||signal.aborted||pair.carrying(guest))return;
        while(guest.phone&&guest.phone.mode!=='pocket'&&!signal.aborted)await pause(30);
        if(signal.aborted)return;
        if(!guest.move.seated||guest.seat!==seat){
          const result=await moveFor(guest,'sit','',signal,seat);
          if(signal.aborted)return;
          if(!result.ok){log(null,result.message||'暂时无法落座。');return}
        }
        if(guest.move.seated&&world.owner(seat)===guest.id){
          a.mealReaction=null;
          const limit=kitchen.autonomous?(tasting(answer.utterance.text)||guest.life.hunger<30?1:2):Infinity;
          if(kitchen.eat(guest,{limit}))log(null,guest.name+' · 从口袋取出餐勺，开始吃饭');
        }
      }catch{if(!signal.aborted)log(null,'菜已上桌，邀请中断。')}
      finally{if(guest){guest.task=false;guest.status=''}busy=false}
    }}):null;
  const legs=playerAvatar.rig.legs;
  const nav=world.decor==='sunset'?playerNavigation({stage,world,body,legs,actors,log,playerId:me.id,seatActor:()=>document.getElementById('seat-actor').value,seatNpc}):null;
  if(nav){legs.worldSeat=true;legs.hipHeight=.54}
  const home=()=>{nav?.reset();body.teleport(me.x,me.z,me.yaw)};
  home();
  body.setVisible(false);
  const sync=()=>stage.sync(id=>id===me.id?playerAvatar.rig:actors.find(a=>a.id===id)?.rig);
  for(const a of actors){
    a.pipeline=a===actors[0]?motion.pipeline:createPipeline({templates:motion.observation.templates});
    if(!a.seat)continue;

    const room={
      get chair(){return nodes.get(a.seat)},
      get seated(){return !!world.owner(a.seat)&&world.owner(a.seat)!==a.id;},
      get mode(){return this.seated?'occupied':'idle';},
      set reserved(value){if(value)world.reserve(a.seat,a.id);else world.release(a.seat,a.id);}
    };
    a.move=a.vrm.roomMotion=roomMotion(T,{
      rig:a.rig,room,body,findPath,occupied:()=>false,
      world:()=>({objects:a.objects.filter(o=>o.id===a.seat)}),
      blocked:(from,to)=>world.blocked(from,to,.13,world.decor==='sunset'?null:a.seat)||
        actors.some(b=>a!==b && new T.Line3(from,to).closestPointToPoint(
          b.vrm.scene.position,true,new T.Vector3()).distanceTo(b.vrm.scene.position)<.42),
      notice:message=>{a.status=message;}
    });
  }
  const pair=createPair({actors,world,nodes,body,log});
  for(const a of roster){
    const blocked=(p,q)=>world.blocked(p,q,.155)||actors.some(b=>a!==b&&
      new T.Line3(p,q).closestPointToPoint(b.vrm.scene.position,true,new T.Vector3()).distanceTo(b.vrm.scene.position)<.42);
    if(a.id==='yu')a.phone=createPhone(a);
    a.blocked=blocked;
    a.canTarget=()=>clearView(a.entry,playerAvatar.visible&&!document.hidden);
    a.contact=a.vrm.embrace=makeEmbrace(T,{
      rig:a.rig,body,playerAvatar,director:a.directorIK,blocked,canTarget:a.canTarget,
      planRoute:(...args)=>playerRoute(...args,blocked),
      occupied:()=>pair.active||pair.carrying(a)||a.move?.phase||a.move?.seated||a.move?.crouched,
      note:(msg,error)=>{a.status=msg;if(error)log(null,a.name+'：'+msg)}
    });
  }
  for(const a of actors)a.standingHeight=a.rig.getHeadWorld(new T.Vector3()).y;
  const props=[...world.items.values()].filter(o=>o.skills);
  function perceive(time){
    const entities=[body.entity(),...actors.map(b=>({id:b.id,kind:'npc',pos:b.vrm.scene.position,
      height:b.rig.getHeadWorld(new T.Vector3()).y/.85,speaking:b.speaking}))];
    for(const a of actors){
      const self=a.rig.getHeadGaze();
      a.frame=a.gate.update(self,entities.filter(e=>e.id!==a.id),time);
      const entry=a.entry=a.frame.entities.find(e=>e.id===me.id);
      const other=actors.find(b=>b!==a);
      const peer=other&&perceived(a,other.id);
      const hand=peer?.seen&&peer.visibleBones.includes('rightHand')&&other.rig.readPalm('right');
      if(hand&&hand.point.y>other.rig.getHeadWorld(new T.Vector3()).y-.16&&
          !occluder.query(self.eye,hand.point))a.raisedUntil=time+4;
      const objects=senseTargets(props,nodes,world,a,me,peer);
      a.objects=perceivedItems(readEnvironment({...self,objects,occluded:(p,q)=>occluder.query(p,q),
        palmSeen:entry?.seen&&entry.visibility==='clear'&&entry.visibleBones?.includes('rightHand'),
        locateCup:true}).objects,world);
      a.sees=a.objects.some(o=>o.id==='cup');
      if(a.sees){
        const holder=world.get('cup').holder;
        const cup=a.objects.find(o=>o.id==='cup');
        a.notebook.see('cup',holder===me.id?'你手里':world.actors.has(holder)?
          world.actors.get(holder).name+'手里':cup.support?world.get(cup.support).name+'上':'视野里');
      }
    }
  }
  let busy=false,lastSense=-1,line=null;
  function samplePlayer(t,dt){
    // Sample the model once, then apply a separate visibility gate per listener.
    const primary=!document.hidden&&actors.includes(roster[0])?roster[0].entry:hidden;
    return motion.advance(t,primary??hidden,dt,(_,epoch,time,measured)=>{
      for(const b of actors)if(b.pipeline!==motion.pipeline)
        b.pipeline.push(measured,time,epoch,document.hidden?hidden:b.entry??hidden);
    });
  }
  async function noticeMeal(chef,guest){
    if(busy||chef.mealReaction||!perceived(chef,guest.id)?.seen)return;
    chef.mealReaction='watch';
    busy=true;turns.open();
    const signal=turns.signal;
    const current=()=>!signal.aborted&&kitchen.guest===guest&&kitchen.actor===chef&&perceived(chef,guest.id)?.seen;
    try{
      const event=guest.name+'坐在吧台前，刚用勺子吃了一口你做的菜。';
      remember(chef,'亲眼看到',event);
      let choice=chef.style==='活泼'?'ask':'smile',question=guest.name+'，好吃吗？';
      if(media.mode==='llm'){
        const result=await media.think(chef,'',{signal,sceneContext:context(chef),stream:false,
          requestBudgetMs:12000,peerTurn:'你亲眼看到'+event+'玩家没有发言。按性格选择一种反应。utterance.text 填“微笑”、“安静”或一句询问味道的简短问句。不要移动，不替对方回答。'});
        if(!current())return;
        const text=result.plan?.utterance?.text?.trim()||'';
        choice=!result.validation?.ok||result.failure||result.source!=='llm'?'smile':
          /^(微笑|笑眯眯)/.test(text)?'smile':
          /好吃|味道|合口|口味|尝起来|咸|淡|辣|怎么样|如何/.test(text)&&/[?？]|吗|怎么样|如何|好吃不/.test(text)?'ask':'watch';
        if(choice==='ask')question=text;
      }
      if(!current())return;
      chef.mealReaction=choice;
      if(choice==='watch')return;
      chef.smileAt=now();
      if(choice==='ask'){
        const plan=fallbackPlan(1);
        plan.utterance.text=question;
        await perform({a:chef,plan},signal);
      }
    }catch{if(current()){chef.mealReaction='smile';chef.smileAt=now()}}
    finally{busy=false}
  }
  // Runs only from an idle, visible room. Claim the same turn as manual commands
  // before awaiting a model so two residents cannot reserve the same stove.
  let planning=null,nextLife=0;
  function lifeLabel(a){
    const l=a.life;
    if(!lifeEnabled)return '已暂停';
    if(l.restSeat&&a.move?.seated)return '坐着恢复精力';
    if(l.objectDelay>0&&l.lastUse&&l.goal)return l.goal;
    const meal=priority(a,pair.carrying(a)),goal=objectGoal(a);
    if(goal&&(!kitchen||goal.score>meal.score))return {inspect:'想看看盒子',store:'想收好物品',drink:'想喝水',tidy:'想整理桌面',rest:'想坐下'}[goal.kind];
    if(kitchen&&meal.score>0)return meal.goal;
    if(a.mind.boundary||a.mind.rest>0)return '先安静一会儿';
    if(pair.carrying(a))return '手里拿着物品';
    if(a.move?.seated)return '坐着休息';
    if(a.mind.energy<.32)return '就地休息';
    if(l.thirst>=65)return '还没找到水';
    return kitchen?meal.goal:'自由活动';
  }
  function setLife(on){
    lifeEnabled=(!!kitchen||world.decor==='workshop')&&on;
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
    if(t<nextLife||busy||kitchen?.actor||pair.active||!available()||document.getElementById('line').value.trim())return;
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
    planning=a;busy=true;turns.open();a.task=true;
    const signal=turns.signal;
    let acted=false,decision='act';
    a.life.steps=[];
    a.life.goal=a.status=goal?'考虑'+({inspect:'开盒检查',store:'收好物品',drink:'喝水',rest:'休息',tidy:'整理'})[goal.kind]:'考虑做饭';
    try{
      const plan=fallbackPlan(1);
      plan.utterance.text=goal?'我想'+goal.reason+'。':'有点饿了，我去炒个菜。';
      if(media.mode==='llm'){
        const result=await media.think(a,'',{signal,stream:false,sceneContext:context(a),requestBudgetMs:15000,
          peerTurn:goal?'这是你自己的生活决定，玩家没有发言。可考虑的打算是「'+goal.reason+'」。根据自己的感受、性格与所见，决定现在做或暂缓。必须给 utterance.execution 对象，decision 选 act 或 decline，order 为 before。':'这是你自己的生活决定，玩家没有发言。根据饥饿、精力和心情决定是否现在为自己做饭。必须填 utterance.execution 对象，decision 选 act 或 decline，order 为 before。',
          bodyContext:goal?'用一句自然的第一人称短句表达打算或拒绝。不要猜测未观察到的内容。只能决定这件事，不能假装已完成、改做别的事或替别人决定。骨骼由场景执行，utterance.body 给 []。':'厨房空闲，可以炒一盘菜。愿意现在去做饭就用 act，否则 decline。只说简短打算，别宣称已经做好或替同伴决定。系统负责做菜和上菜，utterance.body 给 []。'});
        if(signal.aborted)return;
        const reply=invitationReply(result);
        decision=reply.decision;plan.utterance.text=reply.text;
      }
      if(signal.aborted||!lifeEnabled)return;
      while(a.phone&&a.phone.mode!=='pocket'&&!signal.aborted)await pause(35);
      if(signal.aborted)return;
      if(decision!=='act'){await perform({a,plan},signal);return}
      if(goal){
        sync();perceive(now());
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
        a.life.goal=acted?({inspect:'已取出展示',store:'已收好合盖',drink:'喝过水了',tidy:'整理好了',rest:'坐下休息'})[goal.kind]:
          signal.aborted?'已中断':decision==='act'?'暂未完成':'暂缓行动';
        a.status='';
      }else if(kitchen.actor!==a){a.life.goal='稍后再安排';a.life.cooldown=75;a.status=''}
      a.task=false;planning=null;busy=false;nextLife=now()+(goal?4:12);
    }
  }
  function update(dt){
    const t=now(),prev=body.pos.clone();
    updateLife(dt,t);
    if(!nav?.update(dt)){
    body.update(dt,{enabled:!document.activeElement?.matches('input,select,textarea'),turnDt:dt});
    if(world.blocked(prev,body.pos)||actors.some(a=>body.pos.distanceTo(a.vrm.scene.position)<Math.min(.42,prev.distanceTo(a.vrm.scene.position))))
      body.teleport(prev.x,prev.z);
    }
    pair.tick(dt);
    stage.showHands(pair.active||actors.some(a=>Math.abs(a.vrm.scene.position.x)<.65));
    for(const a of actors){
      a.relax.restore();
      if(!busy){
        const energy=a.mind.energy;
        recover(a.mind,dt);
        if(lifeEnabled){
          const resting=energy<.32&&!a.objects.some(o=>o.possible.includes('sit'));
          const gain=a.move?.seated ? .032 : resting ? .005 : -.0017;
          a.mind.energy=Math.min(1,Math.max(0,energy+gain*dt));
        }
      }
      if(!a.move?.seated)a.life.restSeat=null;
      if(!pair.active)a.move?.update(dt);
      a.search?.(dt);
      a.contact.update(dt);
      kitchen?.update(a,dt);
      const cooking=kitchen?.actor===a||kitchen?.guest===a;
      const working=!!(cooking||a.task||a.search||a.contact.phase||pair.active||pair.carrying(a)||a.move?.phase||a.move?.seated||a.move?.crouched);
      const phone=a.phone?.update(dt,!busy&&!working&&!a.player.playing,a.called||meeting&&!pair.active,working);
      const drift=a.idle.update(dt),play=a.player.sample(dt);
      if(a.speaking&&a.explicitMind&&!a.mind.boundary&&a.rig.motor.mood?.state)
        a.mind.state=a.rig.motor.mood.state;
      const other=meeting&&actors.find(b=>b!==a);
      const peer=other&&perceived(a,other.id);
      const target=peer&&(peer.seen||peer.heard)?other.rig.getHeadWorld(new T.Vector3()):
        a.entry?.seen||a.entry?.heard?playerAvatar.rig.getHeadWorld(new T.Vector3()):null;
      // During a chain, look ahead at working height instead of tracking the player
      // across the room. This is a turn of the head, never a wider visibility gate.
      const yaw=a.rig.stance.state.yaw;
      const reading=a.handlingObjects?new T.Vector3(Math.sin(yaw),1.04,Math.cos(yaw)).add(a.vrm.scene.position):
        cooking?kitchen.gaze(a):a.phone?.target;
      const face=a.phone?.feed.expressions(play.expressions)??play.expressions;
      const age=t-a.smileAt;
      const smile=kitchen?.actor===a&&kitchen.guest&&age>=0&&age<4.5?
        .72*T.MathUtils.smoothstep(age,0,.5)*T.MathUtils.smoothstep(4.5-age,0,.9):0;
      a.rig.apply({dt,gestureBones:phone?{...play.gestureBones,...phone}:play.gestureBones,idleBones:drift.bones,restHands:drift.restHands,
        expressions:smile?{...face,happy:Math.max(face?.happy??0,smile)}:face,blink:drift.blink,mouth:pair.sipping(a)?{shape:'oh',open:.26}:a.lips.active?a.lips.sample():kitchen?.guest===a?kitchen.mouth:play.mouth,gaze:reading?'player':play.gaze,
        gazeTarget:reading??(a.search?null:target),headWant:a.handlingObjects?.65:cooking?.86:target&&!a.search&&!a.phone?.lift&&!a.move?.phase?a.attention.update(peer?.seen||peer?.heard?peer:a.entry,dt):0,saccade:reading?null:drift.saccade,camera:reading?null:stage.camera});
      const engaged=working||a.directorIK.active||a.speaking||a.player.playing||a.rig.stance.state.stepping||a.rig.stance.state.drop>.01;
      a.relax.apply(dt,engaged,actors.find(b=>b!==a)?.relax.reserved);
      kitchen?.pose(a,dt);
      a.relax.handoff.finish(dt,engaged?'task':a.phone&&a.phone.mode!=='pocket'?'phone':'idle');
      a.phone?.attach();
    }
    const action=samplePlayer(t,dt);
    sync();
    if(t-lastSense<.075)return;
    lastSense=t;
    perceive(t);
    if(kitchen?.guest&&kitchen.guest!==kitchen.actor&&kitchen.actor&&!kitchen.actor.mealReaction&&kitchen.snapshot().bites>0)noticeMeal(kitchen.actor,kitchen.guest);
    for(const a of actors){
      const note=reactToPlayer(a,{now:t,action,body,playerAvatar,
        occupied:kitchen?.actor===a||kitchen?.guest===a||busy&&!imitating||!!a.move?.phase||pair.carrying(a),onWave:stop});
      if(note)log(a,note);
    }
  }
  async function seatNpc(id,seat){
    const a=actors.find(actor=>actor.id===id);
    if(!a)return;
    if(busy||pair.active||kitchen?.actor===a){log(null,'正在互动，等本轮结束后再选座位。');return}
    if(pair.carrying(a)){log(null,'请先把手里的东西放到桌上。');return}
    if(world.owner(seat)&&world.owner(seat)!==id){log(null,'这个位置已经有人了。');return}
    busy=true;a.task=true;turns.open();
    const signal=turns.signal;
    try{
      const rise=a.move.seated&&a.seat===seat;
      while(a.phone&&a.phone.mode!=='pocket'&&!signal.aborted)await pause(30);
      if(signal.aborted)return;
      const result=await moveFor(a,rise?'stand':'sit','',signal,seat);
      if(!signal.aborted)log(null,a.name+' · '+result.message);
    }catch{log(null,'落座中断，请重新选择座位。')}
    finally{a.task=false;busy=false}
  }
  async function moveFor(a,kind,text,signal,selected){
    if(['sit','walk','find'].includes(kind)){
      const chosen=selected??selectSeat(a,text,world);
      if(chosen!==a.seat){
        if(world.owner(chosen))return {ok:false,message:'那个位置有人了。'};
        if(a.move.seated)await a.move.run('stand');
        if(signal.aborted)return {ok:false};
        if(world.owner(chosen))return {ok:false,message:'那个位置有人了。'};
        a.seat=chosen;
      }
    }
    return a.move.run(kind,!!selected);
  }
  function motionAnswer(a,text,result,kind){
    const {plan,body,execution}=result;
    const sceneJob=Array.isArray(body)&&body.find(step=>step?.who==='scene'&&
      ['chair','posture'].includes(step.target)&&['sit','walk','stand','crouch','half','squat','find'].includes(step.action));
    const move=kind||sceneJob?.action;
    const contact=!move&&a.contact.relevant(body);
    const self=!move&&!contact&&(a.directorIK.validate(body).length||a.directorIK.local(text).length);
    if(!move&&!contact&&!self){
      // Scheduling metadata alone must not erase ordinary compiled gestures.
      if(execution?.decision&&execution.decision!=='act')return {a,plan:{...plan,body:[],timeline:[]}};
      return {a,plan};
    }
    return {a,plan,interaction:result,move,contact,self,text};
  }
  const objectCommand=text=>{
    const request=requestObject(text);
    return request&&props.some(o=>o.prop&&[o.name,'水杯','杯子','盒','盒子'].includes(request.name))?request:null;
  };
  async function reply(a,text,view,signal){
    const plan=fallbackPlan(1);
    const recalled=a.phone?.feed.answer(text);
    if(recalled){
      plan.utterance.text=recalled;
      return {a,plan};
    }
    const request=objectCommand(text);
    if(request){
      const job=resolveObject(a.objects,request);
      if(!job||a.move?.seated||a.move?.crouched||a.mind.boundary){
        plan.utterance.text=a.mind.boundary?'我想先歇歇。':a.move?.seated||a.move?.crouched?'我得先站起来。':
          '我现在没法确认能这样拿放。请检查视线、空手和桌面。';
        return {a,plan};
      }
      plan.utterance.text=job.verb==='pick_up'?'我来拿。':'好，我放回桌上。';
      const r=media.mode==='llm'?await media.think(a,text,{signal,stream:false,requestBudgetMs:15000,
        sceneContext:context(a),isCurrent:()=>!signal.aborted,
        bodyContext:'在当前可见物品中决定是否执行请求，必须填写 utterance.execution.decision（act、ask 或 decline）。由场景负责拿放，别提前说完成。'}):
        {plan,source:'mock',validation:{ok:true},execution:{decision:'act',order:'before'}};
      if(r.execution?.decision!=='act'||!r.validation?.ok||r.failure)
        return {a,plan:{...r.plan,timeline:[],body:[]}};
      return {a,plan:r.plan,interaction:r,job,text};
    }
    if(/^(你能看到什么物品|有哪些可用物品|你能用什么)[？?]?$/.test(text)){
      plan.utterance.text=descriptions(a.objects)||'我还没看到可用的物品。';
      return {a,plan};
    }
    const kind=kitchen&&cookingRequest(text)?'cook':a.move?.intent(text);
    a.contact.begin(text);
    let report;
    if(/^(先|请)?(停下|停|别动|别靠近|别碰我|安静|休息一下)[！!。]*$/.test(text)){
      react(a.mind,'stop');plan.utterance.text='好，我先停下来。';
    }else if(/^(继续|继续聊|可以继续了|放松点)[！!。]*$/.test(text)){
      react(a.mind,'invite');plan.utterance.text='好，我们继续吧。';
    }else if(kind&&pair.carrying(a)){
      plan.utterance.text='手里有'+world.held(a.id).name+'，先放回桌上再动吧。';
    }else if(kind==='cook'&&media.mode==='mock'){
      plan.utterance.text=a.profile.cook;
      return motionAnswer(a,text,{plan,source:'mock',validation:{ok:true}},kind);
    }else if(kind&&media.mode==='mock'){
      const result=await moveFor(a,kind,text,signal);
      a.status='';
      plan.utterance.text=result.message;
    }else if(/杯/.test(text)&&(/哪|位置|看见|看到/.test(text)||media.mode==='mock')){
      const f=a.notebook.recall('cup');
      if(a.sees&&f){
        report=f.where;
        plan.utterance.text='我看见杯子在'+report+'。';
      }else if(f?.source==='self')plan.utterance.text='上次看到是在'+f.where+'，现在看不见了。';
      else if(f)plan.utterance.text='听'+f.source+'说在'+f.where+'，我还没亲眼看见。';
      else plan.utterance.text='我这边没看到杯子，还不知道在哪儿。';
    }else if(media.mode==='mock'&&(a.contact.relevant()||a.directorIK.local(text).length)){
      plan.utterance.text='好。';
      return motionAnswer(a,text,{plan,source:'mock',validation:{ok:true}});
    }else if(media.mode==='mock'&&/^(你好|嗨|打个招呼|大家好)[！!。？?]*$/.test(text)){
      plan.utterance.text=a.greeting;
      plan.timeline=[{ch:'head',sem:'nod',amp:'small',t0:0,dur:.63}];
    }else if(media.mode==='mock'&&/聊聊|说点什么|想聊什么|在想什么/.test(text)){
      plan.utterance.text=a.profile.chat;
    }else{
      a.status='正在思考';
      try{
        const result=await media.think(a,text,{signal,isCurrent:()=>!signal.aborted,sceneContext:context(a),gesture:view?.gesture,
          bodyContext:a.contact.context(a.canTarget())+
            '\n动作协议：顶层 body 只用于普通表演。骨骼目标写入 utterance.body，执行决定写入 utterance.execution。本人动作 who=self，玩家互动 who=player。'+
            (kind==='cook'?'厨房有炒锅，本次只炒一盘菜，不要承诺具体菜名或数量。愿意做菜就用 act，只说准备去做。完成后系统会另行招呼大家。':'')+
            (kind?'玩家请求场景动作 '+kind+'。场景控制器可完成，愿意做就给 decision=act，拒绝或追问分别给 decline 或 ask。':'')+
            (a.contact.relevant()?'已识别玩家互动请求，控制器会自动走近和绕行。决定执行时给出 act，不要仅复述。':''),visibleExpression:view?.face,stream:false,requestBudgetMs:18000});
        return motionAnswer(a,text,result,kind);
      }finally{a.status='';}
    }
    return {a,plan,report};
  }
  const roleplay=createRoleplayPlayer({
    input:playerGesture,show:()=>{},
    sample:t=>{
      if(live()||document.hidden)roleplay.stop();
      else samplePlayer(t);
    }
  });
  function say(raw,target){
    const parsed=parseRoleplay(raw);
    if(parsed.error)return log(null,parsed.error);
    return playerTurn(parsed,target);
  }
  // HTTP text is speech, never interpreted as locally typed commands.
  function receive(event){
    return playerTurn(event,document.getElementById('to').value);
  }
  async function playerTurn({text:raw,actions=[],cupAction,vision},target){
    const input=raw?.trim()??'';
    // A new player turn supersedes a spontaneous plan. Wait for the exact
    // turn to unwind before opening the next one, including its grip cleanup.
    if(planning&&input){
      interrupt();
      while(planning)await pause(24);
    }
    if(meeting){
      stop();
      while(meeting)await pause(24);
    }
    if(busy)return;
    busy=true;
    turns.open();
    const signal=turns.signal;
    try{
      let views=vision??visions();
      if((actions.length||cupAction)&&live()){
        log(null,'真人跟踪期间由摄像头控制动作，只发送对白。');
      }else if(cupAction==='cancel'){
        playerGesture.release();
      }else if(cupAction||actions.some(a=>a.offer)||actions.length&&world.get('cup').holder===me.id){
        log(null,'请用场景里的水杯控件取放杯子。玩家与 NPC 当面交接请使用原单人页。');
      }else if(actions.length){
        const offsets=new Map(),since=now();
        imitating=!input;
        await roleplay.run({text:input,actions},(epoch,offset)=>offsets.set(epoch,offset));
        imitating=false;
        if(signal.aborted||!input)return;
        views=live()?visions():visions({since,epochs:new Set(offsets.keys()),offsets});
      }
      if(!input){
        for(const a of actors){
          const view=views?.get(a.id);
          if(kitchen?.actor===a||!view||signal.aborted)continue;
          const plan=fallbackPlan(1);
          plan.utterance.text=view.face?'我看见你'+view.face+'了。':'我看到你的动作了。';
          const response=media.mode==='llm'?await reply(a,'',view,signal):{a,plan};
          if(response.interaction)await respondWithMotion(response,signal);
          else await perform(response,signal);
        }
        return;
      }
      const named=roster.find(a=>input.startsWith(a.name)||a.id==='lin'&&input.startsWith('零一'));
      if(named&&!actors.includes(named)){log(null,named.name+'当前不在场。');return;}
      const text=named?input.slice(named.name.length).replace(/^[，,、\s]+/,'')||'你好':input;
      const to=named?.id??target;
      log(me,input,to);
      const ms=Math.min(4800,1150+input.length*75);
      line={id:me.id,text:input};
      body.markSpeaking(ms/1000);
      sync();perceive(now());
      const listeners=actors.filter(a=>a.entry?.heard&&(to==='all'||to===a.id));
      if(kitchen?.actor){
        if(listeners.includes(kitchen.actor)&&/停下|别做|取消|别炒/.test(text)){
          kitchen.cancel();log(null,'做菜已停止。');return;
        }
        if(cookingRequest(text)||listeners.length===1&&listeners[0]===kitchen.actor){
          log(null,kitchen.actor.name+'正在忙着做菜。');return;
        }
        if(listeners.includes(kitchen.actor))listeners.splice(listeners.indexOf(kitchen.actor),1);
      }
      if(kitchen&&cookingRequest(text)&&listeners.length>1)listeners.splice(1);
      const reader=listeners.find(a=>a.phone);
      if(reader&&to==='all'&&phoneQuestion(text))listeners.splice(0,listeners.length,reader);
      for(const a of listeners)a.called=true;
      const current=line;
      const speaking=(async()=>{
        const end=now()+ms/1000;
        while(!signal.aborted&&now()<end)await pause(40);
        if(line===current)line=null;
      })();
      if(!listeners.length){await speaking;if(!signal.aborted)log(null,'对方没有听到，试着走近一点。');return;}
      const suggestion=/^(?:你们|请你们|两位|请)?(靠近一点|走近一点|握个?手|击个?掌|递杯子?|递个杯子|把杯子递给对方)[吧呀！!。？?]*$/.exec(text)?.[1];
      if(suggestion&&kitchen?.actor){log(null,'等上菜后再一起互动吧。');return}
      if(suggestion){
        if(actors.length<2){log(null,'需要两位 NPC 才能一起互动。');await speaking;return;}
        for(const a of listeners)remember(a,'玩家',input);
        await speaking;
        if(signal.aborted)return;
        busy=false;
        const kind=suggestion.includes('杯')?'give':suggestion.includes('握')?'shake':
          suggestion.includes('击')?'five':'near';
        return await converse(kind,false,listeners.length===1?listeners[0]:null);
      }
      // A request addressed to everyone must not send two bodies into one spot.
      for(const a of listeners)a.contact.begin(text);
      const propRequest=objectCommand(text);
      if(propRequest&&listeners.length>1){
        const chosen=listeners.find(a=>resolveObject(a.objects,propRequest))??listeners[0];
        listeners.splice(0,listeners.length,chosen);
      }
      const candidates=listeners.filter(a=>a.contact.relevant());
      if(candidates.length>1){
        const chosen=candidates.find(a=>a.canTarget()&&!pair.carrying(a))??candidates[0];
        listeners.splice(0,listeners.length,chosen);
      }
      for(const a of listeners){
        a.task=!!propRequest||kitchen&&cookingRequest(text)||a.contact.relevant()||!!a.directorIK.local(text).length||!!a.move?.intent(text)||/拿|递|给我|挥手|跳舞|鼓掌|指一下/.test(text);
        if(!a.task)continue;
        if(kitchen?.guest===a)kitchen.endMeal();
        while(a.phone&&a.phone.mode!=='pocket'&&!signal.aborted)await pause(30);
        if(signal.aborted)return;
        if(!propRequest&&!a.canTarget()&&a.contact.relevant()&&!pair.carrying(a)){
          await speaking;
          if(a.move?.seated||a.move?.crouched)await a.move.run('stand');
          if(signal.aborted)return;
          const found=await searchForPlayer(a,a.blocked,body,signal);
          if(signal.aborted)return;
          const plan=fallbackPlan(1);
          plan.utterance.text=found?'啊，原来你在这里！':'没找到你，再叫我一声好吗？';
          await perform({a,plan},signal);
          if(!found||signal.aborted)return;
        }
      }
      // Collect answers independently. Only audible, first-hand statements travel.
      const [answers]=await Promise.all([Promise.all(listeners.map(a=>reply(a,text,views?.get(a.id),signal))),speaking]);
      if(signal.aborted)return;
      for(const a of listeners)remember(a,'玩家',input);
      let physical=false;
      for(const answer of answers){
        if(signal.aborted)break;
        if(!answer.interaction){await perform(answer,signal);continue}
        if(answer.contact&&physical)continue;
        if(answer.contact)physical=true;
        await respondWithMotion(answer,signal);
      }
    }finally{for(const a of roster){a.task=false;a.called=false}busy=false;imitating=false;line=null;}
  }
  let imitating=false;
  const available=()=>!busy&&!document.hidden&&!media.playing&&!playerGesture.playing&&
    !actors.some(a=>a.contact.phase||a.move?.phase||a.player.playing);
  function visions(window){
    if(!window&&!live())return new Map();
    const t=now(),scope=window??{epochs:new Set([liveEpoch()])};
    return new Map(actors.map(a=>[a.id,a.observer.vision({pipeline:a.pipeline,frame:a.frame,
      avatar:playerAvatar,now:t,...scope})]).filter(([,v])=>v));
  }
  async function respondWithMotion({a,plan,interaction:r,move,contact,self,job,goal,text:request,autonomous=false},signal){
    const current=()=>!signal.aborted&&actors.includes(a);
    const say=(text,onSound)=>perform({a,plan:{...plan,body:[],timeline:[],utterance:{...plan.utterance,text}}},signal,onSound);
    const outcome=await runInteraction({actor:a.id,target:me.id,signal,current,
      execution:r.execution,body:r.body,text:plan.utterance.text,source:r.source,
      valid:r.validation?.ok&&!r.failure,say,controller:{
        async execute(data,reply){
          if(goal)return useObject(a,goal,{pair,signal,log,moveFor,refresh(){sync();perceive(now())}});
          if(job){
            sync();perceive(now());
            const verified=resolveObject(a.objects,objectCommand(request));
            if(!verified||verified.item!==job.item||verified.table!==job.table){
              log(null,'视线或物品状态已改变，暂停拿放。');return false;
            }
            return (await pair.handle(a,job,signal)).ok;
          }
          if(pair.carrying(a)||pair.active)return false;
          if(move==='cook'){
            if(a.move.seated||a.move.crouched)await a.move.run('stand');
            return current()&&!a.move.seated&&!a.move.crouched&&kitchen.start(a,autonomous);
          }
          if(move){
            const result=await moveFor(a,move,request,signal);
            if(!result.ok&&current())log(null,a.name+'：'+result.message);
            return result.ok;
          }
          if(self){
            a.directorIK.prepare(request);
            a.directorIK.accept(data);
            a.directorIK.start();
            if(!a.directorIK.active)return false;
            while(current()&&a.directorIK.active)await pause(32);
            return current();
          }
          if(a.move?.seated||a.move?.crouched)await a.move.run('stand');
          if(!current())return false;
          return a.contact.execute(data,reply);
        }
      }});
    if(current())a.contact.record({acted:outcome.acted,second:outcome.second,waiting:outcome.wait});
    return outcome.acted;
  }
  async function perform({a,plan,report},signal,onSound){
    const heard=new Set();
    if(signal?.aborted)return heard;
    let started=false,until=0;
    const start=()=>{
      if(started||signal?.aborted)return;
      started=true;
      onSound?.();
      a.speaking=true;
      a.explicitMind=!!plan.utterance.mind;
      line={id:a.id,text:plan.utterance.text};
      until=now()+Math.min(4.8,1.15+line.text.length*.075);
      log(a,line.text);
      a.director.start(a.director.prepare(plan,{distance:a.entry?.distance}),'dialogue');
      perceive(now());
      for(const b of actors){
        if(b!==a&&!perceived(b,a.id)?.heard)continue;
        heard.add(b.id);
        remember(b,a.name,line.text);
        if(report&&b!==a&&!b.sees)b.notebook.hear('cup',report,a.name);
      }
    };
    try{
      a.status='准备回应';
      await media.speak(a,plan.utterance,()=>{a.status='';start();});
      while(!signal?.aborted&&(now()<until||a.player.playing))await pause(65);
      return heard;
    }finally{a.speaking=false;a.status='';line=null;}
  }
  const chat=createConversation({actors,world,pair,media,perform,log,now,pause});
  const turns=createTurns();
  let meeting=false;
  async function converse(request='talk',continuous=false,initiator=null){
    if(kitchen?.actor||busy||document.hidden||actors.length<2)return;
    sync();perceive(now());
    busy=true;meeting=true;
    turns.open();
    try{await chat(request,continuous,initiator,turns.signal);}
    finally{meeting=false;busy=false;}
  }
  function stop(){
    if(meeting||planning&&document.hidden)interrupt();
  }
  function interrupt(){
    nav?.cancel();
    kitchen?.cancel();
    if(!busy)return;
    turns.invalidate();
    media.cancel();
    roleplay.stop();
    for(const a of actors){a.contact.cancel();a.directorIK.reset();a.interrupt()}
  }
  function place(holder){
    if(live()&&holder===me.id){
      log(null,'真人跟踪期间保留手臂控制，请将杯子放在桌面。');return;
    }
    const owner=actors.find(a=>world.get('cup').holder===a.id);
    if(pair.active&&!meeting)return;
    if(pair.active)stop();
    if(!world.place('cup',holder))return;
    delete world.get('cup').gripRole;
    owner?.rig.reach.complete();
    playerGesture.release();
    if(holder===me.id)playerGesture.play('reach_out',now(),{sustain:true});
    sync();perceive(now());
  }
  async function setRoster(id){
    const next=roster.filter(a=>id==='all'||a.id===id);
    if(kitchen?.actor||!next.length||busy&&!meeting)return false;
    for(const a of next){
      if(actors.includes(a))continue;
      const spot=a.vrm.scene.position;
      if(spot.distanceTo(body.pos)<.45||next.some(b=>b!==a&&b.vrm.scene.position.distanceTo(spot)<.45)){
        log(null,a.name+'的入场位置被占用，请先移开或点「玩家归位」。');
        return false;
      }
    }
    if(meeting){
      stop();
      while(meeting)await pause(24);
      if(busy)return false;
    }
    if(actors.some(a=>!next.includes(a)&&pair.carrying(a)&&
      (world.held(a.id).id!=='cup'||world.held(a.vrm.scene.position.x<0?'left':'right')))){
      log(null,'请先放下手中的物品再离场。');return false;
    }
    for(const a of actors){
      if(next.includes(a))continue;
      if(pair.carrying(a)){
        const table=a.vrm.scene.position.x<0?'left':'right';
        place(table);
        log(null,a.name+'离场前把杯子放回了'+world.get(table).name+'。');
      }
      a.setPresent(false,a.pipeline);
      a.settleFacing=false;
      a.entry=null;
    }
    for(const a of next){
      a.mind.observation='';
      a.raisedUntil=0;
      if(actors.includes(a))continue;
      a.setPresent(true,a.pipeline);
      a.observed=null;
    }
    actors.splice(0,actors.length,...next);
    sync();perceive(now());
    log(null,'现在场上有你和'+actors.map(a=>a.name).join('、')+'。');
    return true;
  }
  function toggle(id){
    const item=world.get(id);
    if(item.type==='partition'&&!item.enabled&&[body.pos,...actors.map(a=>a.vrm.scene.position)].some(p=>
      Math.abs(p.x-item.x)<=item.size[0]/2+.255&&Math.abs(p.z-item.z)<=item.size[1]/2+.255)){
      log(null,'有人站在屏风位置上，请等位置空出来再展开。');return;
    }
    world.switchItem(id,!item.enabled);
    sync();perceive(now());
  }
  function emptyCup(){
    const cup=world.get('cup');
    if(busy||pair.active||!world.items.has(cup.holder))return;
    cup.servings=0;
    sync();perceive(now());
    log(null,'已设置空杯，调高角色的口渴值可以观察她寻找水源。');
  }
  function snapshot(){
    return {busy,lifeEnabled,planning:planning?.id,cooking:kitchen?.snapshot(),navigation:nav?.snapshot(),pair:pair.snapshot(),live:live(),mode:media.mode,voice:media.playing,social:!!meeting,models:actors.length+1,holder:world.get('cup').holder,screen:world.items.get('screen')?.enabled??false,
      light:world.get('light').enabled,actors:actors.map(a=>({
        life:{hunger:Math.round(a.life.hunger),bites:a.life.bites,thirst:Math.round(a.life.thirst),
          steps:a.life.steps,sips:a.life.sips,lipGap:a.life.lipGap,lastUse:a.life.lastUse,goal:
          kitchen?.guest===a?'正在用餐':kitchen?.autonomous&&kitchen.actor===a||planning===a?a.life.goal:
          lifeLabel(a)},
        id:a.id,name:a.name,style:a.style,pose:a.relax.pose,mealReaction:a.mealReaction,blending:a.relax.handoff.active,seat:a.seat,phone:a.phone?.mode,searching:!!a.search,contact:a.contact.phase,selfMotion:a.directorIK.active,mood:feeling(a.mind),energy:Math.round(a.mind.energy*100),
        reason:a.mind.reason,position:a.vrm.scene.position.toArray(),yaw:a.rig.stance.state.yaw,
        player:a.entry?.visibility,seen:!!a.entry?.seen,sees:a.sees,
        peers:a.frame?.entities.filter(e=>e.id!==me.id&&e.seen).map(e=>world.actors.get(e.id).name)??[],
        objects:a.objects,held:world.held(a.id)?.name,fact:a.notebook.recall('cup'),speaking:a.speaking,observed:a.observed,
        status:a.status,phase:a.move?.phase,seated:a.move?.seated,crouched:a.move?.crouched,
        owner:world.owner(a.seat)
      }))};
  }
  const point=new T.Vector3();
  function labels(draw){
    if(line?.id===me.id){
      playerAvatar.rig.getHeadWorld(point);point.y+=.29;
      draw(me.id,point.project(stage.camera),true,line);
    }
    for(const a of actors){
      a.rig.getHeadWorld(point);point.y+=.32;
      draw(a.id,point.project(stage.camera),a.speaking,line?.id===a.id?line:null);
    }
  }
  if(joint)connectPlayer({demo:false,onPending:stop,tracking:live,sample:()=>{const m=visions();return m.size?m:null;},
    ready:()=>available()&&!document.getElementById('line').value.trim()&&!document.querySelector('dialog[open]'),
    responding:()=>busy||media.playing,mode:()=>media.mode,play:receive});
  return {emptyCup,setLife,adjustNeed,adjustHunger:(id,n)=>adjustNeed(id,'hunger',n),profile:(id,style)=>setProfile(roster.find(a=>a.id===id),style),update,say,place,toggle,home,setRoster,snapshot,labels,available,converse,stop,interrupt,hasPeer:()=>actors.length>1,social:()=>!!meeting,wave(){
    if(meeting)stop();
    if(live())return log(null,'正在跟踪真人，请直接向摄像头挥手。');
    if(world.get('cup').holder===me.id)return log(null,'请先把杯子放回桌上。');
    playerGesture.play('wave',now());
  }};
}
