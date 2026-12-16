/**
 * 不用网页、不用摄像头，直接测「数字 → 中文」这一层。
 * 运行： node bridge/test-describe.mjs
 */

import { createSession, deriveFeatures, describeWithRules } from "./lib/features.mjs";

const base = {
  v: 1,
  source: "test",
  tracking: true,
  bones: {},
  hipsY: 0.85,
  metrics: {
    leftArmRaise: 10,
    leftElbowBend: 12,
    leftGesture: "unknown",
    rightArmRaise: 10,
    rightElbowBend: 12,
    rightGesture: "unknown",
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    mouthOpen: 0,
    smile: 0,
    blinkLeft: 0,
    blinkRight: 0,
    browUp: 0,
  },
};

const cases = [
  {
    name: "站着不动",
    frame: { ...base, t: 1 },
  },
  {
    name: "挥手打招呼",
    frame: {
      ...base,
      t: 2,
      metrics: {
        ...base.metrics,
        rightArmRaise: 152,
        rightElbowBend: 40,
        rightGesture: "open",
        headYaw: 12,
        smile: 0.66,
        mouthOpen: 0.12,
      },
    },
  },
  {
    name: "抱着胳膊、扭头",
    frame: {
      ...base,
      t: 3,
      metrics: {
        ...base.metrics,
        leftArmRaise: 55,
        leftElbowBend: 104,
        leftGesture: "fist",
        rightArmRaise: 54,
        rightElbowBend: 101,
        rightGesture: "fist",
        headYaw: -22,
        smile: 0.12,
      },
    },
  },
  {
    name: "竖大拇指",
    frame: {
      ...base,
      t: 4,
      metrics: {
        ...base.metrics,
        rightArmRaise: 116,
        rightElbowBend: 88,
        rightGesture: "thumb_up",
        headRoll: 10,
        smile: 0.8,
        mouthOpen: 0.2,
      },
    },
  },
  {
    name: "蹲下大笑",
    frame: {
      ...base,
      t: 5,
      hipsY: 0.58,
      metrics: {
        ...base.metrics,
        leftArmRaise: 26,
        leftElbowBend: 70,
        leftGesture: "open",
        rightArmRaise: 28,
        rightElbowBend: 72,
        rightGesture: "open",
        headPitch: 24,
        smile: 0.93,
        mouthOpen: 0.62,
      },
    },
  },
  {
    name: "镜头前没人",
    frame: { ...base, t: 6, tracking: false },
  },
];

const session = createSession();
let pass = 0;

for (const c of cases) {
  const features = deriveFeatures(c.frame, session);
  const { text } = describeWithRules(features);
  const ok = typeof text === "string" && text.length >= 4 && text.endsWith("。");
  if (ok) pass += 1;
  console.log(`${ok ? "✓" : "✗"} ${c.name.padEnd(8, "　")} → ${text}`);
}

console.log(`\n${pass}/${cases.length} 条通过。`);
process.exit(pass === cases.length ? 0 : 1);
