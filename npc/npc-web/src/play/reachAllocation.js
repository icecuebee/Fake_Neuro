import { MathUtils } from 'three';

const {clamp, smoothstep} = MathUtils;

// 以髋部为转轴，脊柱分担一小部分弯曲。返回肩关节在矢状面内的预测位移。
// 后坐为前倾留出配重，避免直接把整个人推到脚尖以外。
export function hinge(pitch, torso, leg) {
  const arc = torso * Math.sin(pitch);
  const sit = Math.min(0.19 * leg, 0.43 * arc);
  return {sit, advance:arc - sit, lower:torso * (1 - Math.cos(pitch))};
}

// 先按低位程度估计舒适的前倾，再把肩到腕的高差分给手臂和腿。
// 每只手提供一个可达球，侧向和纵深占用的臂长不能再用于垂直方向。
export function distributeReach({wrists, torso, leg, mobile, paired = false}) {
  const depth = Math.max(...wrists.map(w=>w.down / w.length));
  const room = Math.min(...wrists.map(w=>w.forward / w.length));
  const low = smoothstep(depth, 0.20, 1.35);
  const deep = smoothstep(depth, 1.25, 2.85);
  const clearance = smoothstep(room, 0.08, 0.55);
  const pitch = torso > 0 ? clearance * (paired ? 0.23 * low :
    (0.64 * low + 0.74 * deep)) : 0;
  const {advance,lower} = hinge(pitch,torso,leg);
  let drop=0;
  for (const w of wrists) {
    const horizontal = Math.hypot(w.side, w.forward-advance);
    const vertical = Math.sqrt(Math.max(0,(0.94*w.length)**2-horizontal**2));
    // 需要迈步时允许继续接近。固定站位时由膝盖补足手臂纵深占用的余量。
    const comfortable=w.length*(0.68 + 0.13*deep);
    const use = Math.min(comfortable, mobile ? Math.max(0.50*w.length,vertical) : vertical);
    drop=Math.max(drop,w.down-lower-use);
  }
  return {pitch,advance,lower,drop:clamp(drop,0,leg*0.72)};
}
