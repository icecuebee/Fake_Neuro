import { MathUtils } from 'three';

const ease = MathUtils.smootherstep;

// 时间均为动作本身的进度。只在首次接近和自然收手时错峰。
// 改向、连续持握、玩家输入及交给对白的紧急撤回直接沿用原来的跟随器。
export function sequence(j, progress) {
  const moving = j.phase === 'move';
  const taking = j.sequenced && j.prepare && moving && !j.grip;
  const releasing = j.sequenced && j.phase === 'return' && !j.handoff && j.outcome!=='cancelled';
  const envelope = taking ? ease(progress,0.035,0.26)*(1-ease(progress,0.26,0.65)) : 0;
  return {
    arc:envelope,
    taking, releasing,
    // 用手势自身的时钟推进局部关节，避免在低帧率下一次跨过整段准备动作。
    advance(i) {
      const delay = j.prepare && moving ? j.drive.delay : 0;
      if (taking) {
        const start = [0.035,0.096,0.17][i] + delay*0.5;
        return ease(progress,start,start+0.12+delay*0.5);
      }
      if (releasing) return ease(progress,0.025*i,0.075+0.025*i);
      return (j.prepare && moving && !j.tracking && j.style!=='fixed') || delay
        ? ease(progress,delay*0.5,0.12+delay) : 1;
    },
  };
}

// 只给未接触的手一个外侧绕行点，避免穿过杯沿或另一只手。
// 求解器仍以真实目标验收，停留前偏移已归零。
export function approachArc(goal, axes, side, arm, openness, weight) {
  if (!weight) return goal;
  const radius = arm * weight;
  return goal.clone()
    .addScaledVector(axes.right,(side==='right'?1:-1)*0.20*openness*radius)
    .addScaledVector(axes.up,0.16*radius)
    .addScaledVector(axes.forward,-0.16*radius);
}

// 横移时手和物体共用一条轨迹。以身体方向为内侧，往上留出桌面净空。
// 小个子举到肩上时主要向内绕，避免继续抬高超过臂长。
export function carryArc(goal, source, dest, load, headroom) {
  const dx=dest.x-source.x, dz=dest.z-source.z;
  const length=Math.hypot(dx,dz);
  if (length<0.001) return goal;
  const u=MathUtils.clamp(((goal.x-source.x)*dx+(goal.z-source.z)*dz)/(length*length),0,1);
  const lift=MathUtils.clamp(headroom/0.12,0,1);
  const arc=4*u*(1-u)*Math.min(length*0.085,0.038)*(1-0.27*load);
  const inward=arc*(1-0.48*lift)*Math.sign(dx);
  goal.x+=dz/length*inward;
  goal.z-=dx/length*inward;
  goal.y+=arc*0.84*lift;
  return goal;
}
