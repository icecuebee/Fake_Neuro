/**
 * 语义层：把「一帧骨骼+表情数字」翻译成「一句人话」。
 *
 * 这一层故意不用 AI —— 它是查表 + 阈值判断，0.001 秒出结果，免费、稳定。
 * 需要更有“灵气”的说法时，server.mjs 会再把它交给 DeepSeek 润色（可选）。
 *
 * 输入 frame 的形状见 src/lib/motion-types.ts 的 MotionFrame。
 */

const n = (v, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const round = (v) => Math.round(v);

export const GESTURE_ZH = {
  open: "张开手掌",
  fist: "握着拳",
  point: "伸出食指",
  peace: "比了个剪刀手",
  thumb_up: "竖着大拇指",
  partial: "手指半弯",
  cross: "比了个叉（表示不行）",
  unknown: "看不清手",
};

export function createSession() {
  return {
    baselineHipsY: null, // 站直时胯骨的高度，用来判断“蹲下/坐下”
    lastMetrics: null, // 上一帧，用来算“动作幅度”
    lastAt: 0,
    count: 0,
  };
}

/** 数字 → 可读特征（仍然全是数字，只是带了名字和单位） */
export function deriveFeatures(frame, session) {
  const m = frame && frame.metrics ? frame.metrics : {};
  const present = Boolean(frame && frame.tracking);

  const hipsY = n(frame && frame.hipsY, NaN);
  if (Number.isFinite(hipsY)) {
    if (session.baselineHipsY === null) {
      session.baselineHipsY = hipsY;
    } else if (Math.abs(hipsY - session.baselineHipsY) < 0.04) {
      // 只有在“看起来站着”的时候才慢慢更新基准，免得蹲下后把蹲姿当成站姿
      session.baselineHipsY = session.baselineHipsY * 0.98 + hipsY * 0.02;
    }
  }
  const hipsDelta =
    session.baselineHipsY !== null && Number.isFinite(hipsY) ? hipsY - session.baselineHipsY : 0;

  const left = {
    raise: n(m.leftArmRaise, 0),
    bend: n(m.leftElbowBend, 0),
    gesture: typeof m.leftGesture === "string" ? m.leftGesture : "unknown",
  };
  const right = {
    raise: n(m.rightArmRaise, 0),
    bend: n(m.rightElbowBend, 0),
    gesture: typeof m.rightGesture === "string" ? m.rightGesture : "unknown",
  };
  const head = {
    yaw: n(m.headYaw, 0),
    pitch: n(m.headPitch, 0),
    roll: n(m.headRoll, 0),
  };
  // 深度算出来的“手往前伸了多少”（米），没有就是 0
  const forward = {
    left: n(frame && frame.forward && frame.forward.left, 0),
    right: n(frame && frame.forward && frame.forward.right, 0),
  };

  const face = {
    smile: clamp01(n(m.smile, 0)),
    mouthOpen: clamp01(n(m.mouthOpen, 0)),
    blink: clamp01(Math.max(n(m.blinkLeft, 0), n(m.blinkRight, 0))),
    browUp: clamp01(n(m.browUp, 0)),
  };

  // 动作幅度：和上一帧比，手、头、嘴一共变了多少
  let energy = 0;
  if (session.lastMetrics) {
    const p = session.lastMetrics;
    energy =
      (Math.abs(left.raise - n(p.leftArmRaise, 0)) +
        Math.abs(right.raise - n(p.rightArmRaise, 0)) +
        Math.abs(head.yaw - n(p.headYaw, 0)) * 0.6 +
        Math.abs(head.pitch - n(p.headPitch, 0)) * 0.6 +
        Math.abs(face.mouthOpen - n(p.mouthOpen, 0)) * 40) /
      4;
  }

  let posture;
  if (!present) posture = "no_one";
  else if (hipsDelta < -0.12) posture = "crouch";
  else if (energy >= 15) posture = "moving";
  else posture = "standing";

  session.lastMetrics = m;
  session.lastAt = Date.now();
  session.count += 1;

  return {
    present,
    posture,
    forward,
    wave: Boolean(frame && frame.sequence && frame.sequence.wave),
    hipsDelta,
    energy,
    left,
    right,
    head,
    face,
    source: frame && frame.source ? frame.source : "unknown",
  };
}

function armParts(arm) {
  const { raise, bend, gesture } = arm;
  const gesturesWorthTelling = gesture !== "unknown" && gesture !== "open";
  if (raise < 30 && !gesturesWorthTelling) return null;

  let raiseWord;
  if (raise >= 150) raiseWord = "举得高高的";
  else if (raise >= 110) raiseWord = "高高抬起";
  else if (raise >= 80) raiseWord = "平举着";
  else if (raise >= 40) raiseWord = "半抬着";
  else raiseWord = "垂在身侧";

  // 手垂着的时候不啰嗦手掌形状，除非是握拳/比耶这种明显的动作
  const gestureZh = gesturesWorthTelling && raise >= 30 ? GESTURE_ZH[gesture] : "";

  let elbow = "";
  if (bend >= 105) elbow = "手肘弯得很厉害";
  else if (bend >= 55 && raise >= 40) elbow = "手肘微微弯着";

  return { raiseWord, gestureZh, elbow };
}

function armClauses(features) {
  const left = armParts(features.left);
  const right = armParts(features.right);

  if (!left && !right) return ["两只手都自然垂在身侧"];

  const tail = (p) => [p.gestureZh, p.elbow].filter(Boolean).join("，");

  if (left && right && left.raiseWord === right.raiseWord && left.gestureZh === right.gestureZh) {
    const rest = tail(left);
    return [`两只手都${left.raiseWord}${rest ? "，" + rest : ""}`];
  }

  const parts = [];
  if (left) parts.push(`左手${left.raiseWord}${tail(left) ? "，" + tail(left) : ""}`);
  if (right) parts.push(`右手${right.raiseWord}${tail(right) ? "，" + tail(right) : ""}`);
  if (!left && right) parts.unshift("左手垂着");
  if (left && !right) parts.push("右手垂着");
  return parts;
}

/**
 * 不同模型/不同解算库对“左右”的正负号可能相反。
 * 如果发现描述里的左右和实际相反，把 MOTION_YAW_SIGN 设成 -1 即可。
 */
export const HEAD_YAW_SIGN = Number(process.env.MOTION_YAW_SIGN || 1) < 0 ? -1 : 1;

function headClause(head) {
  const pieces = [];
  const yaw = head.yaw * HEAD_YAW_SIGN;
  if (Math.abs(yaw) > 20) pieces.push(yaw > 0 ? "头转向右边" : "头转向左边");
  if (head.pitch > 20) pieces.push("低着头");
  else if (head.pitch < -15) pieces.push("微微抬着头");
  if (Math.abs(head.roll) > 15) pieces.push("歪着脑袋");
  return pieces;
}

function faceClause(face) {
  const pieces = [];
  if (face.blink > 0.7) pieces.push("闭着眼睛");
  if (face.smile >= 0.55) pieces.push("笑得很开心");
  else if (face.smile >= 0.28) pieces.push("脸上带着笑");
  if (face.mouthOpen >= 0.5) pieces.push("嘴张得很大");
  else if (face.mouthOpen >= 0.22) pieces.push("嘴巴微微张着");
  if (face.browUp >= 0.5) pieces.push("挑着眉毛");
  return pieces;
}

/** 规则版：把特征拼成一句中文（不需要 API Key，永远可用） */
export function describeWithRules(features) {
  if (!features.present) {
    return {
      text: "镜头前现在看不到人，只有一片安静的画面。",
      tags: ["no_person"],
    };
  }

  const clauses = [];

  if (features.posture === "crouch") clauses.push("你蹲了下来");
  else if (features.posture === "moving") clauses.push("你正在比划着");
  else clauses.push("你站着");

  clauses.push(...armClauses(features));

  // 连贯动作：挥手
  if (features.wave) clauses.push("你在挥手打招呼");

  // 往前伸了多少（来自深度相机）
  const fw = features.forward ? Math.max(features.forward.left, features.forward.right) : 0;
  if (fw > 0.08) clauses.push(`手往前伸了约 ${Math.round(fw * 100)} 厘米`);
  else if (fw < -0.12) clauses.push("手收回到身体后面了");
  clauses.push(...headClause(features.head));
  clauses.push(...faceClause(features.face));

  const text = clauses.join("，").replace(/，+/g, "，") + "。";
  return {
    text,
    tags: [features.posture],
  };
}

/** 给 DeepSeek 看的一帧“紧凑数据”（不是给老太太看的） */
export function frameToLlmPayload(features, frame) {
  const bones = (frame && frame.bones) || {};
  const boneRows = Object.entries(bones)
    .map(([name, v]) => ({
      name,
      deg: Array.isArray(v) ? v.map((x) => round(n(x, 0))) : [],
      mag: Array.isArray(v) ? v.reduce((s, x) => s + Math.abs(n(x, 0)), 0) : 0,
    }))
    .sort((a, b) => b.mag - a.mag)
    .slice(0, 8)
    .map((b) => `${b.name}=(${b.deg.join(",")})°`);

  return {
    画面里有人: features.present,
    整体状态: features.posture,
    动作幅度: round(features.energy),
    左臂: {
      抬起角度: round(features.left.raise),
      手肘弯曲: round(features.left.bend),
      手势: GESTURE_ZH[features.left.gesture] || "未知",
    },
    右臂: {
      抬起角度: round(features.right.raise),
      手肘弯曲: round(features.right.bend),
      手势: GESTURE_ZH[features.right.gesture] || "未知",
    },
    头部: {
      左右转: round(features.head.yaw),
      低头: round(features.head.pitch),
      歪头: round(features.head.roll),
    },
    连贯动作: features.wave ? "正在挥手" : "无",
    表情: {
      笑容: round(features.face.smile * 100) + "%",
      张嘴: round(features.face.mouthOpen * 100) + "%",
      闭眼: round(features.face.blink * 100) + "%",
    },
    骨骼角度前8: boneRows,
  };
}



