import { compileBasePose } from '../compile/compile.js';

const rest = compileBasePose();
const elbowOrder = { forward: 0, bend: 1, right: 2 };
const aimAxes = ['elev', 'azim', 'twist'];
const clamp = (x, bound) => Math.max(-bound, Math.min(bound, x));

// 把同一关节的多条曲线换算成相对站姿的偏移。前臂同轴的竖起、挥动要相加，
// 两个动作争用上臂时则混合目标，不能把两次举手的仰角相加。
function offsets(bone, curves, base) {
  const out = {};
  let aimWeight = 0, bendWeight = 0;
  for (const c of curves) {
    if (c.aim) {
      aimWeight += c.w;
      for (const key of aimAxes) {
        out[key] = (out[key] ?? 0) + (c.aim[key] - base.aim[key]) * c.w * c.amp;
      }
    } else {
      if (c.axis === 'bend') bendWeight += c.w;
      out[c.axis] = (out[c.axis] ?? 0) + (c.deg - (base[c.axis] ?? 0)) * c.w;
    }
  }
  if (aimWeight > 1) for (const key of aimAxes) out[key] /= aimWeight;
  if (bendWeight > 1) out.bend /= bendWeight;
  if (out.bend != null) out.bend = clamp(out.bend + base.bend, 140) - base.bend;
  if (out.forward != null) out.forward = clamp(out.forward, bone.endsWith('LowerArm') ? 140 : 25);
  // T 姿态的前臂长轴与人物左右轴平行。只给前臂留出旋转掌心的行程。
  if (out.right != null) out.right = clamp(out.right, bone.endsWith('LowerArm') ? 135 : 26);
  if (out.up != null) out.up = clamp(out.up, 32);
  return out;
}

// 带速度和加速度上限的临界阻尼。保存关节位置和速度，晚到的计划也从当前姿态接手。
// 限速仅针对手势层，呼吸、视线仍由 rig 独立叠加。
export function createMotionFilter() {
  const state = new Map();
  function step(bones, dt) {
    const frame = {};
    // 一帧拆成小步，低帧率也能先刹车再转向。长时间挂起后只需收敛到当前目标。
    const span = Math.min(1, Math.max(0, dt));
    const steps = Math.max(1, Math.ceil(span*240));
    const h = span/steps;
    for (const bone of new Set([...state.keys(), ...Object.keys(bones)])) {
      const base = {};
      for (const c of rest[bone] ?? []) base[c.aim ? 'aim' : c.axis] = c.aim ?? c.deg;
      const goal = offsets(bone, bones[bone] ?? [], base);
      const joints = state.get(bone) ?? {};
      const result = [];
      const aim = base.aim && { ...base.aim };
      const arm = bone.endsWith('Arm');
      const secondary = bone.endsWith('Hand') || bone.endsWith('Shoulder');
      const omega = arm ? 36 : bone.endsWith('Hand') ? 32 : 44;
      const decay = Math.exp(-omega * h);
      for (const axis of new Set([...Object.keys(goal), ...Object.keys(joints)])) {
        const { x, v } = joints[axis] ?? { x: 0, v: 0 };
        const target = goal[axis] ?? 0;
        const speed = arm ? 520 : 230;
        const acceleration = arm ? 6400 : 3600;
        // 只在松开手势后降低腕和肩的阻尼，让残留速度带出少量回摆。
        // 主动作、手指和正在维持的姿势仍按原目标跟随。
        const loose = secondary && !target;
        const damping = loose ? 0.78 : 1;
        const frequency = loose ? omega*Math.sqrt(1-damping*damping) : 0;
        const envelope = loose ? Math.exp(-damping*omega*h) : decay;
        const speedGain = loose ? envelope*Math.sin(frequency*h)/frequency : h*decay;
        const keep = loose ? envelope*Math.cos(frequency*h) : decay;
        // 按临界阻尼计算下一步想达到的速度，再限制单位时间能改变的速度。
        // 用实际首末速度积分，避免存下的速度与真正移动的角度不一致。
        let next = x, velocity = v;
        for (let i=0; i<steps; i++) {
          const k = damping*velocity + omega*(next-target);
          const wanted = clamp(keep*velocity-omega*k*speedGain, speed);
          const dv = clamp(wanted-velocity, acceleration*h);
          next += (velocity + dv*0.5)*h;
          velocity += dv;
        }
        if (!target && Math.abs(next) < 0.01 && Math.abs(velocity) < 0.5) {
          delete joints[axis];
          continue;
        }
        joints[axis] = { x: next, v: velocity };
        if (aim && aimAxes.includes(axis)) aim[axis] += next;
        else result.push({ axis, deg: (base[axis] ?? 0) + next, w: 1 });
      }
      if (Object.keys(joints).length) {
        state.set(bone, joints);
        if (aim) result.push({ aim, amp: 1, w: 1 });
        // 跨计划时旧轴可能先进入状态表。保持肘部先定方向、再弯曲、最后翻掌。
        if (bone.endsWith('LowerArm')) {
          result.sort((a, b) => (elbowOrder[a.axis] ?? 3) - (elbowOrder[b.axis] ?? 3));
        }
        frame[bone] = result;
      } else state.delete(bone);
    }
    return frame;
  }
  return { step, reset: () => state.clear(), get active() { return state.size > 0; } };
}
