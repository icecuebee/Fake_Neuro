/**
 * 动作语义层 → 动作参数层 的映射表
 * （H3 保真度的唯一裁判就是这张表：让旁观者只看画面猜意图，跟 self_check 比对）
 *
 * ══════════════════════════════════════════════════════════════
 * 两种姿势写法
 * ══════════════════════════════════════════════════════════════
 * ① 轴式 { axis, deg, keys } —— 用于头、颈、躯干、肩这类「绕一根固定轴小角度转」
 *       pitch  + = 抬头 / 后仰        − = 低头 / 前倾
 *       yaw    + = 向角色自己左边转    − = 向右转
 *       roll   + = 向角色自己右边歪    − = 向左歪
 *       bend   + = 肘/膝弯曲（手往回收）
 *
 * ② 瞄准式 { aim: { elev, azim }, keys } —— 用于手臂/腿
 *       elev  + = 抬起（0 = 平举，−90 = 垂到身侧，+90 = 举过头顶）
 *       azim  + = 朝身前偏（0 = 正侧方，+90 = 正前方）
 *       左右符号自动解析，两边写同一个值即可。
 *
 *   为什么手臂必须用瞄准式：绕两个固定轴叠加时，「大臂已经放下」之后
 *   再绕竖直轴转只是原地打转（转轴与肢体几乎平行），肘的位置完全失控 ——
 *   实测「抱臂」会变成「捂嘴」。改成给方向之后，参数和画面轮廓一一对应。
 *
 *   ⚠ 小臂的 aim 是**相对于大臂**的（大臂转了，小臂的方向跟着转），
 *     所以调整时先定大臂，再调小臂。这也是最符合直觉的调法。
 *
 * ══════════════════════════════════════════════════════════════
 * 一个 token 的结构
 * ══════════════════════════════════════════════════════════════
 *   ch    归属通道（head / torso / arm_l / arm_r / arms / shoulders）
 *   dur   默认时长（秒）；计划里带 dur 就用计划的
 *   bones 骨头 → 若干条曲线
 *   desc  给 LLM 提示词看的说明
 *
 * keys = [[进度 0..1, 相对幅度 −1..1], ...]，首尾必须覆盖 0 和 1
 *
 * ══════════════════════════════════════════════════════════════
 * amp 是什么（2026-11-22 修正过一次，别再改回去）
 * ══════════════════════════════════════════════════════════════
 * 旧实现把 amp 当成「整体缩放」直接乘进每一根骨头，于是
 * `wave + small` 的大臂只走到目标的 55%：
 *
 *     -72 + (52 + 72) × 0.55 ≈ 0°     ← 手正好停在水平
 *
 * 于是「小声挥手」被渲染成了「平举指向旁边」。问题不在数值，在语义：
 *
 *     姿势的「到位度」和动作的「幅度」是两件事。
 *
 *   · 到位度决定这**还是不是**这个手势（手举到哪儿、肘弯多少）
 *   · 幅度决定它**有多用力**（点头多深、摆手多大）
 *
 * 只有后者该缩。前者一旦缩过某条线，就换成了另一个手势 ——
 * 这是「读者看错」的根源，也是 H3 要抓的错误类型。
 *
 * 所以 amp 解析成两个因子（见 resolveAmp）：
 *
 *   pose   姿势到位度：乘在 aim（手臂举向哪）和 bend / lift（关节屈曲）上。
 *          取值压缩在 0.85 ~ 1.20，永不低于 85% —— 形状不变形。
 *   swing  摆动幅度：乘在其余语义轴（pitch / yaw / roll / forward …）上。
 *          'small' | 'medium' | 'large' 真正拉开差距的地方在这里。
 *
 * 两个因子都由 swing 推出（poseFactorFromSwing），所以只需要调一个数。
 *
 * 特例：amp = 0 表示「姿势照做，但零摆动」——
 *   摆到该 token 的**静态形状**上不动，用来演「克制 / 绷着」。
 *   要「不做这个动作」就把事件从 timeline 里删掉，不是写 amp 0。
 *
 *   ⚠ 2026-12-09 更正（S4 轮 3 定性理由）：这里原来写的是「手确实抬到位」，
 *   实测不是。amp 0 只冻结 swing，pose 轴（bend / lift / aim）照常合成到该
 *   token 的静止姿态上 —— 所以 `hands_clasp` + amp 0 的轮廓是**手停在腰际、
 *   肘略外张**（四名被试一律叫「叉腰」），`shrug` + amp 0 也一样。
 *   「叉腰」这层读解正好能承载「憋着 / 架着」，p12 靠它成立（4/5）；
 *   但语义不是设计出来的，是轮廓碰巧给的 —— 换 token 前别假设它还成立。
 *   见 `WorkBuddyVersion/h3/t2/正式测试-结论-轮3.md` §3.1。
 *
 * ⚠ 所有角度都是目测值，已用 `npm run shot` 逐个截图核对。
 *   调参顺序：先跑到能看，再拿 H3 一致率决定改哪一条 ——
 *   一致率低先改这张表，不要先怪 LLM。
 */

/** 通道枚举 */
export const CHANNELS = ['head', 'torso', 'arm_l', 'arm_r', 'arms', 'shoulders'];

/**
 * 摆动幅度档 → 缩放系数
 * 这是「动得多大」，不是「姿势走几成」。0.70 而不是 0.55 是量出来的：
 * 0.55 会把 mock 里最常用的 small 压到感知阈以下（lean_forward 只剩 3.8°，
 * 肉眼读成「站着没动」），见 H3 预检。
 */
const SWING_SCALE = {
  small: 0.70,
  medium: 1.0,
  large: 1.45,
};

/** 姿势因子对摆动因子的压缩比：摆幅多 45%，姿势只多走两成 */
const POSE_COMPRESS = 0.45;
/** 姿势到位度的上下限。低于 0.85 手势开始变形，高于 1.20 会显得夸张 */
const POSE_MIN = 0.85;
const POSE_MAX = 1.2;

/**
 * 由摆动幅度推出姿势到位度。
 *   swing 0.70 → pose 0.865   小幅度动作：姿势几乎不变，只是动得轻
 *   swing 1.45 → pose 1.203   大幅度：多走两成，略带过冲
 *   swing 0    → pose 0.85    钳在下限（姿势照做，零摆动）
 */
export function poseFactorFromSwing(swing) {
  const pose = 1 + (swing - 1) * POSE_COMPRESS;
  return Math.min(POSE_MAX, Math.max(POSE_MIN, pose));
}

/** 幅度档 → { swing, pose }。两因子成对出现，不许只取一半 */
export const AMP_SCALE = Object.fromEntries(
  Object.entries(SWING_SCALE).map(([k, swing]) => [k, { swing, pose: poseFactorFromSwing(swing) }]),
);

/**
 * 哪些语义轴默认属于「姿势」而非「摆动」。
 * bend（肘/膝屈曲量）、lift（肩耸多高）定义的是形状，不是幅度。
 * ⚠ 判断必须用**语义轴**，不能等解析成真实轴之后 —— lift 会被解析成 forward，
 *   和挥手小臂的 forward 摆动撞车。
 */
export const POSE_AXES = new Set(['bend', 'lift']);

/**
 * 这条曲线是「姿势」还是「幅度」。
 * 默认按语义轴判断，但同一条轴可能既承担姿势又承担幅度：
 * 挥手时前臂「竖起来」（forward -100°）是姿势，左右摆（forward ±20°）是幅度。
 * 这种时候在曲线里显式写 `role: 'pose' | 'swing'` 覆盖默认判断。
 *
 * @param {{axis?: string, role?: 'pose'|'swing'}} curve
 * @returns {'pose'|'swing'}
 */
export function curveRole(curve) {
  return curve.role ?? (POSE_AXES.has(curve.axis) ? 'pose' : 'swing');
}

/** 这条曲线该吃哪个因子 */
export function factorForCurve(curve, amp) {
  return curveRole(curve) === 'pose' ? (amp?.pose ?? 1) : (amp?.swing ?? 1);
}

/** 取某条曲线该用的因子（按语义轴，不认 role 覆盖） */
export function factorForAxis(semanticAxis, amp) {
  return POSE_AXES.has(semanticAxis) ? (amp?.pose ?? 1) : (amp?.swing ?? 1);
}

/**
 * 轴式语义轴
 * 前六个会自动解析左右符号；后三个是「真实轴」，左右同向，
 * 用于需要两侧朝同一方向动的场合（例如摆手时的抖动、全身倾斜）。
 */
export const SEMANTIC_AXES = [
  'pitch', 'yaw', 'roll', 'lift', 'swing', 'bend',
  'right', 'up', 'forward',
];

/* ── 常用曲线 ── */
const hold = [[0, 0], [0.25, 1], [0.75, 1], [1, 0]];  // 起 → 保持 → 回
const keep = [[0, 0], [0.3, 1], [0.85, 1], [1, 0]];   // 稍快起、长保持

export const GESTURES = {
  /* ═════════════ 头 ═════════════ */
  nod: {
    ch: 'head',
    dur: 0.55,
    desc: '点头（认同 / 打招呼）',
    bones: {
      head: [{ axis: 'pitch', deg: 13, keys: [[0, 0], [0.3, -1], [0.62, 0.26], [1, 0]] }],
      neck: [{ axis: 'pitch', deg: 6, keys: [[0, 0], [0.3, -0.6], [1, 0]] }],
    },
  },
  shake: {
    ch: 'head',
    dur: 0.7,
    desc: '摇头（否认 / 不同意）',
    bones: {
      head: [{ axis: 'yaw', deg: 12, keys: [[0, 0], [0.22, 1], [0.48, -0.85], [0.72, 0.45], [1, 0]] }],
      neck: [{ axis: 'yaw', deg: 5, keys: [[0, 0], [0.22, 0.7], [0.48, -0.6], [1, 0]] }],
    },
  },
  tilt_left: {
    ch: 'head',
    dur: 0.8,
    desc: '向左偏头（疑惑 / 好奇）',
    bones: {
      head: [
        { axis: 'roll', deg: 14, keys: [[0, 0], [0.3, -1], [0.8, -1], [1, 0]] },
        { axis: 'yaw', deg: 5, keys: [[0, 0], [0.3, 1], [0.8, 1], [1, 0]] },
      ],
    },
  },
  tilt_right: {
    ch: 'head',
    dur: 0.8,
    desc: '向右偏头',
    bones: {
      head: [
        { axis: 'roll', deg: 14, keys: [[0, 0], [0.3, 1], [0.8, 1], [1, 0]] },
        { axis: 'yaw', deg: 5, keys: [[0, 0], [0.3, -1], [0.8, -1], [1, 0]] },
      ],
    },
  },
  look_up: {
    ch: 'head',
    dur: 0.7,
    desc: '抬头（思考 / 回忆）',
    bones: {
      head: [{ axis: 'pitch', deg: 12, keys: hold }],
      neck: [{ axis: 'pitch', deg: 4, keys: hold }],
    },
  },
  look_down: {
    ch: 'head',
    dur: 0.7,
    desc: '低头（回避 / 失落）',
    bones: {
      head: [{ axis: 'pitch', deg: -12, keys: hold }],
      neck: [{ axis: 'pitch', deg: -5, keys: hold }],
    },
  },
  look_away: {
    ch: 'head',
    dur: 1.0,
    desc: '把视线移开（回避 / 害羞）',
    bones: {
      head: [
        { axis: 'yaw', deg: 19, keys: keep },
        { axis: 'pitch', deg: -6, keys: keep },
      ],
      neck: [{ axis: 'yaw', deg: 7, keys: keep }],
    },
  },

  /* ═════════════ 躯干 ═════════════ */
  lean_forward: {
    ch: 'torso',
    dur: 1.0,
    desc: '身体前倾（感兴趣 / 施压）',
    bones: {
      spine: [{ axis: 'pitch', deg: -7, keys: hold }],
      chest: [{ axis: 'pitch', deg: -5, keys: hold }],
      // 头反向补一点，免得整个人变成低头
      head: [{ axis: 'pitch', deg: 7, keys: hold }],
    },
  },
  lean_back: {
    ch: 'torso',
    dur: 1.1,
    desc: '身体后仰（保持距离 / 不认同）',
    bones: {
      spine: [{ axis: 'pitch', deg: 8, keys: hold }],
      chest: [{ axis: 'pitch', deg: 5, keys: hold }],
      head: [{ axis: 'pitch', deg: -5, keys: hold }],
    },
  },
  lean_left: {
    ch: 'torso',
    dur: 1.1,
    desc: '身体向左倾',
    bones: {
      spine: [{ axis: 'roll', deg: -7, keys: hold }],
      chest: [{ axis: 'roll', deg: -4, keys: hold }],
    },
  },
  lean_right: {
    ch: 'torso',
    dur: 1.1,
    desc: '身体向右倾',
    bones: {
      spine: [{ axis: 'roll', deg: 7, keys: hold }],
      chest: [{ axis: 'roll', deg: 4, keys: hold }],
    },
  },

  /* ═════════════ 肩 ═════════════ */
  shrug: {
    ch: 'shoulders',
    dur: 0.9,
    desc: '耸肩（不知道 / 无所谓）',
    bones: {
      rightShoulder: [{ axis: 'lift', deg: 11, keys: hold }],
      leftShoulder: [{ axis: 'lift', deg: 11, keys: hold }],
      rightUpperArm: [{ aim: { elev: -58, azim: 18 }, keys: hold }],
      leftUpperArm: [{ aim: { elev: -58, azim: 18 }, keys: hold }],
      head: [{ axis: 'roll', deg: 6, keys: hold }],
    },
  },

  /* ═════════════ 手臂 ═════════════ */
  wave: {
    ch: 'arm_r',
    dur: 1.5,
    desc: '右手挥手（打招呼 / 告别）',
    bones: {
      // 大臂抬到肩高略上，前臂竖起来，再让前臂在额面内左右摆。
      //
      // ⚠ 「前臂竖起来」必须用 forward（负 = 向上），不能用 bend：
      //   bend 是 T-pose 时定下的解剖学铰链（竖直方向），大臂抬高之后
      //   它让前臂朝镜头方向折 —— 正面看形状几乎不变，于是挥手被读成
      //   「斜举着一根直杆」。已用 scripts/probe-joint.js 逐格验证。
      rightUpperArm: [{ aim: { elev: 25, azim: 14 }, keys: keep }],
      rightLowerArm: [
        // 竖起来是「姿势」：小声挥手也要竖，只是摆得小（role 覆盖默认的 swing）
        { axis: 'forward', deg: -100, keys: keep, role: 'pose' },
        { axis: 'bend', deg: 8, keys: keep }, // 一点点内收，别像举手发言
        // 左右摆是「幅度」：这一条才跟 amp 的 swing 走
        {
          axis: 'forward',
          deg: 20,
          keys: [[0, 0], [0.2, 1], [0.32, -0.8], [0.44, 1], [0.56, -0.8], [0.68, 0.9], [0.8, 0.3], [1, 0]],
        },
      ],
      head: [{ axis: 'roll', deg: 5, keys: keep }],
    },
  },
  wave_left: {
    ch: 'arm_l',
    dur: 1.5,
    desc: '左手挥手',
    bones: {
      // 左臂的局部系是镜像的：竖前臂要写 +100（右臂是 -100）
      leftUpperArm: [{ aim: { elev: 25, azim: 14 }, keys: keep }],
      leftLowerArm: [
        { axis: 'forward', deg: 100, keys: keep, role: 'pose' },
        { axis: 'bend', deg: 8, keys: keep },
        {
          axis: 'forward',
          deg: -20,
          keys: [[0, 0], [0.2, 1], [0.32, -0.8], [0.44, 1], [0.56, -0.8], [0.68, 0.9], [0.8, 0.3], [1, 0]],
        },
      ],
      head: [{ axis: 'roll', deg: -5, keys: keep }],
    },
  },
  raise_hand: {
    ch: 'arm_r',
    dur: 1.2,
    desc: '右手举起来（我要说话）',
    bones: {
      rightUpperArm: [{ aim: { elev: 84, azim: 12 }, keys: keep }],
      rightLowerArm: [{ axis: 'bend', deg: 8, keys: keep }],
    },
  },
  palm_up: {
    ch: 'arms',
    dur: 1.2,
    desc: '摊手（无奈 / 解释）',
    bones: {
      // 大臂垂下并略向前，小臂收到身前放平，掌心朝上
      rightUpperArm: [{ aim: { elev: -50, azim: 32 }, keys: keep }],
      leftUpperArm: [{ aim: { elev: -50, azim: 32 }, keys: keep }],
      rightLowerArm: [{ axis: 'bend', deg: 74, keys: keep }],
      leftLowerArm: [{ axis: 'bend', deg: 74, keys: keep }],
      head: [{ axis: 'roll', deg: 5, keys: keep }],
    },
  },
  point_forward: {
    ch: 'arm_r',
    dur: 1.0,
    desc: '右手向前指（指认 / 强调）',
    bones: {
      rightUpperArm: [{ aim: { elev: 2, azim: 76 }, keys: keep }],
      rightLowerArm: [{ axis: 'bend', deg: 8, keys: keep }],
    },
  },
  hand_chest: {
    ch: 'arm_r',
    dur: 1.4,
    desc: '右手放胸口（真心 / 保证 / 自我指涉）',
    bones: {
      rightUpperArm: [{ aim: { elev: -38, azim: 56 }, keys: keep }],
      rightLowerArm: [{ axis: 'bend', deg: 96, keys: keep }],
    },
  },
  scratch_head: {
    ch: 'arm_r',
    dur: 1.6,
    desc: '挠头 / 扶额（困惑 / 尴尬）',
    bones: {
      rightUpperArm: [{ aim: { elev: 62, azim: 28 }, keys: keep }],
      rightLowerArm: [
        { axis: 'bend', deg: 96, keys: keep },
        { axis: 'forward', deg: 10, keys: [[0, 0], [0.35, 1], [0.5, -0.7], [0.65, 1], [0.8, -0.5], [1, 0]] },
      ],
      head: [{ axis: 'roll', deg: -7, keys: keep }],
    },
  },
  thumbs_up: {
    ch: 'arm_r',
    dur: 1.3,
    desc: '竖拇指（赞 / 同意）',
    bones: {
      rightUpperArm: [{ aim: { elev: -42, azim: 30 }, keys: keep }],
      rightLowerArm: [{ axis: 'bend', deg: 92, keys: keep }],
    },
  },
  hands_clasp: {
    ch: 'arms',
    dur: 1.8,
    desc: '双手在身前交叠（拘谨 / 认真听 / 收敛）',
    bones: {
      // 这里用到了 aim.twist：绕大臂自身轴外旋，改变肘的铰链朝向。
      // 调到 -62° 时小臂才会横向收在身前；不 Twist 的话小臂只会往前抬。
      //
      // ⚠ TODO 真正的「抱臂」（双臂交叉在胸前）还没调出来：
      //   需要更大的 twist 配合更高的 elev，让两条小臂在胸口高度交叉，
      //   现在的参数只能做到「手交叠在腹前」。要试的话改 elev/twist/bend
      //   三个数，用 `npm run shot -- --only=hands_clasp` 快速看结果。
      rightUpperArm: [{ aim: { elev: -34, azim: 16, twist: -62 }, keys: keep }],
      leftUpperArm: [{ aim: { elev: -34, azim: 16, twist: -62 }, keys: keep }],
      rightLowerArm: [{ axis: 'bend', deg: 112, keys: keep }],
      leftLowerArm: [{ axis: 'bend', deg: 112, keys: keep }],
      chest: [{ axis: 'pitch', deg: 4, keys: keep }],
      head: [{ axis: 'pitch', deg: 3, keys: keep }],
    },
  },
};

/** token 清单（提示词、校验器、文档共用同一份） */
export const GESTURE_TOKENS = Object.keys(GESTURES);

/** 按通道分组，给提示词看 */
export function gesturesByChannel() {
  const out = {};
  for (const [name, g] of Object.entries(GESTURES)) {
    (out[g.ch] ||= []).push({ name, desc: g.desc });
  }
  return out;
}

/**
 * 解析幅度档。
 *
 * @returns {{swing: number, pose: number}} swing 缩放摆动幅度，pose 缩放姿势到位度
 */
export function resolveAmp(amp) {
  if (amp === undefined || amp === null) return { swing: 1, pose: 1 };
  // 已是解析过的对象（录制回放 / 二次校验同一份计划时会遇到）
  if (typeof amp === 'object') {
    if (Number.isFinite(amp.swing) && Number.isFinite(amp.pose)) {
      return { swing: amp.swing, pose: amp.pose };
    }
    throw new Error(`amp 对象必须含 swing / pose 两个有限数，收到 ${JSON.stringify(amp)}`);
  }
  if (typeof amp === 'number') {
    if (!Number.isFinite(amp) || amp < 0 || amp > 3) {
      throw new Error(`amp 若是数字，必须在 0..3，收到 ${amp}`);
    }
    return { swing: amp, pose: poseFactorFromSwing(amp) };
  }
  const f = AMP_SCALE[amp];
  if (f === undefined) {
    throw new Error(
      `amp 只能是 ${Object.keys(AMP_SCALE).join(' / ')}，或 0..3 的数字；收到 "${amp}"`,
    );
  }
  return { ...f };
}

/** 在关键帧上取样（smootherstep：起止都平滑，不会有「突然开始/突然停」） */
export function sampleKeys(keys, progress) {
  const p = Math.min(1, Math.max(0, progress));
  for (let i = 0; i < keys.length - 1; i++) {
    const [t0, v0] = keys[i];
    const [t1, v1] = keys[i + 1];
    if (p >= t0 && p <= t1) {
      const span = t1 - t0;
      if (span <= 1e-6) return v1;
      const u = (p - t0) / span;
      const e = u * u * u * (u * (u * 6 - 15) + 10);
      return v0 + (v1 - v0) * e;
    }
  }
  return keys[keys.length - 1][1];
}

/* ══════════════════════════════════════════════════════════════
 * 基础姿态：把 T-pose 变成一个「站着」的人
 * ══════════════════════════════════════════════════════════════
 * 不做这一步，角色会一直平举双臂 —— 这是 VRM rest pose 是 T-pose 的必然结果
 * （已用 scripts/inspect-vrm.js 在真实资产上验证：臂展/身高 = 0.89）。
 * 这也是新接入 VRM 时最常见的「一眼假」。
 */
export const BASE_POSE = {
  rightUpperArm: [{ aim: { elev: -72, azim: 6 } }],
  leftUpperArm: [{ aim: { elev: -72, azim: 7 } }], // 故意不对称 1°，避免机械对称感
  rightLowerArm: [{ axis: 'bend', deg: 14 }],
  leftLowerArm: [{ axis: 'bend', deg: 17 }],
  rightShoulder: [{ axis: 'lift', deg: -4 }],
  leftShoulder: [{ axis: 'lift', deg: -4 }],
};

/** 所有会被写到的骨骼（frame.js 只为这些骨预计算轴） */
export function collectBonesUsed() {
  const set = new Set(Object.keys(BASE_POSE));
  for (const g of Object.values(GESTURES)) {
    for (const b of Object.keys(g.bones)) set.add(b);
  }
  return [...set];
}
