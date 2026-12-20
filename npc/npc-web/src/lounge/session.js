import * as T from 'three';
import {createPair} from './pair.js';
import {disposition,feeling,recover,react,decide,proposals,consent} from './disposition.js';
import {createLipsync} from '../play/lipsync.js';
import {connectPose,live,liveEpoch} from '../link/live.js';
import {sampleVision} from '../link/vision.js';
import {connectPlayer} from '../link/panel.js';
import {mediaControls} from './media.js';
import {context,perceived,remember,topic,respond} from './social.js';
import persona from '../../prompts/persona.json';
import {loadVRM} from '../avatar/load.js';
import {createResident} from '../interaction/resident.js';
import {createPlayerMotion} from '../play/playerMotion.js';
import {createPipeline} from '../perceive/pipeline.js';
import {readEnvironment} from '../perceive/environment.js';
import {OBSERVED_GESTURES,compilePlayerGesture} from '../compile/playerGesture.js';
import {compilePlan} from '../compile/compile.js';
import {fallbackPlan} from '../brain/index.js';
import {roomMotion} from '../motion/room-motion.mjs';
import {createNotebook} from './world.js';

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
    return {...p,...createResident({id:p.id,vrm,scene,occluder,
      persona:{...persona,id:p.id,name:p.name,personality:[p.style]}}),
      mind:disposition(p.style),lips:createLipsync({seed:7}),history:[],notebook:createNotebook(),objects:[],speaking:false,observed:null};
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
      const other=meeting&&actors.find(b=>b!==a);
      const peer=other&&perceived(a,other.id);
      const target=peer&&(peer.seen||peer.heard)?other.rig.getHeadWorld(new T.Vector3()):
        a.entry?.seen||a.entry?.heard?playerAvatar.rig.getHeadWorld(new T.Vector3()):null;
      a.rig.apply({dt,gestureBones:play.gestureBones,idleBones:drift.bones,restHands:drift.restHands,
        expressions:play.expressions,blink:drift.blink,mouth:a.lips.active?a.lips.sample():play.mouth,gaze:play.gaze,
        gazeTarget:target,headWant:target&&!a.move?.phase?1:0,saccade:drift.saccade,camera:stage.camera});
    }
    // The shared player sampler always owns the original first pipeline.
    const primary=actors.includes(roster[0])?roster[0].entry:hidden;
    const action=motion.advance(t,primary??hidden,dt,(_,epoch,time,measured)=>{
      for(const b of actors)if(b.pipeline!==motion.pipeline)b.pipeline.push(measured,time,epoch,b.entry??hidden);
    });
    sync();
    if(t-lastSense<.075)return;
    lastSense=t;
    perceive(t);
    for(const a of actors){
      const r=a.pipeline.observe({candidates:OBSERVED_GESTURES,gateFrame:a.frame,entityId:me.id,now:t});
      const e=a.entry;
      a.memory.observe({now:t,seen:!!e?.seen,visibility:e?.visibility??null,heard:!!e?.heard,
        distance:e?.distance??null,recognition:r});
      if(!action||document.hidden)continue;
      const tracking=live();
      if(!tracking&&(action.active||action.epoch<0||a.epoch===action.epoch))continue;
      if(!tracking)a.epoch=action.epoch;
      if(tracking&&t<(a.nextSample??0))continue;
      a.nextSample=t+.22;
      const clip=a.pipeline.observeWindow({since:t-(tracking?1.5:3),until:t,now:t,gateFrame:a.frame,
        entityId:me.id,candidates:OBSERVED_GESTURES,epochs:new Set([action.epoch])});
      if(clip.certainty==='observed'&&e?.seen&&e.visibility==='clear'&&clip.sequence.includes('wave')){
        a.observed='wave';
        if(meeting)stop();
        if((!busy||imitating)&&!a.move?.phase&&(!tracking||t>(a.waveAfter??0))){
          a.waveAfter=t+4;
          a.player.play(compilePlayerGesture('wave',17));
          log(a,'看见你挥手，也向你挥了挥手。');
        }
      }
    }
  }
  async function reply(a,text,view){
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
        const result=await media.think(a,text,{sceneContext:context(a),gesture:view?.gesture,
          visibleExpression:view?.face,stream:false,requestBudgetMs:18000});
        return {a,plan:result.plan};
      }finally{a.status='';}
    }
    return {a,plan,report};
  }
  async function say(input,target,views=visions()){
    if(!input.trim())return;
    if(meeting){
      stop();
      while(meeting)await pause(24);
    }
    if(busy)return;
    busy=true;
    try{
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
      const speaking=pause(ms).then(()=>{if(line===current)line=null;});
      if(!listeners.length){await speaking;log(null,'对方没有听到，试着走近一点。');return;}
      const suggestion=/^(?:你们|请你们|两位|请)?(靠近一点|走近一点|握个?手|击个?掌|递杯子?|递个杯子|把杯子递给对方)[吧呀！!。？?]*$/.exec(text)?.[1];
      if(suggestion){
        if(actors.length<2){log(null,'需要两位 NPC 才能一起互动。');await speaking;return;}
        for(const a of listeners)remember(a,'玩家',input);
        await speaking;
        busy=false;
        const kind=suggestion.includes('杯')?'give':suggestion.includes('握')?'shake':
          suggestion.includes('击')?'five':'near';
        return await converse(kind,false,listeners.length===1?listeners[0]:null);
      }
      // Collect answers independently. Only audible, first-hand statements travel.
      const [answers]=await Promise.all([Promise.all(listeners.map(a=>reply(a,text,views?.get(a.id)))),speaking]);
      for(const a of listeners)remember(a,'玩家',input);
      for(const answer of answers)await perform(answer);
    }finally{busy=false;line=null;}
  }
  let imitating=false;
  const available=()=>!busy&&!document.hidden&&!media.playing&&!playerGesture.playing&&
    !actors.some(a=>a.move?.phase||a.player.playing);
  function vision(a){
    const t=now();
    if(!live())return null;
    return sampleVision({entry:a.entry,rendered:playerAvatar.visible&&!document.hidden,
      recognize:()=>a.pipeline.observeWindow({since:t-1.5,until:t,now:t,gateFrame:a.frame,
        entityId:me.id,candidates:OBSERVED_GESTURES,epochs:new Set([liveEpoch()])}),
      expression:k=>playerAvatar.vrm.expressionManager?.getValue(k)});
  }
  const visions=()=>new Map(actors.map(a=>[a.id,vision(a)]).filter(([,v])=>v));
  async function perform({a,plan,report},signal){
    const heard=new Set();
    let started=false,until=0;
    const start=()=>{
      if(started||signal?.aborted)return;
      started=true;
      a.speaking=true;
      const mood=plan.utterance.mind;
      if(mood&&!a.mind.boundary)a.mind.state=mood.to||mood.state;
      line={id:a.id,text:plan.utterance.text};
      until=now()+Math.min(4.8,1.15+line.text.length*.075);
      log(a,line.text);
      a.player.play(compilePlan(plan,{availableExpressions:a.rig.availableExpressions}));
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
  let meeting=null,round=0;
  function outlook(a,b){
    const entry=perceived(a,b.id);
    const seen=!!entry?.seen;
    const head=seen?b.rig.getHeadWorld(new T.Vector3()):null;
    const low=head&&head.y<b.standingHeight*.82;
    const raised=seen&&now()<(a.raisedUntil??0);
    const holder=a.sees?world.get('cup').holder:null;
    const view={seen,distance:entry?.distance,raised,low,sitting:a.move?.seated||a.move?.crouched,
      occupied:pair.carrying(a),peerHolding:holder===b.id,
      cup:pair.carrying(a)||world.items.has(holder)};
    a.mind.observation=!seen?'看不见对方':low?'对方坐着或蹲着':raised?'对方抬起了右手':
      view.peerHolding?'对方手里拿着杯子':view.distance<1.3?'对方就在身边':'对方在远处';
    return view;
  }
  async function converse(request='talk',continuous=false,initiator=null){
    if(busy||document.hidden||actors.length<2)return;
    sync();perceive(now());
    const [left,right]=actors;
    let first=round%2?right:left;
    if(initiator)first=initiator;
    if(!initiator&&(request==='give'||continuous)){
      const giver=actors.find(a=>outlook(a,a===left?right:left).cup&&
        (!continuous||!pair.carrying(a))&&!a.mind.rest&&!a.mind.boundary);
      if(giver)first=giver;
    }
    const second=first===left?right:left;
    const choice=topic(first,second,round++);
    busy=true;
    meeting=new AbortController();
    const signal=meeting.signal;
    const pauseTurn=async ms=>{
      const end=now()+ms/1000;
      while(!signal.aborted&&now()<end)await pause(60);
    };
    const speak=async(a,plan,report)=>{
      const heard=await perform({a,plan,report},signal);
      if(!signal.aborted)react(a.mind,'speak');
      return heard;
    };
    try{
      let previous='',heard=false,lastAction='',turn=0;
      while(!signal.aborted&&turn<(continuous?6:2)){
        const a=turn%2?second:first,b=a===first?second:first;
        const v={...outlook(a,b),heard,question:/[?？吗呢]/.test(previous),request:/喝水|口渴|递给我/.test(previous)};
        const decision=decide(a.mind,v,turn);
        if(decision.kind==='quiet'){
          a.mind.reason=decision.why;
          if(!continuous)log(null,a.name+'暂不发言，'+decision.why+'。');
          break;
        }
        const kind=!continuous?request:(lastAction||turn===5)?'talk':decision.kind;
        a.mind.reason=kind==='talk'?'想接着聊':continuous?decision.why:'收到互动邀请';
        if(proposals[kind]){
          const refusal=consent(a.mind,{...v,occupied:kind==='give'?false:v.occupied},kind);
          if(refusal||(kind==='give'&&!v.cup)){
            log(a,refusal||'我还没有看到可以拿的杯子。');break;
          }
          const ask=fallbackPlan(1);
          ask.utterance.text=b.name+'，'+proposals[kind][0];
          if(!(await speak(a,ask)).has(b.id)||signal.aborted)break;
          const answer=fallbackPlan(2);
          const declined=consent(b.mind,outlook(b,a),kind);
          answer.utterance.text=declined||proposals[kind][1];
          answer.timeline=[{ch:'head',sem:declined?'shake':'nod',amp:'small',t0:0,dur:.65}];
          const audible=await speak(b,answer);
          if(signal.aborted||declined||!audible.has(a.id))break;
          if(a.mind.energy<.18||b.mind.energy<.18){log(null,'有人累了，这次先休息。');break;}
          if(!outlook(a,b).seen||!outlook(b,a).seen){log(null,'两人失去了视线，暂缓互动。');break;}
          const result=await pair.run(kind,a,b,signal);
          if(signal.aborted)break;
          for(const person of actors){
            react(person.mind,result.ok?'success':'blocked');
            person.mind.last=kind;
            if(result.ok)remember(person,'共同经历',result.reason);
          }
          if(!result.ok||!continuous)break;
          previous=answer.utterance.text;lastAction=result.reason;heard=true;
          turn+=2;
          await pauseTurn(520);
          continue;
        }
        const opening=!turn;
        const peerTurn=opening?'你主动向'+b.name+'开启一轮简短聊天。可以参考这个话题：'+choice.ask:
          '你刚听到'+b.name+'对你说：'+JSON.stringify(previous)+'。请结合刚才的情况回应，不要重复之前的台词。';
        a.status='在想怎么说';
        const result=media.mode==='llm'?await media.think(a,'',{
          sceneContext:context(a)+'\n现在和另一位 NPC '+b.name+'对话，玩家没有发言。只说自己的一个短句和相应动作。'+lastAction,
          peerTurn,stream:false,requestBudgetMs:15000,signal
        }):null;
        if(signal.aborted)break;
        const plan=result?.source==='llm'?result.plan:fallbackPlan(1);
        let report;
        if(result?.source!=='llm'){
          if(lastAction)plan.utterance.text=lastAction.includes('杯')?'接稳了就好。你想先坐一会儿吗？':
            lastAction.includes('走近')?'这样听得更清楚了。你呢？':'刚才配合得真好！你也觉得吗？';
          else if(turn>=2)plan.utterance.text=respond(a,b,choice.kind,previous,turn);
          else plan.utterance.text=opening?choice.ask:respond(a,b,choice.kind);
          plan.timeline=[{ch:'head',sem:'nod',amp:opening?'small':'medium',t0:.1,dur:.72}];
          if(opening)report=choice.report;
        }
        if(opening&&choice.kind==='chat'&&result?.source!=='llm'&&v.seen&&!v.occupied){
          a.player.play(compilePlayerGesture('wave',31));
          while(!signal.aborted&&a.player.playing)await pause(65);
        }
        if(signal.aborted)break;
        previous=plan.utterance.text;lastAction='';
        heard=(await speak(a,plan,report)).has(b.id);
        if(!heard||signal.aborted)break;
        if(continuous&&/^(?:我想|我需要|请|先)?(?:停下|歇一会|休息一下|安静一会|别靠近|不想聊)/.test(previous)){
          a.mind.rest=20;a.mind.state='hesitant';break;
        }
        turn++;
        if(continuous)await pauseTurn(680);
      }
    }finally{
      first.status=second.status='';
      meeting=null;busy=false;
    }
  }
  function stop(){
    if(!meeting)return;
    meeting.abort();media.cancel();
    for(const a of actors)a.player.stop();
  }
  async function receive(input){
    const {text,actions,vision:views}=input;
    if(busy)return;
    if(!live()&&actions?.length){
      busy=true;imitating=true;
      try{
        for(const act of actions){
          if(live()||document.hidden)break;
          const playing=playerGesture.play(act.token,now());
          if(playing)await pause(playing.dur*1000+120);
        }
      }finally{busy=false;imitating=false;}
    }
    if(text?.trim())return say(text.trim(),document.getElementById('to').value,views);
    if(!views?.size)return;
    busy=true;
    try{
      for(const a of actors){
        const view=views.get(a.id);
        if(!view)continue;
        const plan=fallbackPlan(1);
        plan.utterance.text=view.face?'我看见你'+view.face+'了。':'我看到你的动作了。';
        const response=media.mode==='llm'?await reply(a,'',view):{a,plan};
        await perform(response);
      }
    }finally{busy=false;}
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
      a.player.stop();
      a.move?.reset();
      a.rig.reset();
      a.settleFacing=false;
      a.vrm.scene.visible=false;
      a.entry=null;
    }
    for(const a of next){
      a.mind.observation='';
      a.raisedUntil=0;
      if(actors.includes(a))continue;
      a.gate.reset();
      a.pipeline.reset();
      a.observed=null;
      a.vrm.scene.visible=true;
      a.vrm.scene.updateMatrixWorld(true);
      a.vrm.springBoneManager?.reset();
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
  return {update,say,place,toggle,home,setRoster,snapshot,labels,available,converse,stop,hasPeer:()=>actors.length>1,social:()=>!!meeting,wave(){
    if(meeting)stop();
    if(live())return log(null,'正在跟踪真人，请直接向摄像头挥手。');
    if(world.get('cup').holder===me.id)return log(null,'请先把杯子放回桌上。');
    playerGesture.play('wave',now());
  }};
}
