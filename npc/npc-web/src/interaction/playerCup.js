import { driveGrips, grips, measureGrips } from '../play/grasp.js';

// 玩家明确操作后才移动。手离开台面、动作中断或换杯时，不补写持有关系。
export function createPlayerCup({body,avatar,scene,input,blocked,lab,control}){
  const rig=avatar.rig;
  let job=null;
  function finish(ok,detail){
    if(!job)return;
    const old=job;
    job=null;
    if(old.driven)rig.reach.cancel();
    old.resolve({ok,detail});
  }
  function cancel(){
    finish(false,'已停止操作');
    input.release();
  }
  function start(action){
    if(job || !['place','take'].includes(action))return Promise.resolve({ok:false,detail:'无法开始新的杯子操作。'});
    const from=action==='take'?'stand':'player';
    const binding=scene.binding(scene.id,from);
    const arm=rig.arms.right;
    if(!binding || !avatar.visible || !arm || !rig.readPalm('right') || lab.active || control.active)
      return Promise.resolve({ok:false,detail:'请先确认杯子位置和玩家右手，结束其他交互。'});
    const target=binding.standPoint;
    const contacts=grips(binding.prop,'player',true);
    const at={x:target.x+contacts[0].offset.x+arm.shoulder.x,
      z:target.z+Math.min(0.43,0.72*arm.length+arm.palm)};
    if(body.pos.z<0.42 || Math.hypot(at.x-body.pos.x,at.z-body.pos.z)>2.4 || blocked(at))
      return Promise.resolve({ok:false,detail:'请走到 NPC 正面附近，确保到台座的路没有被挡住。'});
    binding.revealStand();
    return new Promise(resolve=>{
      job={action,from,at,target,contacts,binding,resolve,phase:'approach',elapsed:0,stable:0};
    });
  }
  function before(dt){
    if(!job)return;
    const j=job;
    j.elapsed+=dt;
    if(!avatar.visible || lab.active || control.active || body.movingByKey || blocked(j.at) || j.elapsed>8)
      return finish(false,'操作中止，请确认站位、通路和手臂可达范围。');
    if(j.phase==='approach'){
      if(Math.hypot(j.at.x-body.pos.x,j.at.z-body.pos.z)>0.006 || body.forward.z> -0.9999 || body.speed>0.035)return;
      j.stable+=dt;
      if(j.stable<0.24)return;
      j.phase='above';j.elapsed=j.stable=0;
    }
    if(blocked(j.target))return finish(false,'台座被挡住了');
    const raised=j.phase==='above' || j.phase==='lift';
    j.goal=j.target.clone();
    if(raised)j.goal.y+=0.095;
    const grip=j.phase==='release'?Math.min(1,j.elapsed/0.32):0;
    const closed=j.phase==='lift'?1:j.action==='place'?1-grip:grip;
    j.driven=driveGrips(rig,j.contacts,j.goal,closed);
    if(!j.driven)finish(false,'无法控制右手');
  }
  function after(dt){
    const j=job;
    if(!j?.driven)return;
    const pose=measureGrips(rig,j.contacts,j.goal);
    const s=rig.reach.stateFor('right');
    const contact=pose && s?.phase==='hold' && !s.limited && pose.gap<0.009 && pose.alignment>0.86;
    j.stable=contact?j.stable+dt:0;
    if(j.stable<0.10)return;
    function enter(phase){j.phase=phase;j.stable=j.elapsed=0;}
    if(j.phase==='above')return enter('touch');
    if(j.phase==='touch'){
      if(j.action==='place'){
        j.binding.update();
        if(j.binding.mesh.position.distanceTo(j.target)>0.02)return;
        if(!j.binding.commit('stand'))return finish(false,'杯子位置已改变');
        input.release();
      }
      return enter('release');
    }
    if(j.phase==='release' && j.elapsed>=0.34){
      if(j.action==='place')return finish(true,'已放在台座上');
      if(!j.binding.commit('player'))return finish(false,'杯子位置已改变');
      return enter('lift');
    }
    if(j.phase==='lift')return finish(true,'已拿到杯子');
  }
  return {start,cancel,before,after,get active(){return !!job;},get approach(){return job?.at;},
    get detail(){return job && ({approach:'走到台座前',above:'对准台面',
      touch:job.action==='place'?'放低杯子':'伸手取杯',release:job.action==='place'?'松手':'握住杯子',lift:'拿起杯子'})[job.phase];}};
}
