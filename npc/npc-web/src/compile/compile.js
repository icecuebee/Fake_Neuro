/**
 * 编译器：校验过的计划 → 可直接播放的轨道
 *
 * 这一层是「语义层 → 参数层」的桥。它只做确定性映射，不含任何 AI：
 *   - 语义 token → 该 token 每条曲线的轴 + 带符号角度（左右符号在这里解析）
 *   - 幅度档 + 个体抖动 → 具体角度
 *   - 情绪 token → 表情权重
 *   - 台词 → 口型音节轨
 *
 * 输出全是纯数据（不含 three.js 对象），所以能在 Node 里跑校验，
 * 见 scripts/check-plan.js。
 */

import { sampleMind } from './mind.js';
import { sampleBody } from './body.js';
import { GESTURES, sampleKeys, BASE_POSE, factorForCurve, curveRole } from './gestures.js';
import { expandEmotion } from './emotions.js';
import { makeMouthTrack, estimateSpeechMs } from './visemes.js';

/**
 * 语义轴 → (真实轴, 左右符号)
 *
 * T-pose 下左右手臂沿 ±R 平举，几何上反对称：
 *   抬右臂 = 绕 F 负转，抬左臂 = 绕 F 正转
 *   右臂向前 = 绕 U 正转，左臂向前 = 绕 U 负转
 * 这张表就是把这些符号一次性钉死的地方。
 */
const AXIS_RESOLVE = {
  pitch: () => ({ axis: 'right', sign: 1 }),
  yaw: () => ({ axis: 'up', sign: 1 }),
  roll: () => ({ axis: 'forward', sign: 1 }),
  lift: (side) => ({ axis: 'forward', sign: side === 'right' ? -1 : 1 }),
  swing: (side) => ({ axis: 'up', sign: side === 'right' ? 1 : -1 }),
  // bend 是骨骼相对轴（随父骨旋转），由 avatar/frame.js 提供，符号已在几何上归一
  bend: () => ({ axis: 'bend', sign: 1 }),

  // ── 真实轴（不做左右符号解析）──
  // 用在需要「左右同向」的地方，比如两只手臂朝同侧摆的抖动
  right: () => ({ axis: 'right', sign: 1 }),
  up: () => ({ axis: 'up', sign: 1 }),
  forward: () => ({ axis: 'forward', sign: 1 }),
};

/** 骨骼名 → 身体侧 */
function sideOfBone(name) {
  if (name.startsWith('right')) return 'right';
  if (name.startsWith('left')) return 'left';
  return 'center';
}

/** 确定性伪随机（同一 seed 每次结果一致，方便复现问题） */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 把基础姿态编译成「静态偏移」。每条曲线恒定，没有 keys。
 * idle 层会把它和呼吸/微动叠在一起。
 */
export function compileBasePose() {
  const bones = {};
  for (const [bone, curves] of Object.entries(BASE_POSE)) {
    const side = sideOfBone(bone);
    bones[bone] = curves.map((c) => {
      // 瞄准式姿势：手臂/腿用 elev+azim(+twist)，直接透传（左/右由 rig 解析）
      if (c.aim) {
        return {
          aim: {
            elev: c.aim.elev ?? 0,
            azim: c.aim.azim ?? 0,
            twist: c.aim.twist ?? 0,
          },
        };
      }
      const r = AXIS_RESOLVE[c.axis];
      if (!r) throw new Error(`基础姿态里 ${bone} 用了未知语义轴 "${c.axis}"`);
      const { axis, sign } = r(side);
      return { axis, deg: c.deg * sign };
    });
  }
  return bones;
}

/**
 * 编译一个校验过的计划。
 *
 * @param {object} plan  validatePlan 产出的 plan
 * @param {object} [opts]
 * @param {Set<string>} [opts.availableExpressions]
 * @param {number} [opts.seed]
 * @param {boolean} [opts.preserveAimKeys] NPC 取用抬臂包络，旧采样与玩家识别保持原值
 * @returns {{
 *   durationMs: number,
 *   speechMs: number,
 *   gestures: Array<object>,
 *   expressions: Array<object>,
 *   gaze: Array<object>,
 *   mouth: Array<object>,
 *   warnings: string[],
 * }}
 */
export function compilePlan(plan, opts = {}) {
  const warnings = [];
  const seed = opts.seed ?? (plan.turn_id * 7919 + 13);
  const rng = mulberry32(seed);
  const available = opts.availableExpressions ?? null;

  const rate = plan.utterance?.prosody?.rate ?? 1;
  const speechMs = estimateSpeechMs(plan.utterance?.text ?? '', rate);

  /* ── 动作 ── */
  const gestures = [];
  for (const ev of plan.timeline ?? []) {
    const def = GESTURES[ev.sem];
    if (!def) {
      warnings.push(`编译期未知 token "${ev.sem}"（校验器应该已经拦下，这是个 bug）`);
      continue;
    }

    // 「不完美模型」：幅度抖 ±8%，起手时间抖 ±30ms。
    // 这一条是拟人度里性价比最高的一环 —— 过于精准的动作反而假。
    const ampJitter = 1 + (rng() - 0.5) * 0.16;
    const timeJitter = (rng() - 0.5) * 0.06;

    // amp 已由校验器拆成两个因子（见 gestures.js 顶部「amp 是什么」）：
    //   pose  姿势到位度 → aim / bend / lift，压缩在 0.85~1.20
    //   swing 摆动幅度   → 其余轴，0.70 / 1.00 / 1.45
    // 具体某条曲线吃哪个，交给 factorForCurve 判（曲线可用 role 覆盖）
    const amp = ev.amp ?? { pose: 1, swing: 1 };
    const poseF = (amp.pose ?? 1) * ampJitter;

    const bones = {};
    for (const [bone, curves] of Object.entries(def.bones)) {
      const side = sideOfBone(bone);
      bones[bone] = curves.map((c) => {
        // 瞄准式：目标姿势不随 amp 缩水，只把「到位度」折进权重（rig 里算）
        if (c.aim) {
          return {
            aim: {
              elev: c.aim.elev ?? 0,
              azim: c.aim.azim ?? 0,
              twist: c.aim.twist ?? 0,
            },
            amp: poseF,
            ...(opts.preserveAimKeys ? { keys: c.keys } : {}),
          };
        }
        const r = AXIS_RESOLVE[c.axis];
        if (!r) {
          warnings.push(`token "${ev.sem}" 里 ${bone} 用了未知语义轴 "${c.axis}"`);
          return { axis: 'right', deg: 0, keys: c.keys };
        }
        const { axis, sign } = r(side);
        // bend / lift 是关节屈曲量，属于「形状」，用 pose 因子；
        // 其余轴是位移，属于「幅度」，用 swing 因子；
        // 曲线自己写了 role 时以 role 为准（见 gestures.js factorForCurve）
        const f = factorForCurve(c, amp);
        return {
          axis,
          deg: c.deg * sign * f,
          keys: c.keys,
          role: curveRole(c), // 带出来，方便自检和调试面板区分「姿势」与「摆动」
        };
      });
    }

    gestures.push({
      ch: ev.ch,
      token: ev.sem,
      t0: Math.max(0, ev.t0 + timeJitter),
      dur: ev.dur,
      amp: amp.swing,
      bones,
    });
  }

  /* ── 表情 ── */
  const expressions = [];
  for (const ev of plan.expression ?? []) {
    if (ev.emotion) {
      const { values, warnings: w } = expandEmotion(ev.emotion, ev.intensity ?? 0.85, available);
      warnings.push(...w);
      if (Object.keys(values).length) {
        expressions.push({ t0: ev.t0, dur: ev.dur, values });
      }
    } else if (ev.keys) {
      expressions.push({ t0: ev.t0, dur: ev.dur, values: { ...ev.keys } });
    }
  }

  /* ── 注视 ── */
  const gaze = (plan.gaze ?? []).map((g) => ({ ...g }));

  /* ── 口型 ── */
  const mouth = makeMouthTrack(plan.utterance?.text ?? '', {
    startMs: 0,
    durationMs: speechMs,
    seed,
  });

  /* ── 总时长 ── */
  let endMs = speechMs;
  for (const g of gestures) endMs = Math.max(endMs, (g.t0 + g.dur) * 1000);
  for (const e of expressions) endMs = Math.max(endMs, (e.t0 + e.dur) * 1000);
  for (const g of gaze) endMs = Math.max(endMs, (g.t0 + g.dur) * 1000);
  const durationMs = Math.round(endMs + 420); // 尾巴，留给动作回到中立

  return { durationMs, speechMs, gestures, expressions, gaze, mouth, warnings };
}

/**
 * 在编译结果上取样，得到一个「参数快照」。
 * 纯函数，播放器和离屏验证都能用。
 *
 * 注意 `deg` 是**从 T-pose 算起的绝对目标角度**，`w` 是这条曲线的权重。
 * 渲染层要自己算 `实际角度 = base + (deg - base) * w`，
 * 其中 base 来自 BASE_POSE。这样「举手」不会被「手臂放下 68°」抵消掉，
 * 同时又能从基础姿态平滑过渡到手势。
 *
 * @param {object} compiled
 * @param {number} tMs 相对计划起点
 * @returns {{
 *   bones: Record<string, Array<{axis: string, deg: number, w: number}>>,
 *   expressions: Record<string, number>,
 *   mouth: { shape: string, open: number } | null,
 *   activeTokens: string[],
 * }}
 */
export function sampleCompiled(compiled, tMs, bodyMs = tMs) {
  const tSec = tMs / 1000;
  const bodySec = bodyMs / 1000;
  const bones = {};
  const active = [];

  for (const g of compiled.gestures) {
    if (bodySec < g.t0 || bodySec > g.t0 + g.dur) continue;
    const p = (bodySec - g.t0) / g.dur;
    active.push(g.token);

    for (const [bone, curves] of Object.entries(g.bones)) {
      const list = (bones[bone] ||= []);
      for (const c of curves) {
        const w = sampleKeys(c.keys ?? [[0, 1]], p);
        if (Math.abs(w) < 1e-4) continue;
        if (c.aim) {
          list.push({ aim: c.aim, amp: c.amp ?? 1, w });
        } else {
          list.push({ axis: c.axis, deg: c.deg, w });
        }
      }
    }
  }

  for (const bridge of compiled.motion?.bridges ?? []) {
    if (bodySec <= bridge.start || bodySec >= bridge.end) continue;
    const u = (bodySec - bridge.start) / (bridge.end - bridge.start);
    const weight = bridge.weight;
    for (const [bone, track] of Object.entries(bridge.tracks)) {
      // 肩先行，手腕跟随。轻微扭曲时间，不改变窗口两端的时刻和零斜率。
      const lag = bone.endsWith('Shoulder') ? -0.16 : bone.endsWith('LowerArm') ? 0.13
        : bone.endsWith('Hand') ? 0.24 : 0;
      const t = u - lag*u*(1-u);
      const k = t*t*t*(10+t*(6*t-15));
      bones[bone] = [
        ...(weight < 1 ? (bones[bone] ?? []).map(c => ({ ...c, w:c.w*(1-weight) })) : []),
        ...track.from.map(c => ({ ...c, w:c.w*weight*(1-k) })),
        ...track.to.map(c => ({ ...c, w:c.w*weight*k })),
      ];
    }
  }

  if (compiled.motion?.body) sampleBody(compiled.motion.body, bodySec, bones, active);
  const expressions = {};
  if (compiled.motion?.mind) sampleMind(compiled.motion.mind, bodySec, bones, active, expressions);
  for (const e of compiled.expressions) {
    if (tSec < e.t0 || tSec > e.t0 + e.dur) continue;
    const p = (tSec - e.t0) / e.dur;
    // 起 180ms 上一个台阶，落 240ms 下来 —— 比线性自然
    const env =
      p < 0.18 / e.dur ? p / (0.18 / e.dur)
        : p > 1 - 0.24 / e.dur ? (1 - p) / (0.24 / e.dur)
          : 1;
    const k = Math.min(1, Math.max(0, env));
    for (const [name, v] of Object.entries(e.values)) {
      expressions[name] = Math.max(expressions[name] ?? 0, v * k);
    }
  }

  let mouth = null;
  for (const m of compiled.mouth) {
    if (tSec >= m.t0 && tSec <= m.t0 + m.dur) {
      mouth = { shape: m.shape, open: m.open };
      break;
    }
  }

  return { bones, expressions, mouth, activeTokens: active };
}

/** 调试用的摘要 */
export function describeCompiled(compiled) {
  return {
    durationMs: compiled.durationMs,
    speechMs: compiled.speechMs,
    gestures: compiled.gestures.map((g) => `${g.token}@${g.t0.toFixed(2)}s/${g.dur}s`),
    expressions: compiled.expressions.map(
      (e) => `${Object.keys(e.values).join('+')}@${e.t0.toFixed(2)}s`,
    ),
    gaze: compiled.gaze.map((g) => `${g.target}@${g.t0.toFixed(2)}s`),
    mouthSyllables: compiled.mouth.length,
    ...(compiled.motion ? { motion: {
      bridges: compiled.motion.bridges.length,
      ...(compiled.motion.mind ? { mind: compiled.motion.mind } : {}),
      body: compiled.motion.body?.map(({ bone, part, keys }) => ({
        bone, part, times: keys.filter(k => k.curves).map(k => k.t),
      })),
      events: compiled.gestures.map(({ token, ch, t0, dur, accent, style, strokes }) =>
        ({ token, ch, t0, dur, accent, style, strokes })),
    } } : {}),
  };
}
