/**
 * 断句窗口：动作的理解范围跟着一句话走，而不是跟着固定秒数走
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要这个文件
 * ══════════════════════════════════════════════════════════════
 * pipeline.js 的 1.8 s 滚动窗口是**为动作时长**调的：装得下最长的
 * wave(1.5 s)，又不至于把连续两个动作混成一个。它和语言毫无关系。
 *
 * 但自然对话里，手势的解读范围跟话轮/语调单元同步（Kendon 的 gesture
 * phrase、McNeill 的 growth point 都是这个意思）：一句话从起到落，
 * 这段里做的动作才算「配合这句话做的」。人打字花 10 秒、第 2 秒挥了
 * 下手，到第 10 秒提交时那帧早被 1.8 s 窗口冲掉了 —— 正是这个错配。
 *
 * 这里只负责**算边界**，不认骨骼、不碰 DOM、不决策。边界由两个信号给定：
 *   开始输入（focus / 第一次 input / compositionstart）
 *   提交（Enter / 点击发送）
 * 中间换几次输入法、停顿多久，都不切开。
 *
 * ══════════════════════════════════════════════════════════════
 * 诚实的边界
 * ══════════════════════════════════════════════════════════════
 * 现在没有麦克风，「断句」实际是「一次输入提交」的代理信号。真接 ASR
 * 之后，把 begin/end 换成 VAD 的语音起止即可，下游一行都不用改。
 *
 * 默认结算到提交时刻。如果最后一次附加动作还在进行，主流程可延长到收势。
 * 提交时已封存所属动作序号，后续按键不进入这一轮。
 *
 * ══════════════════════════════════════════════════════════════
 * 没有 begin 就不给窗口
 * ══════════════════════════════════════════════════════════════
 * 脚本直接发送纯文字时，没有输入过程就不创建窗口。
 * 语C备注会在提交后实际驱动玩家模型，主流程为其显式开启窗口。
 */

export const TURN_WINDOW = Object.freeze({
  /** 手势常先于开口 0~200 ms，窗口往前伸一点，别把起手切掉 */
  preOnsetSec: 0.2,
  /** 收手常晚于说完 200~400 ms。窗口上界；当前结算不延迟，见文件头 */
  postHoldSec: 0.3,
  /** 硬上限：开着输入框发呆 30 秒，不该把半场动作都算成这一句 */
  maxWindowSec: 8.0,
  /** 帧历史缓冲要比最长窗口再长一点，留渲染帧抖动的余量 */
  maxHistorySec: 10.0,
  maxHistoryFrames: 600,
  /** 综合把握低于这个值，只能当疑问/含糊带过（和 memory.MEMORY 同源） */
  uncertainBelow: 0.55,
  /** 一段里看见的比例低于这个值，就按「没看清」处理 */
  seenRatioBelow: 0.6,
});

/**
 * 纯函数：由起止时刻算窗口。
 *
 * @param {number|null} startedAt 开始输入时刻（秒）；null = 没有输入过程
 * @param {number} endedAt 提交时刻（秒）
 * @param {Partial<typeof TURN_WINDOW>} [cfg]
 * @returns {object|null} { since, until, captureUntil, spanSec, clamped,
 *                          startedAt, endedAt } 或 null
 */
export function windowOf(startedAt, endedAt, cfg = {}) {
  const c = { ...TURN_WINDOW, ...cfg };
  if (startedAt == null || !Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return null;
  // 时间倒退（重放 / 换了时钟）：宁可不结算，也不拿两个时间轴相减
  if (endedAt < startedAt) return null;

  const wantedSince = startedAt - c.preOnsetSec;
  const boundedSince = endedAt - c.maxWindowSec;
  const since = Math.max(wantedSince, boundedSince);
  const until = endedAt + c.postHoldSec;

  return {
    since,
    until,
    /** 默认取到提交时刻，尚未收势的附加动作可由主流程延长。 */
    captureUntil: endedAt,
    spanSec: +(until - since).toFixed(3),
    clamped: wantedSince < boundedSince,
    startedAt,
    endedAt,
  };
}

/**
 * @param {Partial<typeof TURN_WINDOW>} [cfg]
 */
export function createTurnWindow(cfg = {}) {
  /** @type {number|null} 本轮第一次输入的时刻；null = 当前不在输入 */
  let startedAt = null;

  return {
    /** 开始一句话。一次输入过程里会被 focus / input / compositionstart 调多次，只有第一次生效 */
    begin(t) {
      if (startedAt === null && Number.isFinite(t)) startedAt = t;
      return startedAt;
    },
    /** 结束一句话并取窗口。总会清掉 startedAt，避免下一轮串味 */
    end(t) {
      const w = windowOf(startedAt, t, cfg);
      startedAt = null;
      return w;
    },
    /** 放弃本轮（切走 / 清空输入）。compositionend 不算结束，不要调这个 */
    cancel() {
      startedAt = null;
    },
    reset() {
      startedAt = null;
    },
    get state() {
      return { startedAt, active: startedAt !== null };
    },
  };
}
