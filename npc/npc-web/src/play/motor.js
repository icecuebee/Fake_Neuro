import { traits } from '../compile/mind.js';
import { MIND_NAMES } from '../plan/mind.js';

// 只调制表演。几何目标、物品归属、关节限速以及安全撤回仍由各自的控制器决定。
export function motorProfile(mind, t = 0) {
  const { energy:e, tension:s, hesitation:h, openness:o, fatigue:f } =
    traits(mind ?? {state:'calm',intensity:0}, t);
  return Object.freeze({
    reach: 1 + 0.26*e - 0.10*s - 0.11*h,
    carry: 1 + 0.23*e - 0.10*s - 0.07*h,
    recover: 1 + 0.14*e + 0.10*s - 0.11*f,
    dwell: 1 - 0.14*e + 0.26*h,
    delay: 0.14*s + 0.05*f,
    withdraw: h*h,
    // 肩颈与空闲手使用连续特征，同一心态强度可以从 0 平滑过渡。
    liftShoulder: 0.33*s+0.10*e-0.14*f,
    chin: (5*e-7*f-5*s)||0,
    caution: Math.max(0,-o)*s,
    guard: s*(1-0.42*h),
    expand: Math.max(0,e)*Math.max(0,o),
    weary: f,
    spread: 1 + 0.50*o - 0.19*s,
    brace: 1 + 0.44*f + 0.16*o - 0.12*s,
    curl: 10*s - 4*f,
    tail: 1 + 0.58*e - 0.58*s + 0.30*f,
  });
}
export const neutralMotor = motorProfile();

// 仅在开始任务时取样。对白中断时保留打断那一刻的心态，不能提前读到未来的转折。
export function createMotor() {
  let spoken = null, time = 0, override = null;
  return {
    observe(mind, seconds) { spoken = mind; time = seconds; },
    reset() { spoken = null; time = 0; },
    preview(state, intensity) {
      override = Object.hasOwn(MIND_NAMES,state) && Number.isFinite(intensity)
        ? {state, intensity:Math.max(0,Math.min(1,intensity))} : null;
    },
    get mood() {
      const m = override ?? spoken;
      if (!m) return null;
      return { state: !override && m.to && time >= m.pivotSec ? m.to : m.state,
        intensity:m.intensity, source:override ? 'preview' : 'dialogue' };
    },
    snapshot() { return override ? motorProfile(override) : motorProfile(spoken,time); },
  };
}
