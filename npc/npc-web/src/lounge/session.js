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
import {context,perceived,remember} from './social.js';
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
  const models=new Map(await Promise.all(people.map(async p=>[p.id,await loadVRM(p.model)])));
  const roster=people.filter(p=>p.kind==='npc').map(p=>{
    const vrm=models.get(p.id);
    scene.add(vrm.scene);
    vrm.scene.position.set(p.x,0,p.z);
    vrm.scene.updateMatrixWorld(true);
    return {...p,...createResident({id:p.id,vrm,scene,occluder,style:p.style,
      occupied:()=>busy&&!imitating||media.playing||pair.active||document.hidden,
      persona:{...persona,id:p.id,name:p.name,personality:[p.style]}}),
      lips:createLipsync({seed:7}),objects:[],speaking:false,observed:null};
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
  const home=()=>body.teleport(me.x,me.z,me.yaw);
  home();
  body.setVisible(false);
  const sync=()=>stage.sync(id=>id===me.id?playerAvatar.rig:actors.find(a=>a.id===id)?.rig);
  for(const a of actors){
    a.pipeline=a===actors[0]?motion.pipeline:createPipeline({templates:motion.observation.templates});
    if(!a.seat)continue;
    const seat=a.seat;
    const room={
      chair:nodes.get(seat),
      get seated(){return !!world.owner(seat)&&world.owner(seat)!==a.id;},
      get mode(){return this.seated?'occupied':'idle';},
      set reserved(value){if(value)world.reserve(seat,a.id);else world.release(seat,a.id);}
    };
    a.move=a.vrm.roomMotion=roomMotion(T,{
      rig:a.rig,room,body,occupied:()=>false,
      world:()=>({objects:a.objects.filter(o=>o.id===seat)}),
      blocked:(from,to)=>world.blocked(from,to,.13,seat)||
        actors.some(b=>a!==b && new T.Line3(from,to).closestPointToPoint(
          b.vrm.scene.position,true,new T.Vector3()).distanceTo(b.vrm.scene.position)<.42),
      notice:message=>{a.status=message;}
    });
  }
  const pair=createPair({actors,world,nodes,body,log});
  for(const a of actors)a.standingHeight=a.rig.getHeadWorld(new T.Vector3()).y;
  const props=[...world.items.values()].filter(o=>['chair','cup'].includes(o.type));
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
      const objects=props.filter(o=>o.enabled).map(o=>{
        const node=nodes.get(o.id);
        return o.type==='chair'?{id:o.id,type:o.type,holder:'free',occupied:!!world.owner(o.id),
          point:node.localToWorld(new T.Vector3(0,.805,.21))}:
          {id:o.id,type:o.type,holder:o.holder===a.id?'npc':o.holder===me.id?'player':'stand',point:node.position.clone()};
      });
      a.objects=readEnvironment({...self,objects,occluded:(p,q)=>occluder.query(p,q),
        palmSeen:entry?.seen&&entry.visibility==='clear'&&entry.visibleBones?.includes('rightHand'),
        locateCup:true}).objects;
      a.sees=a.objects.some(o=>o.id==='cup');
      if(a.sees){
        const holder=world.get('cup').holder;
        a.notebook.see('cup',holder===me.id?'你手里':world.actors.has(holder)?
          world.actors.get(holder).name+'手里':world.get(holder).name+'上');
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
  function update(dt){
    const t=now(),prev=body.pos.clone();
    body.update(dt,{enabled:!document.activeElement?.matches('input,select,textarea'),turnDt:dt});
    if(world.blocked(prev,body.pos)||actors.some(a=>body.pos.distanceTo(a.vrm.scene.position)<.42))
      body.teleport(prev.x,prev.z);
    pair.tick(dt);
    stage.showHands(pair.active||actors.some(a=>Math.abs(a.vrm.scene.position.x)<.65));
    for(const a of actors){
      if(!busy)recover(a.mind,dt);
      if(!pair.active)a.move?.update(dt);
      const drift=a.idle.update(dt),play=a.player.sample(dt);
      if(a.speaking&&a.explicitMind&&!a.mind.boundary&&a.rig.motor.mood?.state)
        a.mind.state=a.rig.motor.mood.state;
      const other=meeting&&actors.find(b=>b!==a);
      const peer=other&&perceived(a,other.id);
      const target=peer&&(peer.seen||peer.heard)?other.rig.getHeadWorld(new T.Vector3()):
        a.entry?.seen||a.entry?.heard?playerAvatar.rig.getHeadWorld(new T.Vector3()):null;
      a.rig.apply({dt,gestureBones:play.gestureBones,idleBones:drift.bones,restHands:drift.restHands,
        expressions:play.expressions,blink:drift.blink,mouth:a.lips.active?a.lips.sample():play.mouth,gaze:play.gaze,
        gazeTarget:target,headWant:target&&!a.move?.phase?a.attention.update(peer?.seen||peer?.heard?peer:a.entry,dt):0,saccade:drift.saccade,camera:stage.camera});
    }
    const action=samplePlayer(t,dt);
    sync();
    if(t-lastSense<.075)return;
    lastSense=t;
    perceive(t);
    for(const a of actors){
      const note=reactToPlayer(a,{now:t,action,body,playerAvatar,
        occupied:busy&&!imitating||!!a.move?.phase||pair.carrying(a),onWave:stop});
      if(note)log(a,note);
    }
  }
  async function reply(a,text,view,signal){
    const plan=fallbackPlan(1);
    const kind=a.move?.intent(text);
    let report;
    if(/^(先|请)?(停下|停|别动|别靠近|别碰我|安静|休息一下)[！!。]*$/.test(text)){
      react(a.mind,'stop');plan.utterance.text='好，我先停下来。';
    }else if(/^(继续|继续聊|可以继续了|放松点)[！!。]*$/.test(text)){
      react(a.mind,'invite');plan.utterance.text='好，我们继续吧。';
    }else if(kind&&pair.carrying(a)){
      plan.utterance.text='手里有杯子，先放回桌上再动吧。';
    }else if(kind){
      const result=await a.move.run(kind);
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
    }else if(media.mode==='mock'&&/^(你好|嗨|打个招呼|大家好)[！!。？?]*$/.test(text)){
      plan.utterance.text=a.greeting;
      plan.timeline=[{ch:'head',sem:'nod',amp:'small',t0:0,dur:.63}];
    }else{
      a.status='正在思考';
      try{
        const result=await media.think(a,text,{signal,isCurrent:()=>!signal.aborted,sceneContext:context(a),gesture:view?.gesture,
          visibleExpression:view?.face,stream:false,requestBudgetMs:18000});
        return {a,plan:result.plan};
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
          if(!view||signal.aborted)continue;
          const plan=fallbackPlan(1);
          plan.utterance.text=view.face?'我看见你'+view.face+'了。':'我看到你的动作了。';
          const response=media.mode==='llm'?await reply(a,'',view,signal):{a,plan};
          await perform(response,signal);
        }
        return;
      }
      const named=roster.find(a=>input.startsWith(a.name));
      if(named&&!actors.includes(named)){log(null,named.name+'当前不在场。');return;}
      const text=named?input.slice(named.name.length).replace(/^[，,、\s]+/,'')||'你好':input;
      const to=named?.id??target;
      log(me,input,to);
      const ms=Math.min(4800,1150+input.length*75);
      line={id:me.id,text:input};
      body.markSpeaking(ms/1000);
      sync();perceive(now());
      const listeners=actors.filter(a=>a.entry?.heard&&(to==='all'||to===a.id));
      const current=line;
      const speaking=(async()=>{
        const end=now()+ms/1000;
        while(!signal.aborted&&now()<end)await pause(40);
        if(line===current)line=null;
      })();
      if(!listeners.length){await speaking;if(!signal.aborted)log(null,'对方没有听到，试着走近一点。');return;}
      const suggestion=/^(?:你们|请你们|两位|请)?(靠近一点|走近一点|握个?手|击个?掌|递杯子?|递个杯子|把杯子递给对方)[吧呀！!。？?]*$/.exec(text)?.[1];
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
      // Collect answers independently. Only audible, first-hand statements travel.
      const [answers]=await Promise.all([Promise.all(listeners.map(a=>reply(a,text,views?.get(a.id),signal))),speaking]);
      if(signal.aborted)return;
      for(const a of listeners)remember(a,'玩家',input);
      for(const answer of answers)await perform(answer,signal);
    }finally{busy=false;imitating=false;line=null;}
  }
  let imitating=false;
  const available=()=>!busy&&!document.hidden&&!media.playing&&!playerGesture.playing&&
    !actors.some(a=>a.move?.phase||a.player.playing);
  function visions(window){
    if(!window&&!live())return new Map();
    const t=now(),scope=window??{epochs:new Set([liveEpoch()])};
    return new Map(actors.map(a=>[a.id,a.observer.vision({pipeline:a.pipeline,frame:a.frame,
      avatar:playerAvatar,now:t,...scope})]).filter(([,v])=>v));
  }
  async function perform({a,plan,report},signal){
    const heard=new Set();
    if(signal?.aborted)return heard;
    let started=false,until=0;
    const start=()=>{
      if(started||signal?.aborted)return;
      started=true;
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
    if(busy||document.hidden||actors.length<2)return;
    sync();perceive(now());
    busy=true;meeting=true;
    turns.open();
    try{await chat(request,continuous,initiator,turns.signal);}
    finally{meeting=false;busy=false;}
  }
  function stop(){
    if(meeting)interrupt();
  }
  function interrupt(){
    if(!busy)return;
    turns.invalidate();
    media.cancel();
    roleplay.stop();
    for(const a of actors)a.interrupt();
  }
  function place(holder){
    if(live()&&holder===me.id){
      log(null,'真人跟踪期间保留手臂控制，请将杯子放在桌面。');return;
    }
    const owner=actors.find(pair.carrying);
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
    if(!next.length||busy&&!meeting)return false;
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
    if(item.type!=='lamp'&&!item.enabled&&item.size&&Math.abs(body.pos.x-item.x)<item.size[0]/2+.18&&
       Math.abs(body.pos.z-item.z)<item.size[1]/2+.18){
      log(null,'你站在物件位置上，请先退开。');return;
    }
    world.switchItem(id,!item.enabled);
    sync();perceive(now());
  }
  function snapshot(){
    return {busy,pair:pair.snapshot(),live:live(),mode:media.mode,voice:media.playing,social:!!meeting,models:actors.length+1,holder:world.get('cup').holder,screen:world.get('screen').enabled,
      light:world.get('light').enabled,actors:actors.map(a=>({
        id:a.id,name:a.name,mood:feeling(a.mind),energy:Math.round(a.mind.energy*100),
        reason:a.mind.reason,position:a.vrm.scene.position.toArray(),yaw:a.rig.stance.state.yaw,
        player:a.entry?.visibility,seen:!!a.entry?.seen,sees:a.sees,
        peers:a.frame?.entities.filter(e=>e.id!==me.id&&e.seen).map(e=>world.actors.get(e.id).name)??[],
        fact:a.notebook.recall('cup'),speaking:a.speaking,observed:a.observed,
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
  return {update,say,place,toggle,home,setRoster,snapshot,labels,available,converse,stop,interrupt,hasPeer:()=>actors.length>1,social:()=>!!meeting,wave(){
    if(meeting)stop();
    if(live())return log(null,'正在跟踪真人，请直接向摄像头挥手。');
    if(world.get('cup').holder===me.id)return log(null,'请先把杯子放回桌上。');
    playerGesture.play('wave',now());
  }};
}
