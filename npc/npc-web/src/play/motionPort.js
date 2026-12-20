import { MIND_NAMES } from '../plan/mind.js';
import { motorProfile } from './motor.js';

// 始终以 NPC 为主语。旧试演的 give / take 以玩家为主语，仅在这里翻译。
const modes=Object.freeze({move:'move',give:'take',receive:'give',highFive:'five',shake:'shake'});
const trackingModes=Object.freeze({followHand:'player',followBall:'auto',transferBall:'transfer'});
const fields={
  reach:['forwardCm','outCm','heightCm','style'],
  move:['prop','scale','height'],
  give:['prop','scale'],receive:['prop','scale'],highFive:[],shake:[],
  followHand:['seconds'],followBall:['seconds'],transferBall:[],
};
const choices={
  side:['left','right'],mind:Object.keys(MIND_NAMES),style:['natural','up','down'],
  prop:['cup','ball','box'],height:['standard','chest','waist','thigh','knee','floor'],
};
const bounds={forwardCm:[1,200],outCm:[-100,100],heightCm:[-150,150],intensity:[0,1],scale:[0.8,1.2],seconds:[0.5,20]};
const defaults={side:'right',style:'natural',outCm:0,heightCm:0,prop:'cup',scale:1,height:'standard',seconds:3,intensity:1};
const shared=['action','side','mind','intensity'];
const descriptor=JSON.stringify({fields,shared,choices,bounds,defaults,required:{reach:['forwardCm'],intensity:['mind']}});

function validate(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.getPrototypeOf(raw)!==Object.prototype||!Object.hasOwn(raw,'action')||typeof raw.action!=='string'||!Object.hasOwn(fields,raw.action))return 'action';
  const valid=fields[raw.action];
  for(const [key,value] of Object.entries(raw)){
    if(!shared.includes(key)&&!valid.includes(key))return key||'field';
    if(choices[key]&&!choices[key].includes(value))return key;
    const range=bounds[key];
    if(range&&(!Number.isFinite(value)||value<range[0]||value>range[1]))return key;
  }
  if(raw.action==='reach'&&!Object.hasOwn(raw,'forwardCm'))return 'forwardCm';
  if('intensity' in raw && !Object.hasOwn(raw,'mind'))return 'mind';
  return null;
}

// 单任务入口，只有 interactionLab 负责逐帧推进和骨骼回写。
// 反馈只包含数值和标识，不能从外部改动内部骨骼、抓点或历史。
export function createMotionPort({rig,exchange,tracking,occupied}){
  const arm=rig.reach;
  let serial=0,job=null,last=null;
  const events=[];
  const reject=(reason,field)=>({ok:false,reason,field});
  function emit(status,phase,reason=null,detail=null){
    const data={id:job.id,action:job.action,status,phase,reason,detail,holder:job.holder,
      gapMm:job.gapMm,elapsedMs:Math.round(1000*job.time)};
    last=Object.freeze(data);
    events.push(last);
    if(events.length>64)events.shift();
    return last;
  }
  function finish(status,reason=null,detail=null){
    const result=emit(status,job.phase,reason,detail);
    const target=job.target;
    job=null;
    if(target===arm){if(arm.active)arm.cancel(true);}
    else target.stop(true);
    return result;
  }
  function submit(raw){
    const field=validate(raw);
    if(field)return reject('invalid',field);
    if(job||arm.active||exchange.active||tracking.active||occupied())return reject('busy');
    const c={...defaults,...raw};
    const drive=c.mind?motorProfile({state:c.mind,intensity:c.intensity}):rig.motor.snapshot();
    let target;
    if(c.action==='reach'){
      target=arm;
      const point=arm.preset(c.side,c.forwardCm,c.outCm,c.heightCm);
      if(!point||!arm.start(c.side,point,c.style,drive))return reject('unavailable');
    }else if(Object.hasOwn(modes,c.action)){
      target=exchange;
      if(!exchange.start(modes[c.action],{...c,drive,manual:c.action!=='move'}))return reject('unavailable');
    }else{
      target=tracking;
      if(!tracking.start(trackingModes[c.action],{side:c.side,drive}))return reject('unavailable');
    }
    job={id:++serial,action:c.action,target,time:0,phase:'start',holder:null,gapMm:null,wait:0,seen:0,
      follow:c.action==='followHand'||c.action==='followBall',seconds:c.seconds};
    return {ok:true,...emit('running','start')};
  }
  function update(dt){
    if(!job)return;
    const j=job,s=j.target.state;
    j.time+=dt;
    if(!s || (j.target!==arm&&!j.target.active))return finish('cancelled','interrupted');
    const owner=s.holder??(s.held?'npc':j.action==='transferBall'?'stand':null);
    const error=j.target===arm?(s.maxError??s.error):s.gap;
    j.gapMm=Number.isFinite(error)?Math.round(error*10000)/10:null;
    const phase=s.missing?'lost':s.phase;
    if(phase!==j.phase||owner!==j.holder){
      j.phase=phase;j.holder=owner;j.wait=0;
      emit(phase==='wait'?'waiting':'running',phase);
    }
    last=Object.freeze({...last,elapsedMs:Math.round(j.time*1000),gapMm:j.gapMm});
    if(j.target===arm){
      if(!arm.active){
        if(s.outcome==='reached')return finish('completed','reached');
        return finish(s.outcome==='cancelled'?'cancelled':'failed',s.outcome??'interrupted');
      }
    }else if(s.phase==='abort'){
      return finish(s.code==='cancelled'?'cancelled':'failed',s.code??'aborted',s.reason);
    }else if(s.phase==='done'){
      // 等收手结束，双人试演在交接成功后短暂展示接收方持物。
      j.wait+=dt;
      if(j.wait>=(j.action==='move'||j.action==='transferBall'?1.35:0.60))return finish('completed');
    }else if(s.phase==='wait'){
      j.wait+=dt;
      if(j.wait>12)return finish('failed','response_timeout');
    }else if(j.follow){
      if(s.phase==='return')return finish('cancelled','interrupted');
      if(!s.missing && Number.isFinite(s.gap) && s.gap<0.05)j.seen+=dt;
      else if(s.missing || !Number.isFinite(s.gap) || s.gap>=0.10)j.seen=0;
      if(j.time>=j.seconds)return s.missing||j.seen<0.08?finish('failed',s.missing?'target_lost':'out_of_range'):finish('completed');
    }else if(j.target===tracking&&s.phase==='carry')return finish('failed','out_of_range');
    if(job&&j.time>35)finish('failed','timeout');
  }
  function interrupt(){if(job)finish('cancelled','interrupted');}
  const motion=Object.freeze({
    submit,
    cancel(id){
      if(!job||id!==job.id)return reject('stale');
      return {ok:true,...finish('cancelled','cancelled')};
    },
    respond(id,accept){
      if(!job||id!==job.id)return reject('stale');
      if(job.target!==exchange||exchange.state?.phase!=='wait')return reject('not_waiting');
      if(typeof accept!=='boolean')return reject('invalid','accept');
      if(!accept)return {ok:true,...finish('failed','declined')};
      exchange.confirm();
      return {ok:true,id};
    },
    get capabilities(){return JSON.parse(descriptor);},
    get active(){return !!job;},
    get state(){return last;},
    get events(){return events.slice();},
  });
  return {motion,update,interrupt};
}
