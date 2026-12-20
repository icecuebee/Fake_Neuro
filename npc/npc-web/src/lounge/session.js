import * as T from 'three';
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
  const actors=people.filter(p=>p.kind==='npc').map(p=>{
    const vrm=models.get(p.id);
    scene.add(vrm.scene);
    vrm.scene.position.set(p.x,0,p.z);
    vrm.scene.updateMatrixWorld(true);
    return {...p,...createResident({id:p.id,vrm,scene,occluder,
      persona:{...persona,id:p.id,name:p.name,personality:[p.style]}}),
      lips:createLipsync({seed:7}),history:[],notebook:createNotebook(),objects:[],speaking:false,observed:null};
  });
  const joint=import.meta.env.MODE==='npc-joint'&&parent!==window;
  const media=mediaControls(joint,actors,log);
  if(joint)connectPose();
  const me=world.actors.get('player_1');
  const motion=createPlayerMotion({vrm:models.get(me.id),scene,npc:actors[0].rig,tintAmount:0});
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
  const props=[...world.items.values()].filter(o=>['chair','cup'].includes(o.type));
  function perceive(time){
    const entities=[body.entity(),...actors.map(b=>({id:b.id,kind:'npc',pos:b.vrm.scene.position,
      height:b.rig.getHeadWorld(new T.Vector3()).y/.85,speaking:b.speaking}))];
    for(const a of actors){
      const self=a.rig.getHeadGaze();
      a.frame=a.gate.update(self,entities.filter(e=>e.id!==a.id),time);
      const entry=a.entry=a.frame.entities.find(e=>e.id===me.id);
      const objects=props.filter(o=>o.enabled).map(o=>{
        const node=nodes.get(o.id);
        return o.type==='chair'?{id:o.id,type:o.type,holder:'free',occupied:!!world.owner(o.id),
          point:node.localToWorld(new T.Vector3(0,.805,.21))}:
          {id:o.id,type:o.type,holder:o.holder===me.id?'player':'stand',point:node.position.clone()};
      });
      a.objects=readEnvironment({...self,objects,occluded:(p,q)=>occluder.query(p,q),
        palmSeen:entry?.seen&&entry.visibility==='clear'&&entry.visibleBones?.includes('rightHand'),
        locateCup:true}).objects;
      a.sees=a.objects.some(o=>o.id==='cup');
      if(a.sees){
        const holder=world.get('cup').holder;
        a.notebook.see('cup',holder===me.id?'你手里':world.get(holder).name+'上');
      }
    }
  }
  let busy=false,lastSense=-1,line=null;
  function update(dt){
    const t=now(),prev=body.pos.clone();
    body.update(dt,{enabled:!document.activeElement?.matches('input,select,textarea'),turnDt:dt});
    if(world.blocked(prev,body.pos)||actors.some(a=>body.pos.distanceTo(a.vrm.scene.position)<.42))
      body.teleport(prev.x,prev.z);
    for(const a of actors){
      a.move?.update(dt);
      const drift=a.idle.update(dt),play=a.player.sample(dt);
      const other=meeting&&actors.find(b=>b!==a);
      const peer=other&&perceived(a,other.id);
      const target=peer&&(peer.seen||peer.heard)?other.rig.getHeadWorld(new T.Vector3()):
        a.entry?.seen||a.entry?.heard?playerAvatar.rig.getHeadWorld(new T.Vector3()):null;
      a.rig.apply({dt,gestureBones:play.gestureBones,idleBones:drift.bones,restHands:drift.restHands,
        expressions:play.expressions,blink:drift.blink,mouth:a.lips.active?a.lips.sample():play.mouth,gaze:play.gaze,
        gazeTarget:target,headWant:target&&!a.move?.phase?1:0,saccade:drift.saccade,camera:stage.camera});
    }
    const action=motion.advance(t,actors[0].entry??hidden,dt,(_,epoch,time,measured)=>{
      for(const b of actors.slice(1))b.pipeline.push(measured,time,epoch,b.entry??hidden);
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
    if(kind){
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
    if(busy||!input.trim())return;
    busy=true;
    try{
      const named=actors.find(a=>input.startsWith(a.name));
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
  async function converse(){
    if(busy||document.hidden)return;
    sync();perceive(now());
    const [left,right]=actors;
    const [first,second]=round%2?[right,left]:[left,right];
    if(!perceived(first,second.id)?.seen){
      log(null,first.name+'暂时看不见'+second.name+'，稍后再聊。');return;
    }
    const choice=topic(first,second,round++);
    busy=true;
    meeting=new AbortController();
    const signal=meeting.signal;
    try{
      let previous='';
      for(const a of [first,second]){
        const opening=a===first,peer=opening?second:first;
        if(signal.aborted)break;
        const peerTurn=opening?'你主动向'+peer.name+'开启一轮简短聊天。可参考这个话题：'+choice.ask:
          '你刚听到'+peer.name+'对你说：'+JSON.stringify(previous)+'。请直接回应对方。';
        a.status='在想怎么说';
        const result=media.mode==='llm'?await media.think(a,'',{
          sceneContext:context(a)+'\n现在和另一位 NPC '+peer.name+'对话。没有玩家发言。仅输出你自己的一个短句和相应动作。',
          peerTurn,stream:false,requestBudgetMs:15000,signal
        }):null;
        if(signal.aborted)break;
        const plan=result?.source==='llm'?result.plan:fallbackPlan(1);
        let report;
        if(result?.source!=='llm'){
          plan.utterance.text=opening?choice.ask:respond(a,peer,choice.kind);
          plan.timeline=[{ch:'head',sem:'nod',amp:opening?'small':'medium',t0:.1,dur:.72}];
          if(opening)report=choice.report;
        }
        // A visual greeting needs a visible partner.
        if(opening&&choice.kind==='chat'&&result?.source!=='llm'&&perceived(a,peer.id)?.seen){
          a.player.play(compilePlayerGesture('wave',31));
          while(!signal.aborted&&a.player.playing)await pause(65);
        }
        if(signal.aborted)break;
        previous=plan.utterance.text;
        const heard=await perform({a,plan,report},signal);
        if(!heard.has(peer.id))break;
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
    if(!world.place('cup',holder))return;
    playerGesture.release();
    if(holder===me.id)playerGesture.play('reach_out',now(),{sustain:true});
    sync();perceive(now());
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
    return {busy,live:live(),mode:media.mode,voice:media.playing,social:!!meeting,models:models.size,holder:world.get('cup').holder,screen:world.get('screen').enabled,
      light:world.get('light').enabled,actors:actors.map(a=>({
        id:a.id,name:a.name,player:a.entry?.visibility,seen:!!a.entry?.seen,sees:a.sees,
        peers:a.frame?.entities.filter(e=>e.id!==me.id&&e.seen).map(e=>world.actors.get(e.id).name),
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
  return {update,say,place,toggle,home,snapshot,labels,available,converse,stop,social:()=>!!meeting,wave(){
    if(live())return log(null,'正在跟踪真人，请直接向摄像头挥手。');
    if(world.get('cup').holder===me.id)return log(null,'请先把杯子放回桌上。');
    playerGesture.play('wave',now());
  }};
}
