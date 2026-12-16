/**
 * 「假动作」生成器：没有摄像头、或者想先看看效果时用。
 * 它每秒钟编一帧像模像样的骨骼数据，走的是和真实动捕完全相同的路，
 * 所以用它可以验证「数字 → 中文」这一整条链子。
 */

import type { Gesture, MotionFrame, MotionMetrics } from "@/lib/motion-types";

const G = (v: number, amp = 2) => Math.round((v + (Math.random() - 0.5) * amp) * 10) / 10;

function segment(phase: number): {
  metrics: Partial<MotionMetrics>;
  hipsY: number;
} {
  if (phase < 4) {
    // 挥手打招呼
    const swing = Math.sin(phase * 6) * 12;
    return {
      hipsY: 0,
      metrics: {
        rightArmRaise: G(150 + swing, 4),
        rightElbowBend: G(45, 6),
        rightGesture: "open" as Gesture,
        leftArmRaise: G(12, 3),
        leftElbowBend: G(15, 4),
        leftGesture: "unknown" as Gesture,
        headYaw: G(10, 3),
        headPitch: G(2, 2),
        smile: 0.65,
        mouthOpen: 0.12,
      },
    };
  }
  if (phase < 8) {
    // 抱着胳膊，扭头看向一边
    return {
      hipsY: 0,
      metrics: {
        rightArmRaise: G(55, 3),
        rightElbowBend: G(105, 5),
        rightGesture: "fist" as Gesture,
        leftArmRaise: G(52, 3),
        leftElbowBend: G(100, 5),
        leftGesture: "fist" as Gesture,
        headYaw: G(-20, 4),
        headPitch: G(6, 2),
        smile: 0.15,
        mouthOpen: 0.06,
      },
    };
  }
  if (phase < 12) {
    // 竖起大拇指，得意地笑
    return {
      hipsY: 0,
      metrics: {
        rightArmRaise: G(115, 4),
        rightElbowBend: G(90, 5),
        rightGesture: "thumb_up" as Gesture,
        leftArmRaise: G(18, 3),
        leftElbowBend: G(20, 4),
        leftGesture: "unknown" as Gesture,
        headYaw: G(-5, 3),
        headPitch: G(-6, 2),
        headRoll: G(8, 3),
        smile: 0.82,
        mouthOpen: 0.2,
      },
    };
  }
  // 蹲下来大笑
  return {
    hipsY: -0.22,
    metrics: {
      rightArmRaise: G(28, 4),
      rightElbowBend: G(70, 6),
      rightGesture: "open" as Gesture,
      leftArmRaise: G(26, 4),
      leftElbowBend: G(68, 6),
      leftGesture: "open" as Gesture,
      headYaw: G(4, 4),
      headPitch: G(22, 4),
      smile: 0.92,
      mouthOpen: 0.65,
    },
  };
}

const EMPTY_METRICS: MotionMetrics = {
  leftArmRaise: 0,
  rightArmRaise: 0,
  leftElbowBend: 0,
  rightElbowBend: 0,
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  mouthOpen: 0,
  smile: 0,
  blinkLeft: 0,
  blinkRight: 0,
  browUp: 0,
  leftGesture: "unknown",
  rightGesture: "unknown",
};

export function nextSimFrame(now: number = Date.now()): MotionFrame {
  const phase = (now / 1000) % 16;
  const { metrics, hipsY } = segment(phase);

  return {
    v: 1,
    t: now,
    source: "sim",
    tracking: true,
    bones: {},
    hipsY,
    metrics: { ...EMPTY_METRICS, ...metrics },
  };
}
