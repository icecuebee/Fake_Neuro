/**
 * 位置类反射：距离和遮挡**跨过阈值**的那一刻，让身体先动
 *
 * ══════════════════════════════════════════════════════════════
 * 和 play/reaction.js 是两套东西，别合并
 * ══════════════════════════════════════════════════════════════
 *   reaction.js  手势识别结论的边沿。信号是**离散**的（sem / epoch），
 *                代价是识别器要 362 ms 才稳定，所以它必须"等确认"。
 *   这里         距离 / 遮挡比的边沿。信号是**连续量**跨阈值，没有识别
 *                环节，当帧就能知道 —— 但它是持续态，不是一次性事件，
 *                所以它要的是**滞回 + 冷却**，而不是"等确认"。
 *
 * 硬把两者塞进一个状态机，会让 reaction 里那套精心调过的
 * confirmSec / confirmMinSamples 变成两种语义混在一起，之后再想改
 * 任何一个都得同时考虑另一边。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么这三种反应都不出声
 * ══════════════════════════════════════════════════════════════
 * 人不会每次有人靠近就说「你离我太近了」。被贴到脸上，身体先往后仰，
 * 嘴上什么都不说 —— 说了反而像在赶人。同理，别人退开你只是前倾一下，
 * 看不清你偏头换个角度看。
 *
 * 这三条的台词都是空串（`silent: true`），走的是「只动身体不出声」。
 * 这不只是拟人度：位置变化是高频、低信息量的事件，每次都开口会把
 * 对话淹掉，而且 TTS 一响就要打断她原本在说的话。
 *
 * ══════════════════════════════════════════════════════════════
 * 看不见的时候一条都不许有
 * ══════════════════════════════════════════════════════════════
 * 和 reaction.js 同一条契约，理由也一样：被墙挡住的人不可能知道
 * 对方离自己多近。所以 `seen === false` 时直接返回 null，
 * **并且把内部状态全部复位** —— 不复位的话，从遮挡后面走出来的
 * 第一帧会被判成"刚跨过阈值"，她就会对着一个刚出现的人后仰。
 *
 * 复位还有一个正确的副作用：从墙后走到她脸前（0.8 m），
 * 这一帧是"她第一次看见他，而他就在眼前" —— 那**确实**该后仰。
 *
 * ══════════════════════════════════════════════════════════════
 * armed：身体被占时先记着，空下来立刻动
 * ══════════════════════════════════════════════════════════════
 * 她正在说话时你贴过来，仲裁器会把反射拒掉。如果那一帧就把状态标成
 * "已触发"，她说完话也不会后仰了 —— 而人不是这样：话说完、身体一空，
 * 立刻往后靠。
 *
 * 所以 `armed: false` 时不置 `in*` 标记（下一帧继续试），等到空下来
 * 的那一帧再触发。代价是"会晚"，但晚得对；直接吞掉是错的。
 */

export const PROXIMITY = Object.freeze({
  /**
   * 「太近了」。0.9 m 已经在社交舒适区（1.2 m）里侧，属于压迫感区间。
   * 门控的 minDist 是 0.35 m（再近就"看不清"了），所以这一档仍是 seen。
   */
  closeDist: 0.9,
  /** 退到这么远才算解除。滞回带 0.35 m，防止在阈值上来回抖 */
  closeExit: 1.25,

  /** 「退开了」。2.6 m 约等于两步以外，是"要走了"的距离 */
  awayDist: 2.6,
  /** 回到这么近才算解除 */
  awayExit: 2.1,

  /**
   * 「看不清」。遮挡比超过这个数说明已经有东西挡在前面了。
   * partial 档的实测分布多在 0.3~0.7，取 0.35 只挡掉边缘那点擦碰。
   */
  blockRatio: 0.35,
  /** 遮挡比降回这个以下才算解除 */
  blockExit: 0.15,

  /**
   * 冷却。站在 0.8 m 不动时，如果因为被拒而没有置 `inClose`，
   * 每一帧都会重新判"跨过阈值" —— 冷却就是防这个把日志刷爆。
   * 3 s 是手感值：够长到不连发，够短到走来走去还能再触发。
   */
  cooldownSec: 3.0,
});

/** 同一帧跨过多个阈值时的优先级：越急的越靠前 */
const KIND_ORDER = ['too_close', 'blocked', 'backed_away'];

/**
 * @param {Partial<typeof PROXIMITY>} [cfg]
 */
export function createProximity(cfg = {}) {
  const c = { ...PROXIMITY, ...cfg };

  /** 上一帧的距离 / 遮挡比。只用于 state 展示，判定走的是 in* 标记 */
  let prevDist = null;
  let prevOcc = 0;
  /** 各状态"已经触发过、还没解除"—— 这就是滞回 */
  let inClose = false;
  let inAway = false;
  let inBlocked = false;
  let lastFireAt = -Infinity;

  /**
   * 每个阈值**第一次**被跨过的时刻。
   *
   * 为什么单独记：身体被占（`armed: false`）时这里不产出决策，等能动了
   * 才动。那一段等待是真实延迟，控制延迟指标必须从"跨过阈值那一刻"算起，
   * 不能从"终于能动了那一刻"算 —— 否则指标会把排队时间藏起来。
   */
  const crossedSince = { too_close: null, blocked: null, backed_away: null };

  function reset() {
    prevDist = null;
    prevOcc = 0;
    inClose = false;
    inAway = false;
    inBlocked = false;
    lastFireAt = -Infinity;
    for (const k of Object.keys(crossedSince)) crossedSince[k] = null;
  }

  /**
   * 每帧调用一次。
   *
   * @param {object} o
   * @param {number} o.now 秒
   * @param {boolean} o.seen 门控这一帧看不看得见
   * @param {number|null} o.distance 到对方脸的距离（米）
   * @param {number|null} [o.occludedRatio] 遮挡比 0~1
   * @param {boolean} [o.armed] 身体现在能不能动（仲裁器）。false = 先记着
   * @returns {null | {kind:string, distance:number, occludedRatio:number}}
   */
  function update({ now, seen, distance, occludedRatio = 0, armed = true, allowClose = true }) {
    if (!seen) {
      // 看不见 → 沉默，且**复位**（理由见文件头）。
      // crossedSince 也要清：复位之后"第一次跨过阈值"是下一次看见才发生的事，
      // 留着旧的时刻会让 waitSec 算成"从上次看见时开始等"。
      prevDist = null;
      prevOcc = 0;
      inClose = false;
      inAway = false;
      inBlocked = false;
      for (const k of Object.keys(crossedSince)) crossedSince[k] = null;
      return null;
    }

    const d = Number.isFinite(distance) ? distance : null;
    if (d === null) return null;
    const occ = Number.isFinite(occludedRatio) ? occludedRatio : 0;

    prevDist = d; if(!allowClose)crossedSince.too_close=null;
    prevOcc = occ;

    /* ── 先解除（滞回的另一半）──
     * 解除不受 armed / 冷却影响：退回安全距离就是退回了，
     * 跟身体能不能动没关系。 */
    if (inClose && d >= c.closeExit) inClose = false;
    if (inAway && d <= c.awayExit) inAway = false;
    if (inBlocked && occ <= c.blockExit) inBlocked = false;

    /* ── 记下第一次跨过阈值的时刻（等身体时要用）── */
    if (allowClose && !inClose && d <= c.closeDist && crossedSince.too_close === null) crossedSince.too_close = now;
    if (!inBlocked && occ >= c.blockRatio && crossedSince.blocked === null) crossedSince.blocked = now;
    if (!inAway && d >= c.awayDist && crossedSince.backed_away === null) crossedSince.backed_away = now;

    /* ── 再看有没有跨过阈值 ── */
    const crossed = [];
    if (allowClose && !inClose && d <= c.closeDist) crossed.push('too_close');
    if (!inBlocked && occ >= c.blockRatio) crossed.push('blocked');
    if (!inAway && d >= c.awayDist) crossed.push('backed_away');
    if (!crossed.length) return null;

    // 身体被占 → 不置标记，下一帧继续试（"话说完立刻后仰"）
    if (!armed) return null;
    if (now - lastFireAt < c.cooldownSec) return null;

    const kind = KIND_ORDER.find((k) => crossed.includes(k)) ?? crossed[0];
    if (kind === 'too_close') inClose = true;
    else if (kind === 'blocked') inBlocked = true;
    else inAway = true;

    /* 延迟起点 = 第一次跨过阈值的时刻（可能是刚才，也可能是几秒前
     * 她被对话占着的时候）。没记到就退回这一帧，至少不会算出负数。 */
    const since = crossedSince[kind] ?? now;
    crossedSince[kind] = null;

    lastFireAt = now;
    return { kind, distance: d, occludedRatio: occ, waitSec: Math.max(0, now - since) };
  }

  return {
    update,
    reset,
    /** 调试用：把内部状态摊开 */
    get state() {
      return {
        prevDist,
        prevOcc,
        inClose,
        inAway,
        inBlocked,
        lastFireAt,
        cooldownSec: c.cooldownSec,
        crossedSince: { ...crossedSince },
      };
    },
  };
}
