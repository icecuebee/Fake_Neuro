import {HANDOFF_RANGE} from './npcApproach.js';
import {createSustainedPose} from './sustainedPose.js';

const labels={hand:'伸手等待回应',give:'递杯等待对方接取',receive:'伸手等待对方递杯'};
const clamp=x=>Math.min(1,Math.max(0,x));

// 等待独立于对白回合。只持有右臂姿态，绝不提交物品归属。
export function createNpcWait({now=()=>performance.now()/1000,onEnd}={}){
  const pose=createSustainedPose();
  let serial=0,active=null,last=null,weight=0,missing=null;
  function start(kind,source,target=null,mood=null){
    if(!labels[kind])return;
    const t=now();
    const wary=['guarded','tired'].includes(mood?.state) && mood.intensity>=0.6;
    const patience=wary?7:kind==='hand'?12:18;
    active={id:++serial,kind,source,target,label:labels[kind],started:t,until:t+patience,
      limit:t+(wary?16:30),signal:'neutral',reason:'等待回应',paused:false};
    missing=null;
    pose.extend();
  }
  function end(reason,notify=true){
    if(!active)return;
    last={...active,reason,ended:now()};
    active=null;missing=null;
    if(notify)onEnd?.(last);
  }
  function respond(signal){
    if(!active)return;
    if(signal==='stop')return end('玩家拒绝或退开');
    if(signal==='neutral')return;
    const t=now();
    if(t>=active.until)return end('等待超时');
    if(signal==='pause')active.paused=true;
    if(signal==='ready')active.paused=false;
    active.signal=signal;
    active.reason=active.paused?'对方需要一点时间':'对方仍在回应';
    active.until=Math.min(active.limit,Math.max(active.until+3,t+7));
  }
  function decide(decision){
    if(!active || active.id!==decision?.id)return;
    if(decision.action==='withdraw')return end('NPC 决定收回');
    if(decision.action==='wait' && decision.source==='llm'){
      active.until=Math.min(active.limit,Math.max(active.until,now()+6));
      active.reason='NPC 决定继续等待';
    }
  }
  function inspect(view){
    if(!active)return;
    const t=now();
    if(active.target && (active.target!==view.id || view.holder!==(active.kind==='give'?'npc':'player')))
      return end('物品已变化');
    if(t>=active.until)return end('等待超时');
    if(view.distance>(active.source==='transfer'?HANDOFF_RANGE:2.2))return end('玩家已走远');
    if(view.clear)missing=null;
    else if(t-(missing??=t)>=1.1)end('持续看不见对方');
  }
  function mix(bones,dt){
    weight=clamp(weight+(active?dt/0.55:-dt/0.42));
    if(!active && !weight)pose.clear();
    return pose.mix(bones,weight*weight*(3-2*weight));
  }
  function snapshot(){
    if(!active)return null;
    const {id,label,source,kind,target,started,until,reason,signal,paused}=active;
    return {id,label,source,kind,target,reason,signal,paused,seconds:Math.floor(now()-started),
      remaining:Math.max(0,Math.ceil(until-now())),weight};
  }
  return {start,end,respond,inspect,decide,mix,snapshot,get last(){return last;},get active(){return active;}};
}
