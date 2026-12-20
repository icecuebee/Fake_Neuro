import * as T from 'three';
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
      notebook:createNotebook(),objects:[],speaking:false,observed:null};
  });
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
      const target=a.entry?.seen||a.entry?.heard?playerAvatar.rig.getHeadWorld(new T.Vector3()):null;
      a.rig.apply({dt,gestureBones:play.gestureBones,idleBones:drift.bones,restHands:drift.restHands,
        expressions:play.expressions,blink:drift.blink,mouth:play.mouth,gaze:play.gaze,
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
      if(!action || action.active || a.epoch===action.epoch)continue;
      a.epoch=action.epoch;
      const clip=a.pipeline.observeWindow({since:t-3,until:t,now:t,gateFrame:a.frame,
        entityId:me.id,candidates:OBSERVED_GESTURES,epochs:new Set([action.epoch])});
      if(clip.certainty==='observed'&&e?.seen&&e.visibility==='clear'&&clip.sequence.includes('wave')){
        a.observed='wave';
        if(!busy&&!a.move?.phase){
          a.player.play(compilePlayerGesture('wave',17));
          log(a,'看见你挥手，也向你挥了挥手。');
        }
      }
    }
  }
  async function reply(a,text){
    const plan=fallbackPlan(1);
    const kind=a.move?.intent(text);
    let report;
    if(kind){
      const result=await a.move.run(kind);
      a.status='';
      plan.utterance.text=result.message;
    }else if(/杯/.test(text)){
      const f=a.notebook.recall('cup');
      if(a.sees&&f){
        report=f.where;
        plan.utterance.text='我看见杯子在'+report+'。';
      }else if(f?.source==='self')plan.utterance.text='上次看到是在'+f.where+'，现在看不见了。';
      else if(f)plan.utterance.text='听'+f.source+'说在'+f.where+'，我还没亲眼看见。';
      else plan.utterance.text='我这边没看到杯子，还不知道在哪儿。';
    }else if(/^(你好|嗨|打个招呼|大家好)[！!。？?]*$/.test(text)){
      plan.utterance.text=a.greeting;
      plan.timeline=[{ch:'head',sem:'nod',amp:'small',t0:0,dur:.63}];
    }else return {a,plan:(await a.brain.think(text)).plan};
    return {a,plan,report};
  }
  async function say(input,target){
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
      const [answers]=await Promise.all([Promise.all(listeners.map(a=>reply(a,text))),speaking]);
      for(const {a,plan,report} of answers){
        a.speaking=true;
        try{
          line={id:a.id,text:plan.utterance.text};
          log(a,line.text);
          a.player.play(compilePlan(plan,{availableExpressions:a.rig.availableExpressions}));
          perceive(now());
          if(report)for(const b of actors){
            if(b!==a&&!b.sees&&b.frame.entities.some(e=>e.id===a.id&&e.heard))
              b.notebook.hear('cup',report,a.name);
          }
          await pause(Math.min(4800,1150+line.text.length*75));
          while(a.player.playing)await pause(80);
        }finally{a.speaking=false;line=null;}
      }
    }finally{busy=false;line=null;}
  }
  function place(holder){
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
    return {busy,models:models.size,holder:world.get('cup').holder,screen:world.get('screen').enabled,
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
  return {update,say,place,toggle,home,snapshot,labels,wave(){
    if(world.get('cup').holder===me.id)return log(null,'请先把杯子放回桌上。');
    playerGesture.play('wave',now());
  }};
}
