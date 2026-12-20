/**
 * 姿势特征：把一个「动作窗口」压成可比较的数字
 *
 * 这是感知层的第一块砖。设计上有一条硬约束：
 * **特征必须从编译器同一条管线里出来**，不能另定一套姿势表示。
 * 否则调一次 `gestures.js` 的角度，识别器就悄悄和词表脱节了。
 *
 * ── 为什么是「相位采样」而不是「某一帧的角度」 ──
 * 上一轮 H3 预检发现：挥手和举手在**静态帧**上几乎分不开，
 * 因为挥手的信息在「来回摆」里，被单帧丢掉了。
 *
 * 所以每个通道记的是**按归一化时间采样的 N 个点**（默认 7 个，含首尾），
 * 比对时逐点相减。这样一次就抓住了：起点、终点、峰值、回不回来、摆动相位。
 *
 * 中间试过「只记 min/max 两元组」，被自检否掉了，两个反例：
 *   1. 不同骨的动作只要共享一个通道就几乎零距离 ——
 *      look_away（头转）和 lean_back（躯干后仰）都补了一点 head 反向旋转，
 *      于是两者的距离只有 0.006，完全分不开。
 *   2. 「点头后回到原位」和「低头停住」的 min/max 几乎一样 ——
 *      nod 是 0→-13→0，look_down 是 0→-12 停住，区间都是 [-13,0]。
 * 相位采样两个都能分开：前者末点是 0，后者末点是 -12。
 *
 * ── 坐标约定 ──
 * 所有值都是**相对基础姿态的偏移量**（Δ），不是绝对角度。
 * 这样换成别的身高体型的 avatar，特征不变。
 */

import { compilePlan, compileBasePose, sampleCompiled } from '../compile/compile.js';

/** 每个通道的归一化尺度（度）。除以它，让「头转 5°」和「大臂抬 80°」可比。 */
const CHANNEL_SCALE = {
  'aim.elev': 120,
  'aim.azim': 120,
  'aim.twist': 150,
  right: 120,
  up: 120,
  forward: 120,
  bend: 90,
};

/** 骨骼权重：离躯干越远、越能表达意图的越高 */
const BONE_WEIGHT = {
  head: 1.0,
  neck: 0.8,
  chest: 0.85,
  spine: 0.8,
  hips: 0.7,
  rightShoulder: 0.7,
  leftShoulder: 0.7,
  rightUpperArm: 1.0,
  leftUpperArm: 1.0,
  rightLowerArm: 0.9,
  leftLowerArm: 0.9,
  rightHand: 0.6,
  leftHand: 0.6,
  rightUpperLeg: 0.4,
  leftUpperLeg: 0.4,
  rightLowerLeg: 0.4,
  leftLowerLeg: 0.4,
};

const DEFAULT_BONE_WEIGHT = 0.6;

/** twist 噪声大（前臂一拧就变），权重压低 */
const CHANNEL_WEIGHT = { 'aim.twist': 0.6 };

/** 相位采样点数。7 个能描述「起来—停—回去」这种三拍动作，再多对识别没有增益 */
export const PHASES = 7;

export function channelScale(key) {
  const ch = key.slice(key.indexOf('|') + 1);
  return CHANNEL_SCALE[ch] ?? 120;
}

export function channelWeight(key) {
  const bar = key.indexOf('|');
  const bone = key.slice(0, bar);
  const ch = key.slice(bar + 1);
  return (BONE_WEIGHT[bone] ?? DEFAULT_BONE_WEIGHT) * (CHANNEL_WEIGHT[ch] ?? 1);
}

/* ══════════════════════════════════════════════════════════════
 * 基础姿态（查表用）
 * ══════════════════════════════════════════════════════════════ */

let baseCache = null;

/**
 * 基础姿态拆成 axis / aim 两张表。
 * 需要它是因为特征要用 Δ（相对基础姿态），而 base 是编译器算出来的。
 */
export function basePose() {
  if (baseCache) return baseCache;
  const axis = {};
  const aim = {};
  for (const [bone, curves] of Object.entries(compileBasePose())) {
    for (const c of curves) {
      if (c.aim) {
        aim[bone] = c.aim;
      } else {
        (axis[bone] ||= {})[c.axis] = (axis[bone][c.axis] ?? 0) + c.deg;
      }
    }
  }
  baseCache = { axis, aim };
  return baseCache;
}

/* ══════════════════════════════════════════════════════════════
 * 特征提取
 * ══════════════════════════════════════════════════════════════ */

const add = (map, key, v) => map.set(key, (map.get(key) ?? 0) + v);

/**
 * 把一个采样快照里的骨骼曲线折算成通道累加值。
 * 公式必须和 `play/rig.js` 一致，否则「编译器说的」和「识别器看的」不是一回事：
 *   axis: Δ = (deg − base) × w
 *   aim : Δ = (aim − baseAim) × w × amp
 */
function accumulateSample(bones, out, idx, phases) {
  const base = basePose();
  for (const [bone, list] of Object.entries(bones)) {
    const acc = new Map();
    for (const c of list) {
      if (c.aim) {
        const b = base.aim[bone] ?? { elev: 0, azim: 0, twist: 0 };
        const w = c.w * (c.amp ?? 1);
        add(acc, 'aim.elev', (c.aim.elev - (b.elev ?? 0)) * w);
        add(acc, 'aim.azim', (c.aim.azim - (b.azim ?? 0)) * w);
        add(acc, 'aim.twist', ((c.aim.twist ?? 0) - (b.twist ?? 0)) * w);
      } else {
        const b = (base.axis[bone] ?? {})[c.axis] ?? 0;
        add(acc, c.axis, (c.deg - b) * c.w);
      }
    }
    for (const [ch, v] of acc) {
      const key = `${bone}|${ch}`;
      let arr = out.get(key);
      if (!arr) {
        arr = new Array(phases).fill(0);
        out.set(key, arr);
      }
      arr[idx] = v;
    }
  }
}

/**
 * 从编译结果里抽出特征。
 *
 * ⚠ 前提：窗口边界就是动作的起止。目前样本全由编译器生成，天然满足；
 *   接真人视频时需要一个「动作分割」把窗口切出来，那是 v1 的事。
 *   窗口没对齐的话，相位比较会整体错位，d 虚高。
 *
 * @param {object} compiled compilePlan 的产物（通常只含一个动作事件）
 * @param {number} [phases] 采样点数
 * @returns {Map<string, number[]>} 键 = `骨骼|通道`，值 = 各相位的 Δ
 */
export function featuresOf(compiled, phases = PHASES) {
  const out = new Map();
  for (const g of compiled.gestures) {
    const t0 = g.t0;
    const t1 = g.t0 + g.dur;
    for (let i = 0; i < phases; i++) {
      const t = t0 + (t1 - t0) * (i / (phases - 1));
      accumulateSample(sampleCompiled(compiled, t * 1000).bones, out, i, phases);
    }
  }
  return out;
}

/**
 * 从**一帧帧骨骼**生成特征 —— 观测侧用的入口。
 *
 * `featuresOf` 吃的是编译器输出（`compiled`），那是"已知这是什么动作"的内部表示；
 * 观测侧只有一串随时间变化的骨骼角度，不知道动作是什么。两者最后都落成
 * 同一张 `Map<"骨|通道", 相位数组>`，这样识别器只有一条路径，模板和观测同构。
 *
 * 重采样到 phases 个相位：观测的帧率（8–60 fps）和模板的相位数是无关的。
 * 帧不够就重复取（等于"这个姿势保持了几帧"），帧太多就跳着取。
 *
 * 为什么单独一个函数而不是给 featuresOf 加分支：
 *   `compiled` 有 t0/dur 可以直接算相位，骨骼帧没有 —— 混在一起写会让
 *   "时间从哪来"这件事变模糊，而这正是之前 phase 采样出过错的地方。
 *
 * @param {Array<Record<string, Array<{axis?:string, deg?:number, aim?:object, w:number}>>>} frames
 *        按时间升序的骨骼帧（`sampleCompiled(...).bones` 的格式）
 * @param {number} [phases]
 * @returns {Map<string, number[]>}
 */
export function featuresOfBones(frames, phases = PHASES) {
  const out = new Map();
  const n = frames?.length ?? 0;
  if (n === 0) return out;

  // 先逐帧摊平：Map<"骨|通道", 该帧的值>。
  // 只在这里用 phases=1 借 accumulateSample 的换算（base pose 扣除、权重建模），
  // 免得把"角度怎么变成特征"这件事再写一遍、两处走偏。
  // 注意 accumulateSample 的输出永远是**数组**（长度 phases），所以取 [0]。
  const keys = new Set();
  const perFrame = [];
  for (let i = 0; i < n; i++) {
    const tmp = new Map();
    accumulateSample(frames[i], tmp, 0, 1);
    perFrame.push(tmp);
    for (const k of tmp.keys()) keys.add(k);
  }

  // 再按帧索引**线性插值**到 phases 个点。
  //
  // 为什么必须插值、不能取最近帧：短动作在低帧率下帧数会少于相位数
  // （nod 0.55 s，软渲染 8 fps 只有 4 帧，而 phases=7）。
  // 取最近帧会让同一个姿势占两个相位、中间没有过渡，
  // 实测 d 从 0.001 涨到 0.063 —— 正好卡在 dMax=0.09 的边缘。
  for (const k of keys) {
    const arr = new Array(phases).fill(0);
    for (let i = 0; i < phases; i++) {
      const x = n === 1 ? 0 : (i / (phases - 1)) * (n - 1);
      const i0 = Math.floor(x);
      const i1 = Math.min(n - 1, i0 + 1);
      const f = x - i0;
      const v0 = perFrame[i0].get(k)?.[0] ?? 0;
      const v1 = perFrame[i1].get(k)?.[0] ?? 0;
      arr[i] = v0 + (v1 - v0) * f;
    }
    out.set(k, arr);
  }
  return out;
}

/**
 * 丢掉「几乎没动」的通道。
 * 只对模板做，不对观测做 —— 观测里的多余小动作（呼吸、重心晃）不该算成「多出来的一类」。
 */export function prune(features, eps = 0.5) {
  const out = new Map();
  for (const [key, arr] of features) {
    if (arr.some((v) => Math.abs(v) >= eps)) out.set(key, arr);
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════
 * 距离
 * ══════════════════════════════════════════════════════════════ */

/**
 * 观测 vs 模板。
 *
 * 两件事决定了这个函数怎么写：
 *
 * 1. **在并集上算，不是只在模板的通道上算。**
 *    只在模板通道上算的话，「她一边挥手一边抖腿」和「她只挥手」会被判成一样，
 *    因为多出来的抖腿根本没进入比较。自检里 200 个随机姿势有 116 个被误判，就是这个原因
 *    —— 单通道模板（比如 tilt_left 只用头 roll）随便撞上一个接近的角度就算命中。
 *
 * 2. **比形状，不比绝对角度 → 用余弦距离。**
 *    直接减角度的话，「小声挥手」和「正常挥手」会差出 0.15 的距离，
 *    足以让 raise_hand/small 被误杀。而幅度本来就不该参与「是哪个动作」的判断 ——
 *    幅度是另一个输出（amp）。余弦只问方向：这条曲线涨落的**模式**像不像。
 *    于是「偏左」和「偏右」是反向的（d=2），「抬手不动」和「抬手来回摆」是正交的（d=1），
 *    而「小幅度挥手」和「大幅度挥手」完全一致（d=0）。
 *
 * @returns {{d: number, coverage: number}} d = 1 − 余弦 ∈ [0,2]；coverage = 模板有多少通道真的看到了
 */
export function distance(observed, template) {
  const keys = new Set([...template.keys(), ...observed.keys()]);
  const phases = Math.max(PHASES, ...[...template.values(), ...observed.values()].map((a) => a.length));

  let dot = 0;
  let normO = 0;
  let normT = 0;
  let tplW = 0;
  let hitW = 0;

  for (const key of keys) {
    const w = channelWeight(key);
    const scale = channelScale(key);
    const root = Math.sqrt(w) / scale;
    const t = template.get(key);
    const o = observed.get(key);

    for (let i = 0; i < phases; i++) {
      const tv = (t?.[i] ?? 0) * root;
      const ov = (o?.[i] ?? 0) * root;
      dot += tv * ov;
      normT += tv * tv;
      normO += ov * ov;
    }

    if (t) {
      tplW += w;
      if (o) hitW += w;
    }
  }

  const coverage = tplW > 0 ? hitW / tplW : 0;
  if (normT === 0) return { d: Infinity, coverage };
  if (normO === 0) return { d: 1, coverage }; // 观测完全静止：与任何动作都正交

  const cos = dot / (Math.sqrt(normO) * Math.sqrt(normT));
  return { d: 1 - Math.max(-1, Math.min(1, cos)), coverage };
}

/** 观测里最大的一处偏移（度）。给 'none' 打分，也用于诊断「这人根本没动」 */
export function activityOf(features) {
  let m = 0;
  for (const arr of features.values()) {
    for (const v of arr) m = Math.max(m, Math.abs(v));
  }
  return m;
}

/** 只保留某些骨的通道 —— 模拟「只看得见头」 */
export function keepBones(features, prefixList) {
  const out = new Map();
  for (const [key, v] of features) {
    const bone = key.slice(0, key.indexOf('|'));
    if (prefixList.some((p) => bone.startsWith(p))) out.set(key, v);
  }
  return out;
}

/** 去掉某些骨的通道 —— 模拟「看不见下半身」 */
export function dropBones(features, prefixList) {
  const out = new Map();
  for (const [key, v] of features) {
    const bone = key.slice(0, key.indexOf('|'));
    if (!prefixList.some((p) => bone.startsWith(p))) out.set(key, v);
  }
  return out;
}
