import { Quaternion, Vector3, MathUtils } from 'three';

import { createElbowGuide } from './posture.js';
import { sequence, approachArc } from './reachSequence.js';
import { neutralMotor } from './motor.js';
import { createCoordination } from './reachCoordination.js';

const vec = () => new Vector3();
const quat = () => new Quaternion();
const pos = node => node.getWorldPosition(vec());
const projected = (v, axis) => v.clone().addScaledVector(axis, -v.dot(axis));
const usable = v => v?.lengthSq() > 1e-10 && Number.isFinite(v.lengthSq());

// 肩固定，腕为目标。保留少量屈肘余量，防止伸直时肘平面消失。
// 三角形的高指向角色的下外侧。超限时只调整目标距离，不改变骨长。
export function solveElbow(shoulder, target, a, b, pole, fallback, minBend = 10, maxBend = 138) {
  const dir = target.clone().sub(shoulder);
  const distance = dir.length();
  if (!Number.isFinite(distance + a + b) || Math.min(a, b) < 1e-5) return null;
  if (distance < 1e-6) dir.copy(fallback);
  if (!usable(dir)) return null;
  dir.normalize();
  let outward = projected(pole, dir);
  if (!usable(outward)) outward = projected(fallback, dir);
  if (!usable(outward)) outward = projected(Math.abs(dir.y) < 0.9 ? vec().set(0, 1, 0) : vec().set(1, 0, 0), dir);
  const span = bend => Math.sqrt(a * a + b * b + 2 * a * b * Math.cos(bend * Math.PI / 180));
  const d = MathUtils.clamp(distance, span(maxBend), span(minBend));
  const x = (a * a + d * d - b * b) / (2 * d);
  const height = Math.sqrt(Math.max(0, a * a - x * x));
  const elbow = shoulder.clone().addScaledVector(dir, x).addScaledVector(outward.normalize(), height);
  const wrist = shoulder.clone().addScaledVector(dir, d);
  return { elbow, wrist, limited: Math.abs(d - distance) > 1e-6 };
}

// 从真实骨骼读长度，将世界空间求出的两条方向还原成局部四元数。
// 只旋转规范骨，不改节点位置或缩放。前臂随上臂转动，不能再叠一次父旋转。
function solvePose(chain, target, pole, axes, guide, job, length, dt) {
  const { upper, lower, hand, hinge } = chain;
  const shoulder = pos(upper), elbow = pos(lower);
  const result = solveElbow(shoulder, target, shoulder.distanceTo(elbow),
    elbow.distanceTo(pos(hand)), pole, axes.forward);
  if (!result) return null;
  guide(job,shoulder,result,length,axes,dt);
  const inv = upper.parent.getWorldQuaternion(quat()).invert();
  const u = result.elbow.clone().sub(shoulder).normalize().applyQuaternion(inv);
  const v = result.wrist.clone().sub(result.elbow).normalize().applyQuaternion(inv);
  const normal = vec().crossVectors(u, v).normalize();
  const swing = quat().setFromUnitVectors(lower.position.clone().normalize(), u);
  // 对齐肘的弯曲轴，避免只对准骨段却让整条胳膊拧转。
  const from = projected(hinge.clone().applyQuaternion(swing), u).normalize();
  const twist = Math.atan2(vec().crossVectors(from, normal).dot(u), from.dot(normal));
  const qa = quat().setFromAxisAngle(u, twist).multiply(swing);
  const localForearm = v.applyQuaternion(qa.clone().invert());
  const qb = quat().setFromUnitVectors(hand.position.clone().normalize(), localForearm);
  return { rotations: [qa, qb], limited: result.limited };
}

// 四级平滑器保存中途改向前的运动趋势。末段逐渐交给精确解，停留时补偿呼吸和转体。
const MOVE = 1.05, HOLD = 0.55, RETURN = 0.95;
function follow(stages, goal, dt, progress) {
  const n = Math.max(1, Math.ceil(dt * 120));
  const k = 1 - Math.exp(-13 * dt / n);
  for (let i = 0; i < n; i++) {
    let prev = goal;
    for (const q of stages) { q.slerp(prev, k); prev = q; }
  }
  const out = stages.at(-1).clone().slerp(goal, MathUtils.smoothstep(progress, 0.64, 1));
  if (progress >= 1) for (const q of stages) q.copy(goal);
  return out;
}

// 每条手臂有独立的关节历史和收手时钟，单臂试演仍沿用原来的入口。
export function createArmReach(vrm, frame, profile, motor) {
  const arms = Object.fromEntries(['left','right'].map(side =>
    [side, createArm(vrm, frame, side, profile.handAxes[side], motor)]));
  const both = Object.values(arms);
  let last = 'right';
  const arm = side => Object.hasOwn(arms, side) ? arms[side] : null;
  const command = (method, side, ...args) => {
    if (!arm(side)?.[method](side, ...args)) return false;
    last = side;
    return true;
  };
  return {
    start: (side,...args) => command('start',side,...args),
    track: (side,...args) => command('track',side,...args),
    preset: (side,...args) => arm(side)?.preset(side,...args) ?? null,
    stateFor: side => arm(side)?.state ?? null,
    get state() { return arms[last].state; },
    get expression() { return arms[last].expression ?? both.find(a=>a.active)?.expression; },
    get active() { return both.some(a=>a.active); },
    complete() { for (const a of both) a.complete(); },
    cancel(handoff) { for (const a of both) a.cancel(handoff); },
    reset() { for (const a of both) a.reset(); },
    apply(dt,restHands,gestures) { for (const a of both) a.apply(dt,restHands,gestures); },
    measure() { for (const a of both) a.measure(); },
  };
}

function createArm(vrm, frame, armSide, axes, motor) {
  const root = vrm.scene;
  const rootInv = root.getWorldQuaternion(quat()).invert();
  const local = Object.fromEntries(['forward', 'up', 'right'].map(k => [k, frame[k].clone().applyQuaternion(rootInv)]));
  const axis = key => local[key].clone().applyQuaternion(root.getWorldQuaternion(quat()));
  const guide=createElbowGuide(vrm,armSide);
  const helper = createCoordination(vrm, armSide, axes);
  let job = null, last = null, relaxed = 0;
  function chainFor(side) {
    if (side !== 'left' && side !== 'right') return null;
    const upper = frame.bones[side + 'UpperArm']?.node;
    const lower = frame.bones[side + 'LowerArm']?.node;
    const hand = frame.bones[side + 'Hand']?.node;
    const hinge = frame.bones[side + 'LowerArm']?.axes.bend;
    if (!upper || !lower || !hand || !usable(hinge) || !usable(lower.position) || !usable(hand.position)
      || lower.parent !== upper || hand.parent !== lower) return null;
    return { upper, lower, hand, hinge, raw: vrm.humanoid.getRawBoneNode(side + 'Hand') ?? hand };
  }
  const chain = chainFor(armSide);
  function preset(side, forwardCm, outCm = 0, heightCm = 0) {
    if (!chain) return null;
    const origin = job?.side === side ? job.origin.clone() : pos(chain.upper);
    return origin.addScaledVector(axis('forward'), forwardCm / 100).addScaledVector(axis('up'), heightCm / 100)
      .addScaledVector(axis('right'), (side === 'left' ? -1 : 1) * outCm / 100);
  }
  function start(side, target, style = 'natural', profile) {
    if (!['natural', 'up', 'down', 'fixed'].includes(style)) return false;
    if (!target?.isVector3 || !target.toArray().every(Number.isFinite) || (job && side !== job.side)) return false;
    if (!chain) return false;
    const filters = job?.filters ?? [chain.upper, chain.lower, chain.hand].map(node =>
      Array.from({ length: 4 }, () => node.quaternion.clone()));
    const origin = job?.origin ?? pos(chain.upper);
    const coordination = job?.coordination ?? { lift: 0, velocity: 0, curl: relaxed };
    const drive = style === 'fixed' ? neutralMotor : profile ?? motor?.snapshot() ?? neutralMotor;
    const initial = !job && drive.withdraw > 0 ? filters.map(group => group.at(-1).clone()) : null;
    if (job?.drawn) job.drawn.forEach((q,i)=>filters[i].forEach(stage=>stage.copy(q)));
    job = { swivel:job?.swivel, sequenced:!!motor && style!=='fixed', drive, initial, chain, side, style, origin, coordination, prepare:!job, target: target.clone(), filters, time: 0, phase: 'move',
      limited: false, outcome: null, error: null, maxError: null };
    return true;
  }
  // 连续追踪只替换空间目标，保留同一次起手和关节历史。停留不计时结束。
  function track(side, target, style = 'natural', grip = 0, contact = null, profile) {
    if (!target?.isVector3 || !target.toArray().every(Number.isFinite) || !Number.isFinite(grip)) return false;
    if (!job?.tracking || job.phase === 'return' || job.side !== side || job.style !== style) {
      if (!start(side, target, style, profile)) return false;
      job.tracking = true;
    }
    job.target.copy(target);
    job.grip = MathUtils.clamp(grip, 0, 1);
    if (job.contact !== contact) job.limits = null;
    job.contact = contact;
    return true;
  }
  function release(outcome) {
    // 追踪限速期间，内部目标可能领先可见的手。收手从实际回写的旋转出发。
    const actual = job.previous ?? job.drawn;
    if (actual) {
      actual.forEach((q,i)=>job.filters[i].forEach(stage=>stage.copy(q)));
    }
    job.expressionAtRelease=job.phase==='hold'?1:MathUtils.smoothstep(job.time,0,0.46);
    job.phase = 'return';
    job.time = 0;
    job.outcome = outcome;
  }
  function cancel(handoff = false) {
    if (!job) return;
    if (job.phase !== 'return') release('cancelled');
    // 对话开始后快速让出手臂，普通收手仍按正常节奏完成。
    if (handoff && !job.handoff) {
      job.handoff = true;
      job.time *= 0.24 / RETURN;
    }
  }
  function snapshot() {
    if (!job) return last;
    const { side, target, phase, limited, outcome, error, maxError } = job;
    return { side, drive:job.drive, tracking: !!job.tracking, style: job.style, protected: job.protected, target: target.clone(), wrist: job.wrist?.clone(), phase, limited, outcome, error, maxError };
  }
  function apply(dt,restHands,gestures) {
    if (!job) {
      if(!motor)return;
      const goal=restHands?.[armSide];
      if(goal!=null && !gestures?.[armSide+'Hand'] && !gestures?.[armSide+'UpperArm']){
        relaxed+=(goal-relaxed)*(1-Math.exp(-dt*6));
        helper.relax(relaxed);
      }else if(relaxed){
        helper.restore();relaxed=0;
      }
      return;
    }
    relaxed=0;
    const j = job;
    const {drive} = j;
    const rate = j.handoff || j.outcome === 'cancelled' ? 1 :
      j.phase === 'move' ? drive.reach : j.phase === 'return' ? drive.recover : 1 / drive.dwell;
    const step = dt * rate;
    j.time += step;
    if (j.phase === 'move' && j.time + 1e-9 >= MOVE) {
      j.phase = 'hold';
      j.time = 0;
    }
    const { upper, lower, hand } = j.chain;
    const progress = j.phase === 'hold' ? 1 : j.time / (j.phase === 'return' ? (j.handoff ? 0.24 : RETURN) : MOVE);
    const axes = { up: axis('up'), right: axis('right'), forward: axis('forward') };
    const timing=sequence(j,progress);
    const target = helper.prepare(j, axes, step, progress,timing);
    // 首次接近才回探，握持、换点和撤回都不能重新触发。
    const draw = j.initial && j.phase === 'move' ? drive.withdraw * 0.39 *
      MathUtils.smootherstep(progress,0.425,0.59) * (1-MathUtils.smootherstep(progress,0.615,0.89)) : 0;
    j.drawn = draw ? [] : null;
    let goals = [upper.quaternion.clone(), lower.quaternion.clone(), hand.quaternion.clone()];
    if (j.phase !== 'return') {
      j.protected = target !== j.target;
      const outward = j.protected ? 1.65 : 0.45 * drive.spread;
      const pole = axes.up.clone().negate().addScaledVector(axes.right, j.side === 'right' ? outward : -outward);
      // 向下取物时肘部向身后让位，给前臂和水平杯把留出转腕空间。
      if (j.contact) pole.addScaledVector(axes.forward,-0.75*MathUtils.smoothstep((pos(upper).y-target.y)/(lower.position.length()+hand.position.length()),0.38,0.95));
      const length=pos(upper).distanceTo(pos(lower))+pos(lower).distanceTo(pos(hand));
      const aim=approachArc(target,axes,j.side,length,drive.spread,j.protected ? 0 : timing.arc);
      const pose = solvePose(j.chain, aim, pole, axes, guide, j, length, dt);
      if (pose) {
        goals = pose.rotations;
        goals.push(helper.orient(j.chain, goals, j.style, axes, aim, j.contact));
        j.limited = j.protected || pose.limited;
      } else release('invalid');
    }
    const settle = j.phase==='return' && !j.handoff && j.style!=='fixed';
    if (settle && !j.releasePose) {
      j.releasePose=j.filters.map((stages,i)=>({
        // 由收手方向决定余摆轴，角度由实际回收速度决定。
        axis: stages.at(-1).clone().invert().multiply(goals[i]),
        peakSpeed:0,
      }));
    }
    for (const [i, bone] of [upper, lower, hand].entries()) {
      const previous=settle ? j.filters[i].at(-1).clone() : null;
      const advance=timing.advance(i);
      const q = follow(j.filters[i], goals[i], step*advance, progress);
      if (draw) j.drawn.push(q.slerp(j.initial[i],draw).clone());
      if (settle && dt>0) {
        const tail=j.releasePose[i];
        tail.peakSpeed=Math.max(tail.peakSpeed,previous.angleTo(q)/dt);
        // 上臂先稳住，肘腕稍后跟上。接触、被打断和强制复位不加余摆。
        const peak=0.69+0.045*i;
        const weight=MathUtils.smootherstep(progress,peak-0.33,peak) *
          (1-MathUtils.smootherstep(progress,peak,1));
        const angle=Math.min(0.028+i*0.006,tail.peakSpeed*0.007)*weight*(j.outcome==='cancelled' ? 1 : drive.tail);
        q.multiply(quat().rotateTowards(tail.axis,angle));
      }
      // 快速拖拽及屈肘极限处限制关节角速度，按实际姿态判定是否到达。
      if (j.tracking && j.phase !== 'return') {
        j.previous ??= [upper, lower, hand].map(b => b.quaternion.clone());
        bone.quaternion.copy(j.previous[i].rotateTowards(q, dt * 7.5));
      } else bone.quaternion.copy(q);
    }
    if (j.phase === 'return' && progress >= 1) {
      helper.restore();
      last = { ...snapshot(), phase: 'done' };
      job = null;
    }
  }
  // 在 VRM 回写后读取蒙皮实际使用的腕骨。只统计停留窗口，不把收手误算成脱靶。
  function measure() {
    if (!job || job.phase === 'return') return;
    job.wrist = pos(job.chain.raw);
    job.error = job.wrist.distanceTo(job.target);
    if (job.tracking || job.phase !== 'hold') return;
    job.maxError = Math.max(job.maxError ?? 0, job.error);
    job.hitLimit ||= job.limited;
    job.avoided ||= job.protected;
    if (job.time + 1e-9 >= HOLD) {
      release(job.avoided ? 'protected' : job.hitLimit ? 'limited' : job.maxError <= 0.02 ? 'reached' : 'missed');
    }
  }
  function complete() { if (job && job.phase!=='return') release('completed'); }
  return { start, track, preset, cancel, complete, apply, measure, get active() { return !!job; },
    get expression(){
      if(!job?.sequenced)return null;
      const amount=job.phase==='return'?job.expressionAtRelease*(1-MathUtils.smoothstep(job.time,0,job.handoff?0.24:0.70)):
        job.phase==='hold'?1:MathUtils.smoothstep(job.time,0,0.46);
      return {drive:job.drive,amount,side:job.side};
    },
    get state() { return snapshot(); }, reset() { if (job || relaxed) helper.restore(); relaxed=0; job = last = null; } };
}
