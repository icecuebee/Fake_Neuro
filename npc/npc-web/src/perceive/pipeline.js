/**
 * 感知管线：把「她看见的」接到「她认出的」
 *
 * ══════════════════════════════════════════════════════════════
 * 这个文件存在的唯一理由
 * ══════════════════════════════════════════════════════════════
 * 识别器（`recognize.js`）早就写好了，67 项断言，混淆矩阵也出了。
 * 但它一直**没有任何调用方** —— 门控说"看不见"和识别器说"没认出来"
 * 这两件事没有任何连接，于是"她没反应"到底是哪种原因，谁也说不清。
 *
 * 这里只加一条因果：**看不见 → 不识别**。
 * 你站在她背后做 wave，结果不是 `no-match`（"这动作我不认识"），
 * 而是 `null`（"我根本没看"）。这两种失败在她的世界里完全不同，
 * 在日志里也必须是两行不同的东西。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么用滚动窗口，而不是"动作开始时开、结束时关"
 * ══════════════════════════════════════════════════════════════
 * 因为接真输入（MediaPipe / VMC）时，没有"动作开始"这个事件 ——
 * 只有一串源源不断的骨骼帧。现在用合成动作喂它，是为了让 S2 可验证；
 * 一旦管线依赖"我知道动作什么时候开始"，换成真输入时整条链都得重写。
 *
 * 所以：只吃帧，不知道谁在做什么，靠窗口自己切。
 *
 * ══════════════════════════════════════════════════════════════
 * `visibleBones` 不是装饰
 * ══════════════════════════════════════════════════════════════
 * 门控除了说"看不看得见"，还说"看得见哪些部分"（`visibleBones`：
 * head / chest / hands 三组探针各自通没通）。只看见头的时候，
 * 手部的通道就是**幻觉**，必须丢掉再送识别器 —— 否则会出现
 * "她明明只看到我的脸，却认出我在挥手"这种事。
 */

import { featuresOfBones, dropBones } from './pose.js';
import { recognize } from './recognize.js';
import { TURN_WINDOW } from './turnWindow.js';

/** 结果是谁给的。面板上要把这两条因果链分开显示 */
export const BY = Object.freeze({
  GATE: 'gate',
  RECOGNIZER: 'recognizer',
});

/** 门控侧拒绝的理由码。识别器侧的（empty/partial/no-match/none）原样透传 */
export const GATE_REFUSAL = Object.freeze({
  NO_ENTITY: 'no-entity',
  NOT_SEEN: 'not-seen',
});

export const PIPELINE = {
  /**
   * 观测窗口（秒）。
   *
   * 要装得下最长的动作（wave 1.5 s），又不能长到把两个连续动作混成一个。
   * 1.8 是"1.5 + 一点余量"：留太小会因为最后一帧落在动作尾巴上而丢掉起手，
   * 留太大则连做两个动作时前一个还在窗口里。
   */
  windowSec: 1.8,

  /**
   * 最后一帧有内容的时刻距今超过这个值，就认为"她没在做动作"。
   *
   * 必须自己判，不能等识别器 —— 识别器看的是窗口里的帧，
   * 而窗口不会因为人停下就变空（旧帧还在），于是她会一直"看到"一个
   * 已经结束三秒的挥手。0.35 s ≈ 一个动作的收尾时间。
   */
  holdSec: 0.35,

  /** 缓冲上限（防长时间运行）。180 帧 ≈ 60fps 下 3 秒，够 windowSec */
  maxFrames: 180,

  /**
   * 窗口里至少要有几帧才给结论。
   *
   * 1 帧是一个**没有形状**的姿势：`featuresOfBones` 把 7 个相位全部拉平成同一个值，
   * 余弦距离退化成"这个姿势的向量方向和谁的模板最像"，于是刚按下去的那一帧
   * 会被判成 raise_hand（实测），然后下一帧再改口。宁可口径是"还在看"。
   *
   * 取 2 而不是 3：nod 只有 0.55 s，软渲染 3–8 fps 时整段只有 2–4 帧，
   * 门槛抬到 3 就等于"低帧率下永远认不出点头"。
   */
  minFrames: 2,

  /**
   * S3.5：帧历史的长度，跟「最长断句窗口」同源，不另写第二个 8。
   * 这份缓冲和上面的 `buf` 是两回事：`buf` 是实时识别用的 1.8 s 滚动窗口，
   * 换动作（epoch）就清；`history` 要跨动作保留整段话，绝不能清。
   */
  maxHistorySec: TURN_WINDOW.maxHistorySec,
  maxHistoryFrames: TURN_WINDOW.maxHistoryFrames,
};

/** 从一帧骨骼里取出出现过的骨名（features 的 key 形如 `bone|channel`） */
function bonesOf(features) {
  const out = new Set();
  for (const key of features.keys()) out.add(key.slice(0, key.indexOf('|')));
  return out;
}

/**
 * @param {Partial<typeof PIPELINE>} [cfg]
 */
export function createPipeline(cfg = {}) {
  const c = { ...PIPELINE, ...cfg };

  /** 实时识别的观测缓冲：只存**有内容**的帧（静止帧进来会把动作形状稀释掉） */
  let buf = [];

  /**
   * S3.5 的帧历史：整段话的骨骼帧都留着，供提交时按窗口重算。
   *
   * 与 buf 的三点不同：
   *   · 按 maxHistorySec 裁，不是 1.8 s
   *   · **不被 epoch 清**（一句话里连做两个动作，正是要一起理解的）
   *   · 每帧附带当时的门控可见性，用来算「这段里有多少真看见了」
   */
  let history = [];

  /** 上一次 push 的 epoch（换动作就清窗）。undefined = 调用方不区分动作 */
  let lastEpoch;

  /**
   * 推一帧观测。
   *
   * 空帧（`{}`）表示"她没动"，直接不收 —— 但要靠时间判断"多久没动"，
   * 见 `observe` 里的 `ageSec`。
   *
   * @param {Record<string, Array<object>>} bones 同 `sampleCompiled(...).bones`
   * @param {number} t 秒（和门控同一个时钟）
   * @param {number} [epoch] 动作序号。变了就清空**实时**缓冲（见 gestureInput 里的注释）。
   *        真输入是一串连续的帧、没有"动作开始"，所以可以不传。
   * @param {object} [vis] 这一帧的门控可见性 {seen, visibility, visibleBones, distance}。
   *        只进 history，给 S3.5 的区间重算用；实时识别仍读 observe 当下的门控。
   * @returns {boolean} 这一帧有没有被收下
   */
  function push(bones, t, epoch, vis = null) {
    // 换动作只清 1.8 s 的实时窗口；history 跨动作保留，否则一句话里
    // 连做两个动作时前半段会凭空消失。
    if (epoch !== undefined && lastEpoch !== undefined && epoch !== lastEpoch) buf = [];
    if (epoch !== undefined) lastEpoch = epoch;

    if (!bones || Object.keys(bones).length === 0) return false;

    // 时间倒退 = 换了时钟（重放 / 重置），清掉旧的，别拿两个时间轴相减
    if (buf.length && t < buf[buf.length - 1].t) buf = [];
    if (history.length && t < history[history.length - 1].t) history = [];

    // 采样时就剔除不可见骨骼，之后转身或移开遮挡不能补看过去。
    // 未提供 vis 的离线帧仍由查询时的 gate 决定。
    let hiddenAtSample = [];
    if (vis && !vis.seen) bones = {};
    else if (vis?.visibleBones) {
      const allowed = new Set(vis.visibleBones);
      // 仅保留遮挡的关节名供诊断，绝不缓存未看到的角度。
      hiddenAtSample = Object.keys(bones).filter(name => !allowed.has(name));
      bones = Object.fromEntries(Object.entries(bones).filter(([name]) => allowed.has(name)));
    }
    if (Object.keys(bones).length) buf.push({ t, bones, hiddenAtSample });
    else buf = [];
    while (buf.length && t - buf[0].t > c.windowSec) buf.shift();
    if (buf.length > c.maxFrames) buf.splice(0, buf.length - c.maxFrames);

    history.push({
      t,
      bones,
      epoch: epoch ?? null,
      vis: vis
        ? {
            seen: !!vis.seen,
            visibility: vis.visibility ?? null,
            visibleBones: [...(vis.visibleBones ?? [])],
            distance: vis.distance ?? null,
          }
        : null,
    });
    while (history.length && t - history[0].t > c.maxHistorySec) history.shift();
    if (history.length > c.maxHistoryFrames) history.splice(0, history.length - c.maxHistoryFrames);
    return true;
  }

  function reset() {
    buf = [];
    history = [];
    lastEpoch = undefined;
  }

  /** 一次「什么都没看出来」的结果，字段和后面对齐 */
  function refused(reason, entry, extra = {}) {
    return {
      sem: null,
      by: reason === GATE_REFUSAL.NOT_SEEN || reason === GATE_REFUSAL.NO_ENTITY ? BY.GATE : BY.RECOGNIZER,
      reason,
      conf: 0,
      ambiguous: false,
      d: Infinity,
      margin: null,
      runnerUp: null,
      gate: entry
        ? { visibility: entry.visibility, seen: entry.seen, distance: entry.distance }
        : null,
      hiddenBones: [],
      frames: 0,
      ageMs: null,
      ...extra,
    };
  }

  /**
   * 识一帧。
   *
   * @param {object} p
   * @param {object} p.gateFrame `gate.update()` 的输出
   * @param {string} [p.entityId] 要认谁
   * @param {string[]} [p.candidates] 候选 token（有台词时先用 narrowCandidates 筛）
   * @param {number} [p.now] 秒；不给她就用 gateFrame.t
   * @returns {object} 见上方 `refused` 与下面 recognize 的透传字段
   */
  function observe({ gateFrame, entityId = 'player_1', candidates, now } = {}) {
    const entry = gateFrame?.entities?.find((e) => e.id === entityId);
    if (!entry) return refused(GATE_REFUSAL.NO_ENTITY, null);

    // ★ 这一行就是 S2。
    // 不在视野 / 被完全挡住 / 距离越界 —— 一律不送识别器。
    // 理由码直接用门控的档位（out_of_fov / occluded / too_far / too_close），
    // 和识别器的 no-match 在日志里是不同的事。
    if (!entry.seen) return refused(GATE_REFUSAL.NOT_SEEN, entry, { reason: entry.visibility });

    const t = now ?? gateFrame.t ?? 0;
    const ageSec = buf.length ? t - buf[buf.length - 1].t : Infinity;

    // 看得见，但她没在动：这也是**真实观测**，不是"没看见"。
    // 交给识别器自己判（subjectSeen=true + 空特征 → 'none'），
    // 保持"none 由识别器给"这条唯一的出处。
    if (!buf.length || ageSec > c.holdSec) {
      const r = recognize(new Map(), { subjectSeen: true, candidates });
      return {
        ...r,
        by: BY.RECOGNIZER,
        gate: { visibility: entry.visibility, seen: entry.seen, distance: entry.distance },
        hiddenBones: [],
        frames: 0,
        ageMs: Number.isFinite(ageSec) ? Math.round(ageSec * 1000) : null,
      };
    }

    const features = featuresOfBones(buf.map((b) => b.bones));

    // 帧数不够就**不下结论**。
    // 1 帧的"形状"是所有相位相等的一条平线，和谁都能凑上个余弦，
    // 判出来的东西纯属噪声 —— 那会把"刚按下去"的头 100 ms 变成一次误报。
    if (buf.length < c.minFrames) {
      return refused('pending', entry, { frames: buf.length, ageMs: Math.round(ageSec * 1000) });
    }

    // 只看见一部分身体时，没看见的那些骨的通道是幻觉，丢掉。
    // 用**骨名前缀**匹配（dropBones 的约定），所以这里传完整骨名即可。
    const seenBones = new Set(entry.visibleBones ?? []);
    const hiddenBones = seenBones.size === 0
      ? []
      : [...bonesOf(features)].filter((b) => !seenBones.has(b));

    const gated = hiddenBones.length ? dropBones(features, hiddenBones) : features;
    const r = recognize(gated, { subjectSeen: true, candidates, templates: c.templates });

    return {
      ...r,
      by: BY.RECOGNIZER,
      gate: { visibility: entry.visibility, seen: entry.seen, distance: entry.distance },
      hiddenBones: [...new Set([...hiddenBones, ...buf.at(-1).hiddenAtSample])],
      frames: buf.length,
      ageMs: Math.round(ageSec * 1000),
    };
  }

  /** 区间结论的公共骨架。字段和 observe() 尽量对齐，面板 / 日志不用为它分叉 */
  function windowBase({ since, until, win, candidates }) {
    return {
      sem: null,
      by: BY.RECOGNIZER,
      reason: 'empty',
      conf: 0,
      ambiguous: false,
      gate: null,
      visibility: null,
      seen: null,
      seenRatio: 0,
      frames: 0,
      /** 值与 brain/memory.js 的 CERTAINTY 同口径；check-fusion.js 会断言两者一致 */
      certainty: null,
      window: {
        ...(win ?? {}),
        since,
        until,
        captureUntil: win?.captureUntil ?? until,
        spanSec: +(until - since).toFixed(3),
        clamped: win?.clamped ?? false,
      },
      candidates: candidates ?? null,
      segments: [],
    };
  }

  /**
   * S3.5：按一句话的断句窗口，把这段时间里的动作**重新结算一次**。
   *
   * 和 observe() 的关系：observe 是每帧跑的实时识别（S2.5 反射、S3 记忆、
   * 所有旧的端到端断言都依赖它，一行没改）；这里只在提交一句话时额外跑一次，
   * 取的是 history 而不是 1.8 s 的 buf —— 打字十秒前做的动作还在。
   *
   * 输出仍然是**离散结论**（sem / conf / 可见性 / 认知档），
   * 骨骼帧、角度、连续特征一个都不出这个模块。LLM 只拿到这段文字结论。
   *
   * @param {object} p
   * @param {number} p.since 窗口起点（秒）
   * @param {number} p.until 窗口上界（秒，含 postHold）
   * @param {number} [p.now] 结算时刻；取帧只到 min(until, now)
   * @param {object} p.gateFrame 结算时刻的门控帧（veto + visibleBones）
   * @param {string} [p.entityId]
   * @param {string[]} [p.candidates] narrowCandidates(text) 的结果
   * @param {Set<number>} [p.epochs] 提交时属于本句的动作序号，省略时使用窗口内所有帧
   * @param {object} [p.win] 原样带进日志的窗口对象（含 clamped / startedAt…）
   */
  function observeWindow({
    since, until, now, gateFrame, entityId = 'player_1', candidates, win, epochs, offsets,
  } = {}) {
    const s = Number.isFinite(since) ? since : 0;
    const u = Number.isFinite(until) ? until : s;
    const cap = Math.min(u, Number.isFinite(now) ? now : u);
    const base = windowBase({ since: s, until: u, win, candidates });

    const entry = gateFrame?.entities?.find((e) => e.id === entityId);
    if (entry) {
      base.gate = { visibility: entry.visibility, seen: entry.seen, distance: entry.distance };
    }

    const frames = history.filter(f => f.t >= s && f.t <= cap && (!epochs || epochs.has(f.epoch)));
    base.frames = frames.length;
    base.window.frames = frames.length;

    /* 门控否决在最前面：看不见的当下，连窗口里曾经看见的帧也不许拿来猜。
     * 背后说话时听觉是全向的（heard），但「他做了什么动作」必须是不知道。 */
    if (!entry) {
      base.by = BY.GATE;
      base.reason = GATE_REFUSAL.NO_ENTITY;
      return base;
    }
    if (!entry.seen) {
      base.by = BY.GATE;
      base.reason = entry.visibility ?? GATE_REFUSAL.NOT_SEEN;
      base.visibility = entry.visibility;
      base.seen = false;
      return base;
    }
    if (!frames.length) return base;

    base.visibility = entry.visibility;
    base.seen = true;

    const withVis = frames.filter((f) => f.vis);
    // 门控还没产出 vis 的帧不因缺数据受罚；上面的 veto 已经兜住了「没看」
    base.seenRatio = withVis.length
      ? +(withVis.filter((f) => f.vis.seen).length / withVis.length).toFixed(3)
      : 1;

    /* 按 epoch 分段：一句话里连按 1 再按 2，不该揉成「半挥手半点头」。
     * 真输入没有 epoch（key=null），连续帧自然合成一段。 */
    const groups = [];
    for (const f of frames) {
      if (!Object.keys(f.bones).length) continue;
      const key = f.epoch ?? null;
      const last = groups[groups.length - 1];
      if (!last || last.key !== key) {
        groups.push({ key, frames: [f], t0: f.t, t1: f.t });
      } else {
        last.frames.push(f);
        last.t1 = f.t;
      }
    }

    const seenBones = new Set(entry.visibleBones ?? []);
    for (const g of groups) {
      const features = featuresOfBones(g.frames.map((f) => f.bones));
      const hidden = seenBones.size === 0
        ? []
        : [...bonesOf(features)].filter((b) => !seenBones.has(b));
      const gated = hidden.length ? dropBones(features, hidden) : features;
      const r = recognize(gated, { subjectSeen: true, candidates, templates: c.templates });
      const recorded = frames.filter(f => f.epoch === g.key && f.vis);
      const visible = recorded.length ? recorded.filter(f => f.vis.seen).length / recorded.length : 1;
      base.segments.push({
        seenRatio: visible,
        limited: g.frames.some(f => ['partial', 'peripheral'].includes(f.vis?.visibility)),
        epoch: g.key,
        t0: +g.t0.toFixed(3),
        t1: +g.t1.toFixed(3),
        frames: g.frames.length,
        // recognize 拒绝时 sem 是 'unknown' 字符串，别把它当一次认出（S2 踩过）
        sem: r.reason === 'ok' ? r.sem : null,
        conf: r.conf,
        reason: r.reason,
        ambiguous: r.ambiguous,
      });
    }
    base.window.segments = base.segments.length;

    const ok = base.segments
      .filter((x) => x.reason === 'ok' && x.sem && x.sem !== 'none')
      .sort((a, b) => b.conf - a.conf || b.frames - a.frames);
    const clear = x => !x.ambiguous && x.conf >= TURN_WINDOW.uncertainBelow && !x.limited
      && x.seenRatio >= TURN_WINDOW.seenRatioBelow && x.frames >= 2;
    const best = ok.find(clear) ?? ok[0] ?? null;

    if (!best) {
      base.reason = base.segments.some((x) => x.reason === 'none')
        ? 'none'
        : (base.segments[0]?.reason ?? 'empty');
      return base;
    }

    base.reason = 'ok';
    base.sem = best.sem;
    base.conf = best.conf;
    base.ambiguous = best.ambiguous;
    /* 认知档和 S3 同口径：余光/半遮挡/在猜/把握低/看得少/只有 1 帧，
     * 一律降级成「没看清」，不许比感知更确定。 */
    const vague = base.ambiguous
      || base.visibility === 'peripheral' || base.visibility === 'partial'
      || base.conf < TURN_WINDOW.uncertainBelow
      || base.seenRatio < TURN_WINDOW.seenRatioBelow
      || !clear(best);
    // 置信度只决定是否采信，不改变时间顺序。模糊片段不混入清晰序列。
    const observed = vague ? [] : base.segments.filter(x => x.reason === 'ok' && x.sem && clear(x));
    base.sequence = observed.map(x => x.sem);
    // 仅为真实认出的片段对齐对白。被遮挡或未认出的动作不生成位置提示。
    if (offsets?.size && observed.length) base.offsets = observed.map(x => offsets.get(x.epoch) ?? null);
    base.certainty = vague ? 'glimpsed' : 'observed';
    return base;
  }

  return {
    push,
    observe,
    observeWindow,
    reset,
    get frames() {
      return buf.length;
    },
    /** 区间重算可用的历史帧数，排查「窗口里为什么是空的」时最直接 */
    get history() {
      return history.length;
    },
    get state() {
      return { frames: buf.length, history: history.length, windowSec: c.windowSec };
    },
  };
}
