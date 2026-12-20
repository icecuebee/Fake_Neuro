/**
 * 注意的意愿系数：门控说看见了，才允许转头。
 *
 * ══════════════════════════════════════════════════════════════
 * 这一步在补什么
 * ══════════════════════════════════════════════════════════════
 * S1b 之后她会转头，但**无条件转**：你绕到她背后，她照样把脸偏 45°，
 * 面板上明明写着 `out_of_fov`。感知算出来了、画出来了，却没进入行为 ——
 * 「具身」在那时候只是面板上的一个数字。
 *
 * 这里只有一个决定：**目标角要不要乘一个系数**。
 *   want = 0 → 目标就是她自己正前方，头回正
 *   want = 1 → 目标就是玩家，正常跟踪
 * 乘在**目标**上而不是乘在输出上，是因为 headTurn 内部已经有平滑和限速，
 * 需求一变它会自己走出过渡；乘输出则是把已经写好的骨骼瞬间打折，会抖。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么用 seen，不用 attended
 * ══════════════════════════════════════════════════════════════
 * 这两个是不同的问题，混用会把两套设计一起搞坏：
 *   `seen`      视觉上真的存在 —— 决定**能不能看**
 *   `attended`  注意瓶颈选中了谁 —— 决定**在不在看**（同时只有一个人）
 *
 * 转头是前者的后果。余光里有人（seen=true, attended=false）人会转过去看，
 * 这正是 peripheral 该有的样子；用 attended 当判据，余光里有人她就不转头，
 * 那「余光」这一档永远等不到下一次注意转移。
 * 注意瓶颈影响的是**她怎么回应**（S2 之后的事），不是**她朝哪看**。
 */

/**
 * 每一档可见性对应多少意愿。
 *
 * 只有 `seen === true` 的三档（clear / partial / peripheral）拿到非零值，
 * 其余四档是 0。这不是巧合，是**契约**：任何让「看不见也转」的改动
 * 都必须先改 gate 的 seen 定义，否则 `check-attention` 的 B 节会挂。
 */
export const WANT_BY_VISIBILITY = Object.freeze({
  /** 精看锥内、无遮挡：正在看她 */
  clear: 1,
  /** 余光扫到：人会转过去把它看清 —— 不是"别转头"，那是识别器的规则 */
  peripheral: 0.85,
  /** 半挡着：知道那边有人，但看不上细节 */
  partial: 0.7,

  /** 以下都是 seen=false，意愿必须是 0 */
  occluded: 0,
  out_of_fov: 0,
  too_far: 0,
  too_close: 0,
});

export const ATTENTION = {
  byVisibility: WANT_BY_VISIBILITY,

  /**
   * 听到声音的意愿。听觉穿透视野 —— 你站在她背后喊一声，她会转头。
   * 0.6 而不是 1：她知道"那边有动静"，但不知道具体在哪、是谁，
   * 所以是偏过头去听，不是精准地看。超过 clear 的 1 就变成"循声定位"了，
   * 那是另一套东西（声源定位），这里没有。
   */
  heardWant: 0.6,

  /**
   * 意愿上升的时间常数（秒）。注意的**捕获**是快的：
   * 视野里一出现人，0.1 s 内就到位，比头颈自己的 0.16 s 还快一档。
   */
  tauUp: 0.1,

  /**
   * 意愿下降的时间常数（秒）。注意的**脱离**是慢的 ——
   * 这是本文件唯一一个"有实验依据但不好看代码看出来"的参数：
   * 人把注意力从一个目标上撤走需要几百毫秒（attentional disengagement），
   * 所以玩家走出视野时她不会立刻把头弹回来，而是过一会儿才放开。
   *
   * 取 0.6 而不是生理上的 0.3–0.5，是被边界抖动逼出来的：
   * 实测 0.45 时，判定以 12.5 Hz 在"看见/看不见"之间交替（gate 的视野滞回
   * 一旦失效就是这种输入），意愿摆幅 0.127 → 头跟着摆 5.7°，看着像发抖。
   * 0.6 把摆幅压到 0.10（4.5°，和 idle 的呼吸微摆同量级）。
   *
   * 也就是说：这个数**同时**承担"放手要慢"和"抗边界抖动"两件事。
   * 调小它之前先跑 `npm run attention:check` 的 E 节，别只看观感。
   */
  tauDown: 0.6,

  /** 低于这个差就直接吸附，省掉无限逼近的尾巴 */
  snapEps: 0.005,
};

/**
 * 某一帧的意愿（未平滑）。
 *
 * @param {{visibility?: string, seen?: boolean, heard?: boolean}|null|undefined} entry
 *        gate 输出的实体条目。没有实体（场景里没人）时传 null
 * @param {typeof ATTENTION} [cfg]
 * @returns {number} 0..1
 */
export function wantFor(entry, cfg = ATTENTION) {
  if (!entry) return 0;

  // 看不见就不给视觉意愿 —— 不看表，直接排除。
  // 这样即使有人往表里给 occluded 写了非零值，也不会真的转（belt and braces），
  // 但表本身仍会被 check-attention 的 B 节钉住，防止"改表不改语义"。
  const visual = entry.seen ? (cfg.byVisibility[entry.visibility] ?? 0) : 0;
  const audio = entry.heard ? cfg.heardWant : 0;

  // 取 max 而不是相加：同时看见又听见，不会变成"看两倍用力"。
  return Math.min(1, Math.max(visual, audio));
}

/**
 * 带不对称平滑的意愿控制器。
 *
 * 只做一件事：把 12.5 Hz 的离散判定，抹成 60 Hz 下连续的 0..1。
 * 不在这里做"记多久""要不要回头"这类决策 —— 那些需要时间轴，属于下一层。
 */
export function createAttention(cfg = ATTENTION) {
  let want = 0;
  let target = 0;
  let vis = null;

  /**
   * @param {object|null} entry gate 的实体条目
   * @param {number} dt 秒
   * @returns {number} 平滑后的 0..1
   */
  function update(entry, dt) {
    target = wantFor(entry, cfg);
    vis = entry?.visibility ?? null;

    const d = Math.min(0.1, Math.max(0, dt || 0));
    if (d <= 0) return want;

    const diff = target - want;
    if (Math.abs(diff) <= cfg.snapEps) {
      want = target;
      return want;
    }

    const tau = diff > 0 ? cfg.tauUp : cfg.tauDown;
    want += diff * (1 - Math.exp(-d / tau));
    // 数值保险：一阶滤波不该越界，但 dt 异常时也不该把系数放大到 1 以外
    want = want < 0 ? 0 : want > 1 ? 1 : want;
    return want;
  }

  function reset() {
    want = 0;
    target = 0;
    vis = null;
  }

  return {
    update,
    reset,
    get want() {
      return want;
    },
    get state() {
      return {
        want: +want.toFixed(3),
        target: +target.toFixed(3),
        visibility: vis,
      };
    },
  };
}
