import {taskSpace} from './interaction-plan.mjs';
export function makeEmbrace(T,{rig,body,playerAvatar,director,blocked,occupied,note,planRoute,canTarget = () => playerAvatar.visible}){
  const V=T.Vector3,root=rig.vrm.scene,stance=rig.stance;
  const ground=p=>new V(p.x,0,p.z);
  const smooth=x=>T.MathUtils.smoothstep(x,0,1);
  let phase='',elapsed=0,origin,forward,goal,yaw,amount=0,wrap=0,release,back,route=[];
  const change=p=>{phase=p;elapsed=0};
  let completion=null,aborted=false,lastReply='',waiting=false;
  function cancel(){
    aborted=true;
    queue=[];
    if(!phase || phase==='back'||phase==='release')return;
    if(!amount){change("");note("");return}
    release={amount,wrap,at:elapsed};change('release');
  }
  const space=taskSpace(T,{rig,playerAvatar,director});
  let queue=[],step,invited,decided=false,pending='',walked=false,reverse=false;
  function begin(text){
    waiting=false;pending=text||'';decided=false;queue=[];if(!phase){origin=null;invited=null}
    if(phase)cancel();
  }
  function relevant(data,execution){
    return Boolean(execution || (Array.isArray(data)&&data.some(x=>x?.who==='scene')) || space.parse(data).some(x=>!x.self) || space.fallback(pending).some(x=>!x.self));
  }
  function execute(data,reply){
    const job=Array.isArray(data)&&data.find(x=>x?.who==='scene'&&['chair','posture'].includes(x.target));
    if(job&&['sit','walk','stand','find','crouch','half','squat'].includes(job.action))return rig.vrm.roomMotion.run(job.action).then(r=>r.ok);
    aborted=false;
    accept(data,reply);
    if(!phase)return Promise.resolve(false);
    return new Promise(resolve=>{completion=resolve});
  }
  function tick(dt){
    update(dt);
    if(!phase&&completion){const done=completion;completion=null;done(!aborted)}
  }
  function accept(data,reply=''){
    if(decided||phase)return !!phase;
    decided=true;
    if(/不要|别碰|别摸|别踢|别抱|不许|停止|放开|松开|取消|杯子/.test(pending)||/不能|不想|拒绝|没办法|不可以/.test(reply)){director.reset();return true}
    const proposed=space.parse(data);
    const local=space.fallback(pending);
    const move=local.length===1&&local[0].move;
    const plan=move?local:proposed.some(x=>!x.self)||(!local.some(x=>!x.self)&&proposed.length)?proposed:local;
    if (!plan.length) return false;
    // 启动双人计划前必须看清目标。绕到背后时允许短暂转头，仍由原有位移和障碍检查中止。
    if (plan.some(item => !item.self) && !canTarget()) {
      note('还没看清你的位置，请先站到我能看见的地方。',true);
      return false;
    }
    queue=plan;walked=false;director.reset();next();return true;
  }
  function context(visible = false){
    if (!visible) return '双人动作现场：未看清玩家，不能推断姿态、表情、精确位置或接触目标。';
    const p=playerAvatar.vrm.humanoid.getNormalizedBoneNode('head');
    return '双人动作现场：'+JSON.stringify({lastReply,previousReach:space.last,distanceCm:Math.round(ground(root.position).distanceTo(ground(body.pos))*100),
      playerHeadHeightCm:p?Math.round(p.getWorldPosition(new V()).y*100):null,standingAndFree:!occupied()&&playerAvatar.visible,
      canWalk:!!stance.supported,clearDirectPath:!blocked(root.position,body.pos)});
  }
  function request(text){begin(text);accept();return !!phase}
  function next(){
    step=queue.shift();
    if(step.self){change('hold');return true}
    if(occupied()||!playerAvatar.visible||!stance.supported){note('请先站好、放下手上的物品再互动。',true);return false}
    origin=ground(body.pos);invited=ground(body.forward).normalize();
    forward=invited.clone().applyAxisAngle(new V(0,1,0),{front:0,left:Math.PI/2,right:-Math.PI/2,back:Math.PI}[step.approach]);
    goal=origin.clone().addScaledVector(forward,step.gap);
    yaw=Math.atan2(-forward.x,-forward.z);
    const delta=ground(root.position).sub(origin);
    if(delta.length()>3.5 || delta.length()<.21){note('请和 NPC 保持一小段距离再试。',true);return false}
    // Visit a short arc outside the player's shoulders before the final straight approach.
    route=[];
    const start=Math.atan2(delta.x,delta.z),end=Math.atan2(forward.x,forward.z);
    const turn=Math.atan2(Math.sin(end-start),Math.cos(end-start));
    if(Math.abs(turn)>.48){
      const count=Math.ceil(Math.abs(turn)/.88);
      for(let i=0;i<=count;i++){
        const a=start+turn*i/count;
        route.push(origin.clone().add(new V(Math.sin(a)*.57,0,Math.cos(a)*.57)));
      }
    }
    reverse=route.length===0&&delta.length()<step.gap-.02;
    route.push(goal);
    if(planRoute){
      const path=planRoute(ground(root.position),goal,origin,step);
      if(!path?.length){note('中间有障碍，请换个位置。',true);return false}
      route=path;reverse=reverse&&route.length===1;
    }
    if(route.some((p,i)=>blocked(i?route[i-1]:root.position,p))||blocked(goal,origin)){note('中间有障碍，请换个位置。',true);return false}
    walked=true;change('approach');note('正在走近你');return true;
  }
  function update(dt){
    if(!phase)return;
    elapsed+=dt;
    const drift=origin?ground(body.pos).distanceTo(origin):0;
    if(occupied()||!playerAvatar.visible||drift>.12||invited&&ground(body.forward).dot(invited)<.88)cancel();
    if(phase==='approach'){
      if(elapsed>18 || blocked(root.position,route[0])){cancel();note('无法靠近，已停止。',true);return}
      const gap=ground(root.position).distanceTo(origin);
      if(route.length>1){
        const way=route[0],next=route[1];
        if((ground(root.position).distanceTo(way)<.13 && !blocked(root.position,next)) || stance.walkTo(way,Math.atan2(next.x-way.x,next.z-way.z),dt,(p,q)=>blocked(q,p)))route.shift();
        return;
      }
      if(step.wrap)amount=Math.min(smooth((.95-gap)/.61),amount+dt*2.4);
      const stop=(next,prev)=>blocked(prev,next);
      const arrived=reverse?stance.update(null,dt,'both',stop,null,0,{point:goal,yaw,speed:.82}):stance.walkTo(goal,yaw,dt,stop);
      // Sub-centimetre rounding near the ±π boundary can keep the
      // locomotion spring correcting a planted pose indefinitely.
      const settled=ground(root.position).distanceTo(goal)<.012&&
        Math.cos(stance.state.yaw-yaw)>.999&&!stance.state.stepping;
      if(arrived||settled){
        amount=step.wrap?1:0;change('hold');note(step.wrap?'拥抱中 · 后退或按 Esc 松开':'互动中 · 后退或按 Esc 中断');
      }
    }else if(phase==='hold'){
      if(step.wrap)wrap=smooth(elapsed/Math.min(.61,step.hold*.55));
      else{
        const ramp=Math.min(.4,step.hold*.39);
        amount=smooth(Math.min(elapsed,step.hold-elapsed)/ramp);
      }
      if(elapsed>=step.hold){
        release={amount,wrap,at:elapsed};change('release');
      }
    }else if(phase==='release'){
      wrap=release.wrap*(1-smooth(elapsed/.35));
      amount=release.amount*(1-smooth((elapsed-.22)/.48));
      if(elapsed>(step.wrap?.7:.16)){
        amount=wrap=0;
        if(queue.length){change('');if(!next())aborted=true;return}
        if(!walked||step.move){change('');note('');return}
        change('back');note('');
        back=origin.clone().addScaledVector(forward,.82);
      }
    }else if(phase==='back'){
      if(occupied()||elapsed>5||blocked(root.position,back)||ground(root.position).distanceTo(origin)>.86){change('');return}
      const stop=(next,prev)=>blocked(prev,next)||ground(next).distanceTo(ground(body.pos))<ground(prev).distanceTo(ground(body.pos))-.0001;
      if(stance.update(null,dt,'both',stop,null,0,{point:back,yaw,speed:.82}))change('');
    }
  }
  function pose(){
    if(!step.wrap){
      const t=(phase==='release'?release.at:elapsed)/step.hold;
      const progress=step.foot?t:(t-.25)*2;
      if(space.perform(step,Math.max(0,Math.min(1,progress)),amount,forward?.clone().negate()??rig.frame.forward)===false){
        aborted=true;amount=0;queue=[];note('当前位置够不到目标。',true);change('');
      }
      return;
    }
    const player=playerAvatar.vrm.humanoid;
    const at=k=>player.getNormalizedBoneNode(k).getWorldPosition(new V());
    const l=at('leftUpperArm'),r=at('rightUpperArm');
    const center=l.clone().lerp(r,.5);
    const width=T.MathUtils.clamp(l.distanceTo(r)/2,.095,.185);
    const front=forward.clone().negate(),right=new V(-front.z,0,front.x);
    const up=new V(0,1,0);
    for(const side of ['left','right']){
      const sign=side==='right'?1:-1;
      const shoulder=rig.vrm.humanoid.getNormalizedBoneNode(side+'UpperArm').getWorldPosition(new V());
      const target=shoulder.clone().addScaledVector(front,.27).addScaledVector(right,sign*.22).addScaledVector(up,-.07);
      const behind=center.clone().addScaledVector(front,.088).addScaledVector(right,sign*(width+.016));
      behind.y=T.MathUtils.clamp(center.y-.09+sign*.035,shoulder.y-.14,shoulder.y+.035);
      target.lerp(behind,wrap);
      const direction=front.clone().multiplyScalar(1-.70*wrap).addScaledVector(right,sign*(.23-1.08*wrap)).normalize();
      const palm=right.clone().multiplyScalar(-sign).addScaledVector(front,-wrap*1.6).normalize();
      director.solve({target:'front',offset:[0,0,0],fingers:'11111',worldGoal:target,worldDir:direction,
        worldPalm:palm,worldPole:right.clone().multiplyScalar(sign).addScaledVector(up,-.48)},side,amount);
    }
  }
  return {measure:space.measure,context,begin,accept,request,relevant,execute,record(text){lastReply=text;waiting=!!text.waiting},get waiting(){return waiting},update:tick,pose,cancel,get phase(){return phase},get posing(){return amount>0}};
}
