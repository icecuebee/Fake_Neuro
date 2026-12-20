import { CUP_CHOICES } from '../plan/behavior.js';

const names={npc:'NPC',player:'玩家'};
export function createCupControl({body,scene,interactions,navigation,occupied,visible,standVisible,clearPath,onProgress,onEnd}){
  const lab=interactions.exchange;
  const el=id=>document.getElementById('cup-'+id);
  const join=el('join'),stop=el('stop'),auto=el('auto'),output=el('status');
  let job=null,joined=false,deadline=0,travelTime=0;
  let adjusting=0,missing=0,resumable=false;
  const moving=()=>body.movingByKey || body.speed>0.045;
  const ready=()=>navigation ? !moving() && !navigation.issue() : !!scene.distance && Math.abs(body.pos.x)<0.025 && body.pos.z>=scene.distance-0.02 &&
    body.pos.z<=1.85 && body.forward.z< -0.98 && !body.movingByKey && clearPath();
  function show(stage,detail,signal=null) {
    job.stage=stage;
    job.detail=detail;
    job.signal=signal;
    onProgress?.(job);
    join.disabled=stage!=='waiting';
    stop.disabled=!['queued','waiting','approach','running'].includes(stage);
    const label=(job.source==='llm'?'AI':'本地')+' · '+(job.chosen==='pickup'?'台座取杯':CUP_CHOICES[job.chosen]);
    output.textContent=[label,detail,job.reason].filter(Boolean).join(' · ');
  }
  function end(stage,detail,keepPose=false){
    if(!job)return;
    if(job.stage==='running'){
      const s=lab.state;
      if(s){
        job.history=s.history;job.changes=s.changes;job.count=s.count;
        job.finalGap=s.gap;
      }
      if(lab.active)lab.stop(true);
    }
    if(job.chosen==='transfer')navigation?.finish();
    job.finalHolder=scene.holder;
    if(job.count===1 && job.finalHolder===job.to && stage!=='completed'){
      stage='completed';
      detail='已交接，提前结束动作';
    }
    show(stage,detail+' · '+(scene.holder==='stand'?'杯子在台座':(names[scene.holder]??'无人')+'持杯'));
    onEnd?.(job,keepPose);
    job=null;
  }
  const cancel=(keepPose=false,reason='已撤回')=>end('cancelled',reason,keepPose);
  stop.onclick=()=>cancel();
  function resume(manual=false){
    if(job?.stage!=='waiting' || !(manual || resumable))return;
    joined=true;
    resumable=false;
    show('queued','继续交接，正在确认站位');
  }
  join.onclick=()=>resume(true);
  function accept(result,consent=false){
    const x=result.behavior?.pickup??result.behavior?.exchange;
    if(!x && job?.chosen==='transfer' && ['queued','waiting','approach'].includes(job.stage))return;
    cancel();
    if(!x){output.textContent='本轮没有取杯或交接动作';return;}
    job=x;
    travelTime=adjusting=missing=0;resumable=false;
    if(!['transfer','pickup'].includes(x.chosen) || !['llm','mock'].includes(result.source) || !result.validation.ok){
      show('dialogue','不启动交接');
      job=null;return;
    }
    if(x.chosen==='transfer')navigation?.begin();
    joined=auto.checked || (!navigation && consent && x.from==='player');
    deadline=performance.now()+30000;
    show('queued','等对白结束','start');
  }
  function update(dt){
    if(navigation?.returning && !interactions.active && job?.chosen!=='transfer'){
      navigation.retreat(dt);
      if(navigation.returning)return;
    }
    if(!job)return;
    const pickup=job.chosen==='pickup';
    if(job.stage==='running'){
      const s=lab.state;
      if(!lab.active)return cancel();
      if(!pickup && (moving() || !clearPath()))return cancel(false,'接触时站位或通路改变，已停止');
      if(s.phase==='abort')return end('failed',s.reason);
      if(s.phase==='done' && s.elapsed>(pickup?1.35:0.45)){
        if(scene.holder===job.to && s.count===1){
          const pass=pickup && job.passAfter && job.target===scene.id && !body.movingByKey;
          const target=job.target;
          end('completed',pickup?'已从台座拿起杯子':'已交接');
          if(pass && scene.holder==='npc' && scene.id===target){
            job={source:'mock',chosen:'transfer',target,from:'npc',to:'player'};
            navigation?.begin();
            joined=auto.checked;
            deadline=performance.now()+30000;
            travelTime=adjusting=missing=0;resumable=false;
            show('queued','已取杯，准备递给你','start');
          }
          return;
        }
        return end('failed','持有状态不符');
      }
      if(job.phase!==s.phase){
        job.phase=s.phase;
        show('running',({pickup:'靠近杯子',close:'握住杯把',carry:'收回杯子',align:'确认站位',present:'举杯',lift:'抬起',offer:'递出',receive:'靠近杯子',
          secure:'确认握稳',release:'已换手，松开',pull:'收回',done:pickup?'拿稳后归位':'交接完成'})[s.phase]??s.phase);
      }
      return;
    }
    if(job.stage!=='approach' && performance.now()>deadline)return end('cancelled','等待超时');
    if(pickup){
      if(occupied())return;
      const binding=scene.binding(job.target,'stand');
      if(!binding || interactions.active || !standVisible(job.target))
        return end('cancelled','杯子已变化或不在视野内');
      if(!lab.start('move',{binding,side:'right',manual:false}))
        return end('failed','当前无法伸手取杯');
      show('running','对准台座上的杯子');
      return;
    }
    const issue=navigation?.movementIssue() || navigation?.issue();
    if(issue)return end('cancelled',issue);
    if(interactions.active || !scene.binding(job.target,job.from) || (!navigation && !ready()))
      return end('cancelled','位置或杯子发生变化');
    // 轻微横移或短暂丢失手掌时停步。再看清且玩家站定后重新计算落点。
    const seen=visible();
    missing=seen?0:missing+dt;
    adjusting=navigation && moving()?adjusting+dt:0;
    if(missing>0.5)return end('cancelled','看不清手掌，已停止交接');
    if(adjusting>1.2)return end('cancelled','玩家仍在移动，已停止交接');
    if(!seen || adjusting){
      const signal=seen?'moving':'hidden';
      if(job.signal!==signal)show(job.stage,seen?'等待玩家站稳':'等待重新看清手掌',signal);
      return;
    }
    if(occupied())return;
    if(!joined){
      if(job.stage!=='waiting' || job.signal)show('waiting','等待你点击「继续交接」');
      return;
    }
    let space;
    if(navigation){
      if(job.signal!=='walk')show('approach','NPC 正在转身靠近','walk');
      travelTime+=dt;
      if(travelTime>9)return end('cancelled','靠近超时，请换个位置');
      space=navigation.step(dt);
      if(!space)return;
    }else if(Math.abs(body.pos.z-scene.distance)>0.009 || body.speed>0.05){
      if(job.stage!=='approach')show('approach','正在靠近');
      return;
    }
    const binding=scene.binding(job.target,job.from);
    if(!binding || !lab.start(job.from==='player'?'give':'take',{binding,space,side:'right',manual:false}))
      return end('failed','手掌或站位不适合交接');
    show('running','双方已就位');
  }
  function pause(){
    if(job?.chosen!=='transfer' || job.stage==='running')return;
    resumable ||= joined;
    joined=false;
    show('waiting','已暂停，准备好后可点击「继续交接」');
  }
  return {accept,update,cancel,ready,pause,resume,get active(){return !!job;},get job(){return job;},
    get approachZ(){return !navigation && job?.stage==='approach'?scene.distance:null;}};
}
