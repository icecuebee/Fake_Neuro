import { MathUtils, Quaternion, Vector3 } from 'three';

import { fingerLimits } from './fingerFit.js';

const vec = () => new Vector3();
const quat = () => new Quaternion();
const rad = Math.PI / 180;
const pos = n => n.getWorldPosition(vec());
const rotation = n => n.getWorldQuaternion(quat());
const plane = (v, axis) => v.clone().addScaledVector(axis, -v.dot(axis)).normalize();
const valid = v => v.lengthSq() > 1e-9;
const modulate = (x, a, b) => MathUtils.smoothstep(x, a, b);

// 以躯干中轴为中心，给手腕预留空间。只约束前方伸手，不能替代网格碰撞。
// 目标保持原值，另算较靠前的安全点，避免把避让误报为触及。
export function protectTorso(target, hips, neck, forward, radius) {
  const spine = neck.clone().sub(hips);
  const length = spine.length();
  if (length < 1e-5 || !(radius > 0)) return target;
  spine.normalize();
  const front = plane(forward, spine);
  if (!valid(front)) return target;
  const delta = target.clone().sub(hips);
  const height = delta.dot(spine);
  const rel = delta.addScaledVector(spine, -MathUtils.clamp(height, 0, length));
  const depth = rel.dot(front);
  const lateralSq = Math.max(0, rel.lengthSq() - depth * depth);
  if (lateralSq >= radius * radius) return target;
  const safe = Math.sqrt(radius * radius - lateralSq);
  return depth >= safe ? target : target.clone().addScaledVector(front, safe - depth);
}

function handGeometry(bone, axes) {
  if (!axes || !valid(axes.palm)) return null;
  const {along, palm} = axes;
  const fingers = [],digits=[];
  for (const [name, amount] of [['Index', 0.58], ['Middle', 0.78], ['Ring', 1], ['Little', 1.17]]) {
    const nodes = ['Proximal', 'Intermediate', 'Distal'].map(j => bone(name + j));
    const digit=[];
    nodes.forEach((node, i) => {
      if (!node) return;
      const dir = nodes[i + 1]?.position ?? nodes[2]?.position ?? along;
      const axis = vec().crossVectors(dir, palm).normalize();
      if (valid(axis)) digit.push({ node, axis, rest: node.quaternion.clone(), factor: amount * [1, 1.15, 0.56][i] });
    });
    digits.push(digit);fingers.push(...digit);
  }
  const thumb = bone('ThumbProximal'), tip = bone('ThumbDistal');
  if (thumb && tip) {
    const axis = vec().crossVectors(tip.position, palm).normalize();
    if (valid(axis)) fingers.push({ node: thumb, axis, rest: thumb.quaternion.clone(), factor: 0.44 });
  }
  const wrist=bone('Hand'), middle=bone('MiddleProximal');
  const span=middle ? pos(wrist).distanceTo(pos(middle)) : 0;
  return { along,palm,fingers,digits,span,scale:wrist.getWorldScale(vec()).x };
}

export function createCoordination(vrm, side, axes) {
  const sign = side === 'right' ? 1 : -1;
  const get = name => vrm.humanoid.getNormalizedBoneNode(name);
  const bone = name => get(side + name);
  const shoulder = bone('Shoulder'), upper = bone('UpperArm');
  const hips = get('hips'), neck = get('neck');
  const hand = handGeometry(bone, axes);

  function restore() {
    for (const { node, rest } of hand?.fingers ?? []) node.quaternion.copy(rest);
  }

  // 先前送锁骨，再用更新后的肩关节重新求解。偏移叠加在本帧呼吸姿态上。
  function prepare(j, axes, dt, progress,timing) {
    const { up, forward } = axes;
    const { chain, phase, style, target } = j;
    const active = phase !== 'return' && style !== 'fixed';
    const origin = pos(upper);
    const length = origin.distanceTo(pos(chain.lower)) + pos(chain.lower).distanceTo(pos(chain.hand));
    let amount = active ? 0.15 + 0.85 * modulate(origin.distanceTo(target) / length, 0.48, 1.03) : 0;
    // 从静止伸手时，肩先轻收再前送。持续追踪与中途换目标不重复蓄力。
    if (active && j.prepare && (!j.tracking || timing.taking) && phase==='move' && progress<0.22) {
      const coil=Math.sin(Math.PI*Math.min(1,progress/0.16));
      amount*=MathUtils.smootherstep(progress,0.08,0.22)-0.38*coil*coil;
    }
    const lowering=j.contact ? modulate((origin.y-target.y)/length,0.30,0.95) : 0;
    const state = j.coordination;
    // 二阶临界阻尼，目标切换时保留肩部速度。
    const rate = j.handoff ? 29 : 13;
    const e = Math.exp(-rate * dt), dx = state.lift - amount;
    const dv = state.velocity + rate * dx;
    state.lift = amount + (dx + dv * dt) * e;
    state.velocity = (state.velocity - rate * dv * dt) * e;
    const finish = modulate(progress, 0.66, 1);
    const weight = MathUtils.lerp(state.lift, amount, finish);
    if (shoulder && upper.parent === shoulder && Math.abs(weight) > 1e-8) {
      const local = rotation(shoulder.parent).invert();
      const direction = origin.clone().sub(pos(shoulder)).normalize().applyQuaternion(local);
      // 锁骨先承压，抬高手臂时减小偏移，腕骨仍由抓点反解。
      const force=active ? (j.contact?.pressure??0)*(1-modulate((target.y-origin.y)/length,0,0.45)) : 0;
      const goal = direction.clone().addScaledVector(forward.clone().applyQuaternion(local), 0.34 * weight+0.08*force)
        .addScaledVector(up.clone().applyQuaternion(local), (0.15-0.31*lowering) * weight-0.17*force+
          (j.drive.liftShoulder??0)*weight*(1-modulate(origin.distanceTo(target)/length,0.72,0.96))).normalize();
      shoulder.quaternion.premultiply(quat().setFromUnitVectors(direction, goal));
    }
    // 起手稍收指，到位时展开。各指弯曲幅度依次增加。
    const open = (j.contact ? 2 : style === 'up' ? 6 : style === 'down' ? 3 : 12) + (49 + j.drive.curl) * (j.grip ?? 0);
    // 先放松手指，接近前半段自然弯曲，最后展开等待抓握信号。
    const ready=timing.taking ? MathUtils.smootherstep(progress,0.20,0.40) *
      (1-MathUtils.smootherstep(progress,0.42,0.74)) : Math.sin(Math.PI * progress);
    const unfold=timing.taking ? MathUtils.smootherstep(progress,0.15,0.38) : 1;
    const curl = active ? open*unfold + (phase === 'move' ? (11 + j.drive.curl) * ready : 0) : 0;
    state.curl = MathUtils.lerp(state.curl, curl, 1 - Math.exp(-dt * 10));
    const bend = MathUtils.lerp(state.curl, curl, finish) * rad;
    if(hand?.span && j.sequenced && j.contact && !j.limits) j.limits=fingerLimits(hand,j.contact);
    for (const { node, rest, axis, factor } of hand?.fingers ?? []) {
      const limit=j.limits?.get(node) ?? Infinity;
      node.quaternion.copy(rest).premultiply(quat().setFromAxisAngle(axis, Math.min(bend,limit)*factor));
    }
    if (progress >= 1) { state.lift = amount; state.velocity = 0; state.curl = curl; }
    return hips && neck ? protectTorso(target, pos(hips), pos(neck), forward, 0.28 * length) : target;
  }

  // 前臂绕自身长轴翻掌，不会改变手腕位置；腕关节只补少量方向和扭转。
  function orient(chain, rotations, style, axes, target, contact) {
    if (!hand || style === 'fixed') return quat();
    const [qa, qb] = rotations;
    const parent = rotation(upper.parent).multiply(qa);
    const world = parent.clone().multiply(qb);
    const forearm = chain.hand.position.clone().normalize().applyQuaternion(world);
    const reach = target.clone().sub(pos(upper)).normalize();
    if (!valid(reach)) return quat();
    if (contact) {
      // 接触动作给出指尖方向与掌面法线。先求手掌坐标系，再把翻掌分给前臂。
      const aim = contact.along.clone().normalize();
      const normal = plane(contact.normal, aim);
      if (!valid(aim) || !valid(normal)) return quat();
      const swing = quat().setFromUnitVectors(hand.along, aim);
      const from = hand.palm.clone().applyQuaternion(swing);
      const twist = Math.atan2(vec().crossVectors(from,normal).dot(aim), from.dot(normal));
      const desired = quat().setFromAxisAngle(aim,twist).multiply(swing);
      const delta = world.clone().invert().multiply(desired);
      const axis = chain.hand.position.clone().normalize();
      if (delta.w < 0) delta.set(-delta.x,-delta.y,-delta.z,-delta.w);
      const turn = 2 * Math.atan2(delta.x*axis.x + delta.y*axis.y + delta.z*axis.z,delta.w);
      qb.multiply(quat().setFromAxisAngle(axis,MathUtils.clamp(turn,-110*rad,110*rad)));
      const wrist = world.copy(parent).multiply(qb).invert().multiply(desired);
      return quat().rotateTowards(wrist, 78*rad);
    }
    const aim = forearm.clone();
    const tilt = quat().setFromUnitVectors(forearm, reach);
    aim.applyQuaternion(quat().rotateTowards(tilt, 32 * rad));
    const palm = hand.palm.clone().applyQuaternion(world);
    const desired = style === 'up' ? axes.up : style === 'down' ? axes.up.clone().negate()
      : axes.right.clone().multiplyScalar(-sign).addScaledVector(axes.up, -0.38);
    const from = plane(palm, forearm), to = plane(desired, forearm);
    if (!valid(from) || !valid(to)) return quat();
    const angle = Math.atan2(vec().crossVectors(from, to).dot(forearm), from.dot(to));
    const roll = MathUtils.clamp(angle, -108 * rad, 108 * rad);
    qb.multiply(quat().setFromAxisAngle(chain.hand.position.clone().normalize(), roll));
    world.copy(parent).multiply(qb);
    const local = world.clone().invert();
    const wrist = quat().setFromUnitVectors(hand.along, aim.clone().applyQuaternion(local));
    const now = hand.palm.clone().applyQuaternion(wrist).applyQuaternion(world);
    const normal = plane(desired, aim);
    const extra = Math.atan2(vec().crossVectors(now, normal).dot(aim), now.dot(normal));
    wrist.premultiply(quat().setFromAxisAngle(aim.applyQuaternion(local), MathUtils.clamp(extra, -18 * rad, 18 * rad)));
    return quat().rotateTowards(wrist, 37 * rad);
  }

  function relax(degrees) {
    for(const {node,rest,axis,factor} of hand?.fingers??[])
      node.quaternion.copy(rest).premultiply(quat().setFromAxisAngle(axis,rad*degrees*factor));
  }
  return { prepare, orient, restore, relax };
}
