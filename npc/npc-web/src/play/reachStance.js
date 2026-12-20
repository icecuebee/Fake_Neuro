import { walkingFeet, steer } from '../motion/room-motion.mjs';
import * as GaitMath from "three";
import { MathUtils, Quaternion, Vector3 } from 'three';
import { supportArm } from './posture.js';
import { distributeReach, hinge } from './reachAllocation.js';
import { wristOffset } from './grasp.js';
import { createTravel } from './travel.js';
import { solveElbow } from './armReach.js';

const Y = new Vector3(0, 1, 0);
const pos = b => b.getWorldPosition(new Vector3());
const rot = b => b.getWorldQuaternion(new Quaternion());
const horizontal = v => v.clone().setY(0);
const move = (a, b, amount) => a + MathUtils.clamp(b - a, -amount, amount);
const turn = angle => new Quaternion().setFromAxisAngle(Y, angle);

// 预测转身、下蹲后的肩关节。用每只手的腕部目标求允许的最大水平间距。
// 沿接近方向投影，扣除高度差、横向差与肘部余量。两手取共同可达范围。
export function approachDistance(arms, contacts, direction, rotation, height, drop, advance=0) {
  let distance = 0.395;
  for (const c of contacts ?? []) {
    const arm = arms[c.side];
    if (!arm?.palm) continue;
    const delta = wristOffset(c, arm.palm).sub(arm.shoulder.clone().applyQuaternion(rotation));
    delta.y += height + drop;
    const along = delta.dot(direction);
    const offAxisSq = Math.max(0, delta.lengthSq() - along * along);
    const reach = arm.length * 0.96;
    const limit = Math.sqrt(Math.max(0, reach * reach - offAxisSq)) - along + advance;
    distance = Math.min(distance, limit);
  }
  // 靠近幅度有上限。即使目标不可达，也不能退化成身体撞进物体。
  const shortest = Math.min(...contacts.map(c=>arms[c.side]?.length ?? 0.5));
  return Math.max(Math.min(0.29,shortest*0.59), distance);
}

// 一步的落脚点一旦确定就不再随目标漂移。支撑脚留在地面，另一脚离地后迈步。
export function createReachStance(rig) {
  const { vrm, frame } = rig;
  const root = vrm.scene;
  const bone = name => vrm.humanoid.getNormalizedBoneNode(name);
  const hips = bone('hips');
  const legs = ['left', 'right'].map(side => ({
    thigh: bone(side + 'UpperLeg'), shin: bone(side + 'LowerLeg'), foot: bone(side + 'Foot'),
  }));
  const supported = hips && legs.every(l => l.thigh && l.shin && l.foot);
  const home = root.position.clone(), base = root.quaternion.clone();
  const front = frame.forward.clone(), right = frame.right.clone();
  const pelvis = hips?.position.clone(), upright = hips?.quaternion.clone();
  const scale = hips?.parent.getWorldScale(new Vector3()).y || 1;
  const offset = new Vector3();
  const walkCycle=walkingFeet(GaitMath,legs,home,turn);
  const stride=createTravel(0.14), posture=createTravel(0.16);
  const request=new Vector3(), angles=new Vector3();
  let aligned=true;

  function turnAndBend(angle, depth, dt, speed, lean=0) {
    request.z=move(request.z,lean,dt*1.65);
    request.x=move(request.x,angle,dt*1.95);
    request.y=move(request.y,depth,dt*speed);
    aligned=posture.advance(angles,request,dt) && request.x===angle && request.y===depth && request.z===lean;
    yaw=angles.x;
    drop=angles.y;
    pitch=angles.z;
  }
  let yaw = 0, pitch = 0, drop = 0, step = null, next = 0;
  if (supported) for (const l of legs) {
    l.rest = [l.thigh, l.shin, l.foot].map(b => b.quaternion.clone());
    l.home = pos(l.foot);
    l.anchor = l.home.clone();
    l.orientation = rot(l.foot);
    l.yaw = 0;
    l.a = pos(l.thigh).distanceTo(pos(l.shin));
    l.b = pos(l.shin).distanceTo(pos(l.foot));
  }

  const length = supported ? Math.min(...legs.map(l=>l.a+l.b)) : 0;
  const spine=bone('spine'), neck=bone('neck') ?? bone('head');
  const neutral=hips && neck ? horizontal(pos(neck).sub(pos(hips))) : new Vector3();
  // 交互计划以肩高和臂长为基准。用脊椎到双肩中心的实际高度计算反向倾斜，
  // 下蹲后坐时抵消肩部的水平后移，否则手腕虽能到位，掌面仍可能够不到。
  const heights=[rig.arms.left,rig.arms.right].filter(Boolean).map(a=>a.shoulder.y);
  const lever=spine && heights.length ? Math.max(0.1,
    home.y+heights.reduce((a,b)=>a+b,0)/heights.length-pos(spine).y) : 0.25;
  const torso=spine && supported && heights.length ? Math.max(0,
    home.y+heights.reduce((a,b)=>a+b,0)/heights.length-pos(hips).y-0.20*pos(spine).distanceTo(pos(hips))) : 0;
  const bias=new Vector3(), velocity=new Vector3();
  let managed=false;

  function restoreLegs() {
    bias.setScalar(0);
    velocity.setScalar(0);
    hips.position.copy(pelvis);
    hips.quaternion.copy(upright);
    for (const l of legs) {
      [l.thigh,l.shin,l.foot].forEach((b,i)=>b.quaternion.copy(l.rest[i]));
      l.anchor.copy(l.home);
      l.yaw=0;
    }
  }

  function reset() {
    root.position.copy(home);
    root.quaternion.copy(base);
    frame.forward.copy(front);
    frame.right.copy(right);
    managed=false;
    if (supported) restoreLegs();
    offset.setScalar(0);
    walkCycle.reset();stride.reset(); posture.reset();
    request.setScalar(0); angles.setScalar(0); aligned=true;
    yaw = pitch = drop = next = 0;
    step = null;
    root.updateMatrixWorld(true);
  }

  function align(bone, child, dir) {
    dir.normalize().applyQuaternion(rot(bone.parent).invert());
    bone.quaternion.setFromUnitVectors(child.position.clone().normalize(), dir);
  }

  function update(target, dt, side, obstacle, contacts, load=0, walk=null) {
    if (!supported) return;
    managed=true;
    const sign = side === 'both' ? 0 : side === 'right' ? 1 : -1;
    const to = target ? horizontal(target.clone().sub(home)) : new Vector3();
    // 盒子升至肩部附近时改为横向并步，让两腕保持平行，避免外侧手腕过度弯折。
    const square = target && contacts?.length===2
      ? MathUtils.smoothstep(target.y - Math.min(rig.arms.left.shoulder.y,rig.arms.right.shoulder.y),-0.12,0) : 0;
    const lateral = right.clone().multiplyScalar(to.dot(right)*square);
    to.sub(lateral);
    const distance = to.length();
    const angle = Math.atan2(-to.dot(right), to.dot(front));
    const goalYaw = walk?.yaw ?? (target ? MathUtils.clamp(angle + sign * 0.20, -1.32, 1.32) : 0);
    const arm = side==='both' ? [rig.arms.left,rig.arms.right].sort((a,b)=>a.length-b.length)[0] : rig.arms[side];
    const direction = to.clone().normalize();
    const facing = front.clone().applyQuaternion(turn(goalYaw));
    const across = right.clone().applyQuaternion(turn(goalYaw));
    // 用站定后的抓点预测腕部，避免接近途中因当前距离太远就直接蹲到底。
    const reachDepth = Math.min(distance, contacts ? 0.395 : 0.78*arm.length);
    const hands = contacts ?? (side==='both' ? [{side:'left'},{side:'right'}] : [{side}]);
    const wrists = target && hands.map(c=>{
      const a=rig.arms[c.side];
      const wrist=direction.clone().multiplyScalar(reachDepth).setY(target.y-home.y);
      if(contacts) wrist.add(wristOffset(c,a.palm));
      const delta=wrist.sub(a.shoulder.clone().applyQuaternion(turn(goalYaw)));
      return {length:a.length,down:-delta.y,forward:delta.dot(facing),side:delta.dot(across)};
    });
    const plan = wrists ? distributeReach({wrists,torso,leg:length,mobile:true}) : null;
    const desiredDrop = plan?.drop ?? 0;
    const standOff = target && contacts
      ? approachDistance(rig.arms, contacts, direction, turn(goalYaw), target.y - home.y, desiredDrop+plan.lower, plan.advance)
      : Math.min(0.395,0.78*arm.length);
    const delta = walk ? horizontal(walk.point.clone().sub(home)) :
      direction.multiplyScalar(Math.max(distance - standOff,0)).add(lateral).clampLength(0,0.76);
    const before = offset.clone();
    const arrived=walk?.speed===0 ? false : stride.advance(offset,delta,dt,walk ? Math.min(0.76,length*0.9)*(walk.speed??1) : 0.53);
    // 遇阻时同时清除剩余位移，解除遮挡后重新起步。
    if (obstacle?.(home.clone().add(offset), home.clone().add(before))) {
      offset.copy(before);
      stride.reset(offset);
    }
    turnAndBend(goalYaw,desiredDrop,dt,0.62,plan?.pitch);
    const q = turn(yaw);
    root.position.copy(home).add(offset);
    root.quaternion.copy(q).multiply(base);
    frame.forward.copy(front).applyQuaternion(q);
    frame.right.copy(right).applyQuaternion(q);

    // 根据即将到达的位置落脚，补偿摆腿期间的身体位移。只预判已获准的移动。
    let shift;
    if(walk){
      const gait=walkCycle.advance(dt,offset,before,yaw,goalYaw,delta,arrived,frame,obstacle);
      step=gait.swing;shift=gait.shift;
    }else{
      if(step?.start)step=null;
      walkCycle.reset();
          if (!step) {
      const landing = offset.clone();
      if (!offset.equals(before)) {
        landing.add(delta.clone().sub(offset).clampLength(0,0.095));
        if (obstacle?.(home.clone().add(landing),root.position)) landing.copy(offset);
      }
      const heading = move(yaw,goalYaw,0.32);
      // 深蹲前逐脚打开站距，给躯干让出空间。保持每一步原有的支撑脚锁定。
      const wide=MathUtils.smoothstep(plan?.pitch ?? 0,0.78,1.29);
      const desired = legs.map((l,i) => l.home.clone().sub(home)
        .addScaledVector(right,(i?1:-1)*length*0.095*wide)
        .applyQuaternion(turn(heading)).add(home).add(landing));
      // 双脚分别保存世界朝向，原地转身也要换脚，着地脚不能跟随根节点扭转。
      const toeYaw=i=>heading+(i?-1:1)*0.30*wide;
      const errors = legs.map((l,i) => Math.max(l.anchor.distanceTo(desired[i]),0.14*Math.abs(l.yaw-toeYaw(i))));
      const threshold = target || walk && !arrived ? Math.min(0.042, length*0.062) : 0.0001;
      const i = errors[next]>threshold ? next : 1-next;
      if (errors[i]>threshold) {
        const l=legs[i];
        step = { i, from:l.anchor.clone(), to:desired[i], yaw:l.yaw, heading:toeYaw(i), elapsed:0,
          lift:Math.min(length*0.064,0.05,0.017+errors[i]*0.16) };
        next=1-i;
      }
    }
    shift = new Vector3();
    if (step) {
      step.elapsed += dt;
      const k=Math.min(1,step.elapsed/0.24);
      const l=legs[step.i], support=legs[1-step.i];
      // 先移重心，起脚后才移动和转脚，落脚前完成对齐。
      const u=MathUtils.smootherstep(k,0.17,0.92);
      l.anchor.lerpVectors(step.from,step.to,u);
      l.yaw=MathUtils.lerp(step.yaw,step.heading,u);
      const swing=MathUtils.clamp((k-0.12)/0.86,0,1);
      l.anchor.y += step.lift * 16*swing*swing*(1-swing)*(1-swing);
      const load = 1-MathUtils.smoothstep(k,0.68,1);
      const toward=horizontal(support.anchor.clone().sub(root.position));
      shift.addScaledVector(frame.right,MathUtils.clamp(toward.dot(frame.right)*0.43,-length*0.05,length*0.05)*load);
      shift.addScaledVector(frame.forward,MathUtils.clamp(toward.dot(frame.forward)*0.14,-length*0.024,length*0.024)*load);
      if (k>=1) step=null;
    }
    }
    // 单手伸向物体时同侧髋部略前送，双手搬物时髋部后坐。
    if (target) shift.addScaledVector(frame.right,sign*length*0.012);
    // 持物期间用髋部平衡身体前方的负载。双手托盒比单手拿杯需要更多后坐。
    // 高举时预留伸臂余量，避免身体下压后手掌丢失抓点。
    const reserve=target?1-MathUtils.smoothstep((target.y-arm.shoulder.y)/arm.length,-0.08,0.30):0;
    if (target && typeof load==='number' && load>0) shift.addScaledVector(frame.forward,-length*0.014*load);
    solveLegs(frame.forward,frame.right,shift,dt,load,reserve);
    return arrived && aligned && !step && offset.distanceTo(delta)<0.002;
  }
  // 走到交接站位时，保留每一步的落脚、支撑脚和重心转移。站定后才让手臂接管。
  function walkTo(point,heading,dt,obstacle){
    const path=steer(root,point,heading,yaw,front);
    const arrived=update(null,dt,'both',obstacle,null,0,path);
    return !path.travel && arrived;
  }
  // 双人接触的站位由计划确定，骨盆和膝盖适应高度，脚跟留在原地。
  function bend(amount,dt,coordinated=false,effort) {
    if (!supported) return;
    managed=true;
    // 双人任务保留双方约定的交汇点。只在有高度差时让出部分屈膝给垂臂和前倾。
    const arm=Math.min(...Object.values(rig.arms).filter(Boolean).map(a=>a.length));
    const plan = coordinated && amount>0 && torso ? distributeReach({torso,leg:length,paired:true,
      wrists:[{down:amount+arm*0.3,length:arm,forward:arm*0.65,side:0}]}) : null;
    const lean=plan?.pitch ?? 0;
    const remaining=Math.max(amount*0.78,amount-(plan?.lower ?? 0)-arm*lean*0.34);
    turnAndBend(rig.playerControlled?0:yaw,remaining,dt,0.66,lean);
    const q=root.quaternion.clone().multiply(base.clone().invert());
    const facing=front.clone().applyQuaternion(q);
    for (const l of legs) {
      l.anchor.copy(l.home).sub(home).applyQuaternion(q).add(root.position);
      l.yaw=Math.atan2(-facing.dot(right),facing.dot(front));
    }
    solveLegs(facing,right.clone().applyQuaternion(q),new Vector3(),dt,effort);
  }

  function solveLegs(facing,lateral,shift,dt,effort,reserve=1) {
    const response=reserve*(1-0.78*MathUtils.smoothstep(drop/length,0.37,0.59));
    if(effort?.back){
      shift.addScaledVector(facing,-length*effort.back*response);
      shift.addScaledVector(lateral,length*effort.side*response);
    }
    const {sit}=hinge(pitch,torso,length);
    const axis=Y.clone().cross(facing).applyQuaternion(rot(hips.parent).invert()).normalize();
    hips.quaternion.copy(upright).premultiply(new Quaternion().setFromAxisAngle(axis,pitch*0.8));
    shift.addScaledVector(facing,-sit);
    // 屈膝时髋部向后，腿长决定最大后坐距离。二阶响应保留换脚时的速度。
    shift.addScaledVector(facing,-Math.min(length*0.05,drop*0.16));
    const rate=24, decay=Math.exp(-rate*dt);
    const d=bias.clone().sub(shift), k=velocity.clone().addScaledVector(d,rate);
    bias.copy(shift).addScaledVector(d.addScaledVector(k,dt),decay);
    velocity.addScaledVector(k,-rate*dt).multiplyScalar(decay);
    if (!pitch && !drop && !step && !offset.lengthSq() && !yaw && !shift.lengthSq() && bias.lengthSq()<1e-10 &&
        velocity.lengthSq()<1e-7 && legs.every(l=>l.anchor.distanceToSquared(l.home)<1e-10)) {
      restoreLegs();
      return;
    }
    hips.position.copy(pelvis).add(bias.clone().applyQuaternion(rot(hips.parent).invert()).divideScalar(scale));
    // 膝盖余量随动作逐渐出现，避免起步和静止之间突然蹲下几毫米。
    const flex=0.003*MathUtils.smoothstep(drop+bias.length()+offset.length()+Math.abs(yaw)*0.05,0,0.025);
    let lower=drop, deepest=Infinity;
    // 膝关节也有折叠极限。深蹲换脚时以实际脚锚约束髋高，防止 IK 反推脚底离地。
    const kneeLimit=143;
    for (const l of legs) {
      const v=pos(l.thigh).sub(l.anchor);
      const available=Math.sqrt(Math.max(0,(l.a+l.b)**2-v.x*v.x-v.z*v.z));
      lower=Math.max(lower,v.y-available+flex);
      const folded=l.a*l.a+l.b*l.b+2*l.a*l.b*Math.cos(kneeLimit*Math.PI/180);
      const minHeight=Math.sqrt(Math.max(0,folded-v.x*v.x-v.z*v.z));
      deepest=Math.min(deepest,v.y-minHeight);
    }
    // 负载屈膝叠加在当前支撑姿态上，仍受膝角和脚锚限制。
    lower+=length*response*(effort?.compression??0);
    hips.position.y-=Math.min(lower,deepest)/scale;
    for (const l of legs) {
      const origin=pos(l.thigh);
      const toe=turn(l.yaw);
      const knee=facing.clone().lerp(front.clone().applyQuaternion(toe),0.42);
      const outward=MathUtils.smoothstep(pitch,0.68,1.29)*MathUtils.smoothstep(drop/length,0.23,0.61);
      knee.addScaledVector(lateral,(l===legs[0]?-1:1)*0.09*outward);
      const pose=solveElbow(origin,l.anchor,l.a,l.b,knee,lateral,0,kneeLimit);
      if (!pose) continue;
      align(l.thigh,l.shin,pose.elbow.clone().sub(origin));
      align(l.shin,l.foot,pose.wrist.clone().sub(pose.elbow));
      l.foot.quaternion.copy(rot(l.foot.parent).invert()).multiply(toe).multiply(l.orientation);
    }
  }

  // 先写入当帧上身动作，再平衡躯干，最后让手臂按新的肩位求解。
  function apply(dt,gestures) {
    if (!supported) return;
    if (!managed && !rig.playerControlled && neck) {
      const job=rig.reach?.active ? rig.reach.state : null;
      const shift=new Vector3();
      let plan;
      if (job && job.phase!=='return' && job.style!=='fixed' && !job.tracking) {
        const arm=rig.arms[job.side];
        const delta=horizontal(job.target.clone().sub(arm.shoulder).sub(home));
        // 目标超出原地手臂范围时保留侧向支撑，把主动接近留给允许迈步的追踪任务。
        const ratio=delta.length()/arm.length;
        const down=arm.shoulder.y+home.y-job.target.y;
        // 胸前保护区内只让手腕避让，不能把躯干也向目标送过去。
        if(down>0.20*arm.length && delta.dot(front)>0.28*arm.length) {
          plan=distributeReach({torso,leg:length,wrists:[{length:arm.length,down,
            forward:delta.dot(front),side:delta.dot(right)}]});
        }
        const effort=MathUtils.smoothstep(ratio,0.38,1);
        const forward=1-MathUtils.smoothstep(ratio,0.8,1.04);
        shift.addScaledVector(delta.normalize(),length*0.025*effort*forward*job.drive.brace);
        shift.addScaledVector(right,(job.side==='right'?1:-1)*length*0.015*effort*job.drive.brace);
      } else if (!job && (gestures.leftUpperArm || gestures.rightUpperArm || gestures.spine)) {
        // 用当前上身骨骼相对中立位的偏移估算负载，手臂和躯干的反向配重分开计算。
        const center=horizontal(pos(neck).sub(pos(hips))).sub(neutral);
        shift.addScaledVector(center,-0.26);
        for (const [side,sign] of [['left',-1],['right',1]]) {
          const arm=rig.arms[side], hand=bone(side+'Hand');
          if (!arm || !hand || !gestures[side+'UpperArm']) continue;
          const lift=MathUtils.smoothstep(pos(hand).y-arm.shoulder.y,-arm.length,0);
          shift.addScaledVector(right,-sign*length*0.018*lift);
        }
      }
      if(plan || pitch || drop || request.z || request.y || !aligned)
        turnAndBend(0,plan?.drop ?? 0,dt,0.68,plan?.pitch);
      if (shift.lengthSq() || bias.lengthSq() || drop || pitch) solveLegs(front,right,shift.clampLength(0,length*0.04),dt);
    }
    if (!spine || (!bias.lengthSq() && !pitch)) return;
    const facing=front.clone().applyQuaternion(root.quaternion.clone().multiply(base.clone().invert()));
    const balance=bias.clone().addScaledVector(facing,hinge(pitch,torso,length).sit);
    if (pitch) {
      // 髋部先转，脊柱补足剩余角度。头部和空闲手臂部分反向旋转，避免随躯干僵硬前摆。
      const axis=Y.clone().cross(facing).normalize();
      const tilt=(node,k)=>{
        if(!node)return;
        const local=axis.clone().applyQuaternion(rot(node.parent).invert());
        node.quaternion.premultiply(new Quaternion().setFromAxisAngle(local,k*pitch));
      };
      tilt(spine,0.20);
      if (frame.bones.neck) tilt(frame.bones.neck.node,-0.42-0.16*MathUtils.smoothstep(pitch,0.65,1.28));
      for (const side of ['left','right']) {
        const name=side+'UpperArm';
        if(!gestures[name] && !gestures[side+'LowerArm'] &&
          (!rig.reach?.active || !['move','hold','return'].includes(rig.reach.stateFor(side)?.phase))){
          tilt(frame.bones[name]?.node,-0.70);
          if(!rig.playerControlled) supportArm(bone,side,facing,pitch,drop,length);
        }
      }
    }
    // 抵消骨盆侧移的一部分，给眼睛和双手留下稳定的参照；不覆盖呼吸及主动转体。
    const axis=Y.clone().cross(balance).applyQuaternion(rot(spine.parent).invert());
    const amount=Math.asin(Math.min(0.2,balance.length()/lever*(managed ? 1 : 0.25)));
    spine.quaternion.premultiply(new Quaternion().setFromAxisAngle(axis.normalize(),-amount));
  }
  return { update,walkTo,bend,apply,reset,supported:!!supported,home,front,right,
    get aligned() { return aligned; },
    get settled() { return !supported || (!step && !pitch && !drop && !yaw && !offset.lengthSq() && !bias.lengthSq() &&
      legs.every(l=>l.anchor.distanceToSquared(l.home)<1e-10 && Math.abs(l.yaw)<0.001)); },
    get state() { return { yaw,drop,pitch,travel:offset.length(),stepping:!!step,
      support:step ? (step.i===0 ? 'right':'left') : 'both', shift:bias.length() }; } };
}
