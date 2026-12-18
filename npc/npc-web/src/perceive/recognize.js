/**
 * 识别器：姿势特征 → 语义 token，**够不像就拒绝**
 *
 * 为什么识别器不该训模型：
 *   1. 词表是自己定义的 21 类，公开手势数据集（How2Sign / Phoenix）分类维度对不上
 *   2. `gestures.js` 里每个 token 已经写好了目标姿势，那就是现成模板库
 *   3. 零标注、可解释、**改词表自动同步** —— 不会出现「调了角度忘了改识别器」
 * 代价是只能认自己词表里的动作。这不是缺陷，见下面「拒绝规则」。
 *
 * ── 拒绝规则（unknown）──
 * 模板匹配的天性：任何姿势都会被归到**最近**的那一类。
 * 真人会挠鼻子、抱臂、摸手机、擦眼睛 —— 这些不在词表里，
 * 不做拒绝就会全部被硬判成「摊手」。所以宁可说「没看懂」，也不要假装懂。
 *
 * 三条规则，各自一个理由码：
 *
 *   empty    什么都没观测到（视野外 / 遮挡 / 没检测到人）
 *   partial  只看到一小部分身材（比如只有手，看不到头和躯干）→ 样本不足，不作数
 *   no-match 离最近的模板也差太远 → 这是一个词表之外的动作
 *
 * 还有一个**不是拒绝**的返回值：
 *
 *   none     确实看到人了，但她没做动作。这个必须和 empty 分开 ——
 *            前者是视野问题，后者是真实观测，混在一起 NPC 会以为「她没动」等于「我没看见」。
 *            由调用方给 `subjectSeen: true` 来声明人在场，不靠猜。
 *
 * 注意：**margin（像两个）不作为拒绝理由。**
 * 因为 `wave + amp:small` 这种完全合法的输入本来就会把 margin 压小，
 * 拿它拒绝会误杀。margin 只用来打 `ambiguous` 标记，让上层知道「她其实在猜」。
 */

import { GESTURES, GESTURE_TOKENS, resolveAmp } from '../compile/gestures.js';
import { compilePlayerGesture, PLAYER_ACTIONS } from '../compile/playerGesture.js';
import { compilePlan } from '../compile/compile.js';
import { featuresOf, prune, distance, activityOf } from './pose.js';

export const UNKNOWN = 'unknown';

/**
 * 阈值。
 *
 * 全部由 `npm run perceive:check` 标定，不是拍脑袋。当前实测（余弦距离）：
 *   正确识别（21 token × 3 档幅度 × 3 个种子）最大 d = 0.003
 *   加入玩家精细动作后 200 个随机姿势最小 d         = 0.0775
 *   词表外动作「挠鼻子」最近的 d                   = 0.151
 * 保留随机姿势的拒识余量，dMax 取 0.065 —— 离两头都留了余量，
 * 因为真机信号（视频/骨骼带噪声）不会像编译器输出那么干净。
 *
 *   coverageMin  模板有多少通道真的看到，低于这个比例就判 partial
 *   tau          softmax 温度，只影响 conf 的刻度，不影响谁是第一名
 *   ambiguousMargin 第一名和第二名差多少以内算「在猜」。
 *                0.03 是照着 hand_chest / thumbs_up 那一对定的（它们只差 0.029）
 */
export const THRESHOLDS = {
  dMax: 0.065,
  coverageMin: 0.45,
  tau: 0.02,
  ambiguousMargin: 0.03,
};

/** 模板缓存：token → Map<通道, {min,max}> */
const templates = new Map();
const playerTemplates = new Map();
const playerTokens = new Set(PLAYER_ACTIONS.map(a => a.token));

// 同一语义可有两种表演。保留原模板用于旧回放，新增的是标准骨骼轨迹。
function matchMotion(features, token) {
  const original = distance(features, templateOf(token));
  if (!playerTokens.has(token)) return original;
  if (!playerTemplates.has(token)) playerTemplates.set(token, prune(featuresOf(compilePlayerGesture(token, 101))));
  const refined = distance(features, playerTemplates.get(token));
  return refined.d < original.d ? refined : original;
}

/**
 * 某个 token 的模板。
 *
 * 取 **5 个种子的中位数** —— 编译器会给每个动作加 ±8%「不完美抖动」，
 * 单跑一次就等于把某一次的抖动当成了标准答案，中位数能把它平均掉。
 *
 * @param {string} token
 * @returns {Map<string, {min: number, max: number}>}
 */
export function templateOf(token) {
  const hit = templates.get(token);
  if (hit) return hit;

  const def = GESTURES[token];
  if (!def) throw new Error(`模板：词表里没有 token "${token}"`);

  const runs = [];
  for (let k = 0; k < 5; k++) {
    const plan = {
      turn_id: 101 + k * 37,
      intent: 'template',
      self_check: { want_to_convey: ['template'] },
      utterance: { text: '' },
      timeline: [
        // t0 给 0.5 是为了避开「计划起点」边界，不影响窗口形状
        { t0: 0.5, dur: def.dur, ch: def.ch, sem: token, amp: resolveAmp('medium') },
      ],
    };
    runs.push(featuresOf(compilePlan(plan, { seed: 1000 + k * 7 })));
  }

  const keys = new Set();
  for (const r of runs) for (const k of r.keys()) keys.add(k);

  const merged = new Map();
  for (const key of keys) {
    const lists = runs.map((r) => r.get(key)).filter(Boolean);
    // 5 个种子里至少 3 个出现才算稳定通道，避免把某一次的抖动噪声固化成模板
    if (lists.length < 3) continue;
    const n = Math.max(...lists.map((l) => l.length));
    const arr = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const vals = lists.map((l) => l[i] ?? 0).sort((a, b) => a - b);
      arr[i] = vals[Math.floor(vals.length / 2)]; // 逐相位取中位数
    }
    merged.set(key, arr);
  }

  const tpl = prune(merged);
  if (tpl.size === 0) throw new Error(`模板 "${token}" 是空的：这个 token 几乎不动？`);
  templates.set(token, tpl);
  return tpl;
}

/**
 * 识别。
 *
 * @param {Map<string, {min:number, max:number}>} features featuresOf() 的输出
 * @param {object} [opts]
 * @param {string[]} [opts.candidates] 候选 token。有台词时应先筛一遍（见 narrowCandidates）
 * @returns {{
 *   sem: string, conf: number, reason: string, ambiguous: boolean,
 *   d: number, margin: number|null, runnerUp: string|null,
 *   ranked: Array<{token: string, d: number, coverage: number}>,
 * }}
 */
/** 低于这个总偏移量（度）就算「没做动作」。呼吸起伏大约 1~1.5°，抬一根手指也有 3° */
const STATIC_ACTIVITY = 2;

export function recognize(features, opts = {}) {
  const t = { ...THRESHOLDS, ...opts };
  // 'none' 不是一个动作，是「看到了人，但她没动」。它不参与打分，
  // 走下面那条独立判断 —— 否则「没动」会和「像某个动作」放在一起比距离，语义就乱了。
  const candidates = (opts.candidates ?? GESTURE_TOKENS).filter((x) => x !== 'none');
  const empty = !features || features.size === 0;

  // 「没看到人」和「看到人但站着不动」的特征都是空的，但意义完全不同：
  // 前者是视野问题，后者是真实观测。分不清就会把「没看见」当成「她没动」。
  // 由调用方给 subjectSeen（门控或检测器告诉我们人在不在），不靠猜。
  if (empty) {
    if (opts.subjectSeen) return staticResult(0);
    return reject('empty', Infinity, []);
  }

  const activity = activityOf(features);
  if (opts.subjectSeen && activity < STATIC_ACTIVITY) return staticResult(activity);

  const ranked = candidates
    .map((token) => {
      // 实机仅用蒙皮骨模板。没有可用模板时拒识，不退回指令模板猜测。
      const reference = opts.templates?.get(token);
      const { d, coverage } = opts.templates
        ? reference ? distance(features, reference) : { d:Infinity, coverage:0 }
        : matchMotion(features, token);
      return { token, d: Number.isFinite(d) ? d : Infinity, coverage };
    })
    .sort((a, b) => a.d - b.d);

  const best = ranked[0];
  if (!best || !Number.isFinite(best.d)) {
    // 所有候选的通道我们一个都没看到
    return reject('partial', Infinity, ranked);
  }
  // 看不到指根屈曲时，抬臂本身不足以证明玩家在竖拇指。
  if (opts.templates && best.token==='reach_out' && ![...features.keys()].some(k=>k.startsWith('rightHand|')))
    return reject('partial', best.d, ranked);
  if (opts.templates && best.token==='thumbs_up' && !features.has('rightHand|fingerAngle'))
    return reject('partial', best.d, ranked);
  if (best.coverage < t.coverageMin) {
    // 看到了，但只看到一小部分身材，样本不足以判类
    return reject('partial', best.d, ranked);
  }
  if (best.d > t.dMax) {
    return reject('no-match', best.d, ranked);
  }

  const sims = ranked.map((r) => Math.exp(-(Number.isFinite(r.d) ? r.d : 1) / t.tau));
  const sum = sims.reduce((a, b) => a + b, 0);
  const conf = sims[0] / sum;

  const second = ranked[1];
  const margin = second && Number.isFinite(second.d) ? second.d - best.d : Infinity;

  return {
    sem: best.token,
    conf: +conf.toFixed(3),
    reason: 'ok',
    ambiguous: margin < t.ambiguousMargin,
    d: +best.d.toFixed(4),
    margin: Number.isFinite(margin) ? +margin.toFixed(4) : null,
    runnerUp: second?.token ?? null,
    ranked,
  };
}

function reject(reason, d, ranked) {
  return {
    sem: UNKNOWN,
    conf: 0,
    reason,
    ambiguous: false,
    d: Number.isFinite(d) ? +d.toFixed(4) : Infinity,
    margin: null,
    runnerUp: null,
    ranked,
  };
}

function staticResult(activity) {
  return {
    sem: 'none',
    conf: 1,
    reason: 'static',
    ambiguous: false,
    d: +activity.toFixed(4),
    margin: null,
    runnerUp: null,
    ranked: [],
  };
}

/** 观测里最大的一处偏移（度）。给 'none' 打分，也用于诊断「这人根本没动」 */
export { activityOf } from './pose.js';

/**
 * 感知层交给大脑的观测。结构与 `plan.timeline` 同构 ——
 * 编译器和识别器是互逆函数，中间那段连续曲线大脑永远看不见。
 *
 * @param {ReturnType<typeof recognize>} result
 * @param {{t: number, who: string, source?: 'bone'|'video'}} meta
 */
export function toObservation(result, { t, who, source = 'bone' }) {
  return {
    t,
    who,
    sem: result.sem,
    conf: result.conf,
    source: result.sem === UNKNOWN ? 'unknown' : source,
    ambiguous: result.ambiguous,
  };
}

/* ══════════════════════════════════════════════════════════════
 * 有台词时先筛候选（受限分类）
 * ══════════════════════════════════════════════════════════════ */

/**
 * 台词 → 可能的动作集。
 *
 * 这是「对白配合肢体语言」在感知侧的红利：一句话把候选从 21 缩到 3~6，
 * 混淆概率立刻降一个档。表本身是**占位的**，等 T2 的态度对定下来再改成正式版。
 *
 * 注意只能「筛」不能「造」：候选集里没有的动作，再怎么筛也出不来。
 * 这条由自检的 D 节守着。
 */
const HINTS = [
  { when: /不知道|不清楚|没听说|谁知道/, candidates: ['shrug', 'palm_up', 'tilt_left', 'tilt_right'] },
  { when: /真的假的|不信|忽悠|骗/, candidates: ['shake', 'tilt_left', 'lean_back', 'look_away'] },
  { when: /等等|想想|让我想/, candidates: ['look_up', 'tilt_right', 'look_away'] },
  { when: /对|是的|没错|好吧|行/, candidates: ['nod', 'lean_forward', 'thumbs_up'] },
  { when: /再见|走了|下次|拜拜/, candidates: ['wave', 'wave_left', 'nod'] },
  { when: /那边|往那|走过去|在哪儿/, candidates: ['point_forward', 'tilt_left', 'tilt_right'] },
];

/**
 * @param {string} text 对方这句话
 * @param {string[]} [fallback] 匹配不上时用全套词表
 * @returns {string[]} 候选 token
 */
export function narrowCandidates(text, fallback = GESTURE_TOKENS) {
  if (!text) return fallback;
  const out = [];
  for (const rule of HINTS) {
    if (rule.when.test(text)) {
      for (const c of rule.candidates) if (!out.includes(c)) out.push(c);
    }
  }
  // 「没有动作」永远是合法候选：多数时候人说话是不动手的
  if (out.length) return [...out, 'none'];
  return fallback;
}
