/**
 * 头颈跟踪：把「目标方位」拆成 眼 → 颈 → 头 三段
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么要分段，而不是按比例分
 * ══════════════════════════════════════════════════════════════
 * 按比例分（颈 60% / 头 40%）在数学上更"平均"，但看起来不对：
 * 人转头是**依次用尽**的 —— 先转眼球，眼球到极限了才动脖子，
 * 脖子到极限了才动头。眼睛和脖子同时各转一半，是呕吐前的样子。
 *
 * 所以这里用"分段 + 平滑"：每一段只在自己那 25°/20° 的区间里出力，
 * 段与段首尾相接，不会在 10° / 35° 上咔一下。
 *
 * 段内曲线用 **ease-out**（`1-(1-t)²`）而不是 smoothstep。这不是审美：
 *   smoothstep 在段首导数为 0 —— 方位刚过 10° 时颈几乎不动，
 *   "眼+颈+头"加起来追不上需求，实测 15° 时残差涨到 12.4°，
 *   超过眼球 10° 的行程 → 眼睛先顶到眼眶边缘，头才开始动。
 *   ease-out 在段首导数为 2，全程都在需求线之上，残差始终 ≤ 10°。
 *   代价是段首斜率有一点不连续（0 → 2），但那正好是"头颈介入"这件事本身，
 *   而且它还要先过 0.16s 的平滑器，画面上看不出来。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么眼 10 / 颈 25 / 头 20（合计 55）
 * ══════════════════════════════════════════════════════════════
 * 眼：直接取 eyeRange 的实测值，不另写一个数。眼球能覆盖多少，
 *     头颈就从多少开始接手 —— 两个数一旦分家，就会出现"眼睛已经在
 *     眼眶边缘、头颈还以为眼睛没动"的空档（前两轮排查就栽在这种双份常量上）。
 * 颈：颈椎旋转的舒适上限约 25–30°。取 25 留余量。
 * 头：枕寰关节再贡献 15–20°，取 20。
 * 合计 45° 是"不抬肩膀能看到的范围"，再加眼球 10° = 55°。
 *
 * **超过 55° 就不转了。** 这不是偷懒，是 S1b 的验收点：
 * 你走到她身后，她不应该把头拧到 180° —— 那是恐怖片。
 * 真人会连带转腰，那是躯干的事，不在这一步。
 *
 * ══════════════════════════════════════════════════════════════
 * 轴的符号（踩过一次的地方）
 * ══════════════════════════════════════════════════════════════
 * 几何角 yaw 用 `atan2(dot(d, right), dot(d, forward))` 算，
 * **正 = 目标在她的右边**。
 * 骨骼轴 `up` 的正方向是**向她的左边转**（frame.js / compile.js 的约定，
 * idle 里 `headYaw` 也按这个写）。
 * 两者差一个负号 —— 忘了这个负号，她会朝反方向转头，而且"看起来也在动"，
 * 光看截图很容易放过。
 */

import { EYE_RANGE_H, EYE_RANGE_V } from './eyeRange.js';

/**
 * 单侧上限（度）。除眼睛外都是"某一级能转多少"，不是累计值。
 * 累计 = eye + neck + head。
 */
export const HEAD_TURN = {
  /** 眼球已能覆盖的角度：低于它，头颈一动不动 */
  eyeYaw: EYE_RANGE_H,
  eyePitch: EYE_RANGE_V,

  neckYaw: 25,
  headYaw: 20,

  /** 俯仰不对称：抬头比低头容易（下颌挡住了低头） */
  neckPitchUp: 15,
  headPitchUp: 15,
  neckPitchDown: 12,
  headPitchDown: 12,

  /**
   * 一阶平滑时间常数（秒）。
   * 比视线的 1/8 s 慢一档：**眼睛先到、头后到**，这个先后顺序本身就是"活着"的证据。
   * 两者一样快会显得整个头是个刚体。
   */
  tau: 0.16,

  /** 角速度上限（度/秒）。防止玩家瞬移时头"啪"地甩过去 */
  maxRate: 160,

  /**
   * 换边滞回（度）。|方位差| 小于它才允许改转头方向。
   *
   * 玩家正好站在正后方时，`atan2` 会随零点几度的噪声在 ±180 之间来回翻号。
   * 没有这个余量，头就会左右抽搐。取 170 = 正后方留 10° 的死区 ——
   * 在那一带本来就顶到 45° 了，看不出差别。
   */
  flipMargin: 170,
};

/** 水平总行程：眼 + 颈 + 头。超过它的方位，她看不过来 */
export const HEAD_YAW_MAX = HEAD_TURN.eyeYaw + HEAD_TURN.neckYaw + HEAD_TURN.headYaw;

/** 数值保险，不是生理值 */
const EPS = 1e-6;

/**
 * 段内曲线：ease-out。t=0 → 0，t=1 → 1，段首斜率 2、段尾斜率 0。
 *
 * 选它而不是 smoothstep 的唯一理由：`f(t) ≥ t` 在 [0,1] 上恒成立，
 * 于是"颈+头"永远不少于"需求 − 眼"，残差因此不会超过眼程。
 * 换成对称的 smoothstep 就会在 10–25° 这个区间掉到需求线下面。
 */
function easeOut(t) {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return 1 - (1 - x) * (1 - x);
}

/**
 * 把**单侧**的方位差拆成颈 / 头两级。
 *
 * @param {number} v 方位差（度，带符号）
 * @param {number} eye 眼球能覆盖的角度
 * @param {number} neckMax 颈的上限
 * @param {number} headMax 头的上限
 * @returns {{neck:number, head:number, residual:number}} residual = 谁都没接住的部分
 */
function splitOne(v, eye, neckMax, headMax) {
  const s = v < 0 ? -1 : 1;
  const x = Math.abs(v);

  if (x <= eye + EPS) return { neck: 0, head: 0, residual: x };

  const neck = neckMax * easeOut((x - eye) / neckMax);
  const head = headMax * easeOut((x - eye - neckMax) / headMax);

  return {
    neck: s * neck,
    head: s * head,
    // 残差 = 头颈没接住、只能由眼球自己承担的角度。
    // 只在头颈都饱和时才 > 眼程 —— 那时眼睛会顶到眼眶边缘，这是"看不见"的物理表现。
    residual: Math.max(0, x - neck - head),
  };
}

/**
 * 拆段。**纯函数**，不存状态，方便在 node 里断言。
 *
 * @param {number} boneYaw 骨骼轴下的偏航角（度）。+ = 向她的左边
 * @param {number} bonePitch 骨骼轴下的俯仰角（度）。+ = 抬头
 * @param {typeof HEAD_TURN} [cfg]
 */
export function splitHeadTurn(boneYaw, bonePitch, cfg = HEAD_TURN) {
  const yaw = splitOne(boneYaw, cfg.eyeYaw, cfg.neckYaw, cfg.headYaw);
  const pitch =
    bonePitch >= 0
      ? splitOne(bonePitch, cfg.eyePitch, cfg.neckPitchUp, cfg.headPitchUp)
      : splitOne(bonePitch, cfg.eyePitch, cfg.neckPitchDown, cfg.headPitchDown);

  return {
    neckYaw: yaw.neck,
    headYaw: yaw.head,
    neckPitch: pitch.neck,
    headPitch: pitch.head,
    /** 眼睛还得自己承担的角度。≤ 眼程就说明头颈接住了 */
    residualYaw: yaw.residual,
    residualPitch: pitch.residual,
  };
}

/**
 * 几何角 → 骨骼轴角。单独一个函数，因为**符号错了也能跑**，
 * 只是她会朝反方向转头，而这种错最难靠截图发现。
 *
 * @param {number} geoYaw + = 目标在她的右边
 */
export function boneYawFromGeometric(geoYaw) {
  return -geoYaw;
}

/**
 * 把目标角解缠到离 `ref` 最近的等价角（±360k）。
 *
 * 只给**平滑**用：让平滑器走最短路径，而不是在目标跨过 ±180 时按 340° 绕远路。
 * 注意它**不能**直接用于拆段 —— 解缠的结果会随着玩家绕圈无限累加，
 * 拿它拆段就会得到"绕一圈回来头还偏着"（见 wrap180 的注释）。
 *
 * @param {number} target 目标角（度）
 * @param {number} ref 当前角（度）
 */
export function unwrapDeg(target, ref) {
  let t = target;
  while (t - ref > 180) t -= 360;
  while (t - ref < -180) t += 360;
  return t;
}

/**
 * 折回 (-180, 180]。
 *
 * 为什么必须有它：`unwrapDeg` 让平滑保持连续，代价是 `phi` 会随着玩家绕圈
 * 无限累加（绕一圈 +360）。而"要转多少度"是个**相对角** ——
 * 一旦拿累加值去拆颈和头，`|360|` 就一直被当成"她在我正后方"，
 * 于是头永远停在 45°，玩家必须反着绕回去把 360 减掉才恢复：
 * 绕几圈就得解几圈。**累加值只用于平滑，拆段之前必须折回来。**
 *
 * @param {number} deg
 */
export function wrap180(deg) {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** 朝目标走一步，最多 maxStep。用于给**输出**限速 */
function stepToward(cur, target, maxStep) {
  const diff = target - cur;
  if (Math.abs(diff) <= maxStep) return target;
  return cur + Math.sign(diff) * maxStep;
}

/**
 * 带平滑与限速的头颈跟踪器。
 *
 * 三件事必须分开做，因为它们的"连续性"要求不一样：
 *
 *   1. **平滑**在连续域（`phi`）做 —— 否则目标跨过 ±180 时会绕远路。
 *   2. **拆段前折回 ±180** —— 去掉累计的 360。这是"绕一圈回来头回正"的唯一原因。
 *   3. **限速放在输出上** —— 换边（+45° → −45°）必须从正面扫过去，
 *      而不是一帧跳 90°。限速放在需求上做不到：需求是瞬间翻号的。
 *
 * 换边还带 10° 滞回（`flipMargin`）：玩家正好站在正后方时，±180 会随
 * 零点几度的噪声来回翻号，头就会左右抽搐。只有离开"几乎正后方"才允许改方向。
 */
export function createHeadTurn(cfg = HEAD_TURN) {
  /** 平滑后的方位（连续域，可以超过 ±180，只喂平滑器） */
  let phi = 0;
  /** 折回后的方位差：真正拿去拆段的值 */
  let demand = 0;
  /** 绕到背后时"从哪边来的"。只用于消掉 ±180 的歧义，不累计 */
  let travelSign = 1;
  let ready = false;

  /** 实际写进骨骼的角度（输出，受限速约束） */
  const out = {
    neckYaw: 0,
    headYaw: 0,
    neckPitch: 0,
    headPitch: 0,
    residualYaw: 0,
    residualPitch: 0,
  };

  /**
   * @param {number} targetYaw 目标方位（几何角，+ = 她的右边）
   * @param {number} targetPitch 目标俯仰（+ = 上方）
   * @param {number} dt 秒
   */
  function update(targetYaw, targetPitch, dt) {
    const d = Math.min(0.1, Math.max(1e-4, dt || 0));
    const maxStep = cfg.maxRate * d;
    const first = !ready;

    if (first) {
      // 首帧直接对齐，否则一进页面头会从 0 慢慢转过来
      phi = targetYaw;
      ready = true;
    } else {
      // ① 连续域平滑：解缠到离 phi 最近的目标，避免跨 ±180 时绕远路
      const k = 1 - Math.exp(-d / cfg.tau);
      phi += (unwrapDeg(targetYaw, phi) - phi) * k;
    }

    // ② 折回 ±180：累计的 360 在这里被丢掉
    const w = wrap180(phi);

    // ③ 方向滞回：只在不"几乎正后方"时允许改方向
    if (Math.abs(w) < cfg.flipMargin) travelSign = w < 0 ? -1 : 1;
    demand = travelSign * Math.abs(w);

    // ④ 拆段
    const want = splitHeadTurn(boneYawFromGeometric(demand), targetPitch, cfg);

    // ⑤ 输出限速：换边时靠这里扫过正面
    if (first) {
      out.neckYaw = want.neckYaw;
      out.headYaw = want.headYaw;
      out.neckPitch = want.neckPitch;
      out.headPitch = want.headPitch;
    } else {
      out.neckYaw = stepToward(out.neckYaw, want.neckYaw, maxStep);
      out.headYaw = stepToward(out.headYaw, want.headYaw, maxStep);
      out.neckPitch = stepToward(out.neckPitch, want.neckPitch, maxStep);
      out.headPitch = stepToward(out.headPitch, want.headPitch, maxStep);
    }

    // 残差按**实际输出**算（换边途中头颈还没接住，残差会变大，眼睛因此更用力）
    const takenYaw = Math.abs(out.neckYaw) + Math.abs(out.headYaw);
    const takenPitch = Math.abs(out.neckPitch) + Math.abs(out.headPitch);
    out.residualYaw = Math.max(0, Math.abs(demand) - takenYaw);
    out.residualPitch = Math.max(0, Math.abs(targetPitch) - takenPitch);

    return out;
  }

  function reset() {
    phi = 0;
    demand = 0;
    travelSign = 1;
    ready = false;
    out.neckYaw = 0;
    out.headYaw = 0;
    out.neckPitch = 0;
    out.headPitch = 0;
    out.residualYaw = 0;
    out.residualPitch = 0;
  }

  return {
    update,
    reset,
    get state() {
      return {
        /** 折回后的方位差（-180..180），不是累计值 —— 探针拿它对账 */
        geoYaw: +demand.toFixed(1),
        /** 平滑器内部值（可能超过 ±180），排查绕圈问题时看它 */
        phi: +phi.toFixed(1),
        neckYaw: +out.neckYaw.toFixed(1),
        headYaw: +out.headYaw.toFixed(1),
        neckPitch: +out.neckPitch.toFixed(1),
        headPitch: +out.headPitch.toFixed(1),
        residualYaw: +out.residualYaw.toFixed(1),
        totalYaw: +(out.neckYaw + out.headYaw).toFixed(1),
        /** 方位差超过这个就"看不过来"，两侧加起来 */
        maxYaw: HEAD_YAW_MAX,
      };
    },
  };
}
