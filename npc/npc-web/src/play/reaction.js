/**
 * 反射触发器：决定**什么时候**该让角色开口 / 动一下
 *
 * ══════════════════════════════════════════════════════════════
 * 它和 brain/reflex.js 的分工
 * ══════════════════════════════════════════════════════════════
 *   reflex.js  说什么、做什么（词表 → 合法 plan）
 *   reaction.js 什么时候说（边沿 / 去重 / 冷却 / 沉默）
 *
 * 主循环每帧把「门控看见了吗 + 管线认出什么 + 玩家动作播到哪了」喂进来，
 * 这里只返回一个**离散决策**，或者 null。它不认识骨骼、台词、DOM。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么必须做边沿，不能每帧看 recognition
 * ══════════════════════════════════════════════════════════════
 * recognition 是每帧覆写的瞬态量：一次 1.5s 的挥手，窗口滚动期间会
 * 连续十几帧都是 `reason:'ok'`。如果每帧都触发，她会连挥十几次手、
 * 台词被 TTS 打断成叠音。用 `epoch`（gestureInput 每次起播 +1）做去重：
 * **一次起播最多一次反应**，连按两次 1 是两个 epoch、回两次。
 *
 * ══════════════════════════════════════════════════════════════
 * 最重要的一条：看不见的当下，一个字都不许有
 * ══════════════════════════════════════════════════════════════
 * 让一个看不见你的人说「我没看见」，她反而获得了本不该有的信息 ——
 * 具身测试立刻就假了。所以：
 *   · !seen 时**永不**产出决策，只悄悄记一笔 pendingMiss
 *   · 等她重新看见你（seen 的上升沿）才补一句「刚才没瞧见」
 *     这句话在因果上成立：她现在看见你了，但明确说自己之前没看。
 * 这也是 S3 记忆的最小版：记住「刚才有一次没被看见的动作」而已。
 *
 * 四种「没反应」在这里也必须分得开：
 *   看不见           → null（沉默，正确）
 *   看见了没动       → null（没有起播事件，不打扰）
 *   在猜 / 没认出    → unsure / vague（都是**看见之后**的事）
 */

import { REFLEX_KIND } from '../brain/reflex.js';

export const REACTION = Object.freeze({
  /**
   * 认出类结论的**稳定确认**时长。
   *
   * 实测（tmp/react-diag，真浏览器 3fps）：按 1 挥手，
   *   362ms  buf=2  → raise_hand（conf 0.998，同 arm_r 通道、起手只有大臂抬起）
   *   464ms  buf=3  → no-match
   *   685ms  buf=5  → wave（conf 0.999），之后一直稳定
   * 管线的 minFrames:2 挡住了「1 帧」，但挡不住「2 帧起手」。
   * 如果反射见第一个 ok 就演，她会把一次误判当成正式回答，
   * 还用 firedEpoch 锁死整个动作，后面正确的 wave 再也说不出口。
   *
   * 表达层必须比识别器更有耐心：同一个 sem 稳定这么久才开口。
   * 真人也是看清了才回，不会看见半个动作就抬手。
   */
  confirmSec: 0.22,

  /**
   * 同一个结论至少要在**几个独立渲染帧**里都出现。
   *
   * 2026-11-25 加的：场上多了一具等身玩家人形之后，软渲染掉到 ~2fps，
   * 帧间隔 0.33s —— 起手误判的 raise_hand 只要连出 2 帧，
   * 时间差 0.33s 就已经跨过 confirmSec(0.22)，于是她当着人的面回了个
   * 错动作，还用 firedEpoch 锁死整次起播，后面改口成 wave 也说不出口。
   * 纯时间门槛在低帧率下等价于「2 帧就算稳定」，必须再数帧数。
   *
   * 取 3 不取 4：wave 改口后通常只剩 3~4 帧；短动作（nod 0.55s）凑不满
   * 时由下面「动作播完 = 最终结论」兜底，不会永远沉默。
   */
  confirmMinSamples: 3,

  /** 超过这么久没再见到该结论就作废，别拿一个陈旧印象去回应 */
  confirmStaleSec: 1.2,

  /**
   * 补话类反应（后知后觉 / 没看懂）的最短间隔。
   * 认出类不受它限制 —— 每次起播都该回，用 epoch 去重就够了。
   */
  cooldownSec: 1.5,

  /** 「刚才没看见」这笔账最多记多久。再久就不该提了 */
  missTtlSec: 8,

  /**
   * 动作播完之后，再等这么久才判「没看懂」。
   * 低帧率下识别器可能晚一帧才给 ok，抢答会把正确的回声换成"没认出"。
   */
  settleSec: 0.5,
});

/**
 * @param {Partial<typeof REACTION>} [cfg]
 */
export function createReaction(cfg = {}) {
  const c = { ...REACTION, ...cfg };

  /** 最近见过的动作 epoch。null = 还没做过任何动作 */
  let lastEpoch = null;
  /** 已经为哪个 epoch 反应过了。null = 当前 epoch 还没反应 */
  let firedEpoch = null;
  /** {epoch, at, sem}：有一次动作发生时她没看见 */
  let pendingMiss = null;
  /** 动作播完、还没下结论的起始时刻 */
  let vagueSince = null;
  /** {sem, ambiguous, firstAt, lastAt}：正在被确认的认出结论 */
  let candidate = null;
  let prevSeen = false;
  let lastFireAt = -Infinity;

  function reset() {
    lastEpoch = null;
    firedEpoch = null;
    pendingMiss = null;
    vagueSince = null;
    candidate = null;
    prevSeen = false;
    lastFireAt = -Infinity;
  }

  /**
   * 每帧调用一次。
   *
   * @param {object} o
   * @param {number} o.now 秒（和管线同一个输入时钟）
   * @param {boolean} o.seen 门控这一帧看不看得见玩家
   * @param {string|null} o.visibility 档位，只用于随决策带出去显示
   * @param {object|null} o.recognition pipeline.observe 的结论
   * @param {{token:string, epoch:number, active:boolean}|null} o.gesture
   *        当前玩家动作。动作播完后调用方要继续传同一个 epoch 且 active=false，
   *        否则「看了但没认出」永远等不到结算。
   * @returns {null | {kind:string, sem:string|null, visibility:string|null,
   *                   ambiguous:boolean, epoch:number|null}}
   */
  function update({ now, seen, visibility = null, recognition = null, gesture = null }) {
    const epoch = gesture?.epoch ?? null;
    const active = !!gesture?.active;
    const isSeen = !!seen;

    /* ── 新动作起播：本轮去重归零 ── */
    if (epoch !== null && epoch !== lastEpoch) {
      lastEpoch = epoch;
      firedEpoch = null;
      vagueSince = null;
      candidate = null;   // 上一个动作的结论不能串到这一次
      // 起播这一刻没看见 → 记一笔，但**不反应**
      if (!isSeen) pendingMiss = { epoch, at: now, sem: gesture?.token ?? null };
    }

    let out = null;

    /* ── 结论稳定确认 ── */
    // 识别器在起手阶段会改口（见 REACTION.confirmSec 的实测数据）。
    // 只有同一个 sem 反复出现、或者动作已经播完（那就是最终结论），
    // 才允许把它演出来。中途的 no-match 抖动不重置、只暂停计时。
    const ok = recognition?.reason === 'ok'
      && recognition.sem
      && recognition.sem !== 'unknown'
      && recognition.sem !== 'none';

    if (ok && isSeen) {
      if (!candidate || candidate.sem !== recognition.sem) {
        candidate = { sem: recognition.sem, ambiguous: !!recognition.ambiguous, firstAt: now, lastAt: now, samples: 1 };
      } else {
        candidate.lastAt = now;
        candidate.ambiguous = !!recognition.ambiguous;
        candidate.samples += 1;
      }
    } else if (candidate && now - candidate.lastAt > c.confirmStaleSec) {
      candidate = null;
    }

    const ended = epoch !== null && !active;
    // 时间 + 帧数**两道**都要过：低帧率下时间差会骗人（见 confirmMinSamples）。
    // 唯一的例外是动作已经播完 —— 那时窗口里剩下的就是最终结论，
    // 短动作凑不满样本数也得能回声。
    const confirmedByFrames = !!candidate
      && candidate.lastAt - candidate.firstAt >= c.confirmSec
      && candidate.samples >= c.confirmMinSamples;
    const stable = !!candidate && (
      confirmedByFrames || (ended && now - candidate.lastAt <= 0.6)
    );

    /* ── ① 认出来了：最高优先，无冷却，只靠 epoch 去重 ── */
    if (stable && isSeen && epoch !== null && epoch !== firedEpoch) {
      out = {
        kind: candidate.ambiguous ? REFLEX_KIND.UNSURE : REFLEX_KIND.RECOGNIZED,
        sem: candidate.sem,
        visibility,
        ambiguous: candidate.ambiguous,
        epoch,
      };
    }

    /* ── ② 刚才没看见，现在重新看见（seen 上升沿） ── */
    // 排在 ① 后面，且额外要求「这一帧没有 ok」：如果她一转头就看见你在
    // 做动作，那句「刚才没瞧见」就不该再啰嗦 —— 等确认完直接回声。
    if (!out && !ok && isSeen && !prevSeen && pendingMiss
      && now - pendingMiss.at <= c.missTtlSec
      && now - lastFireAt >= c.cooldownSec) {
      out = {
        kind: REFLEX_KIND.MISSED_LATE,
        sem: pendingMiss.sem,
        visibility,
        ambiguous: false,
        epoch: pendingMiss.epoch,
      };
    }

    /* ── ③ 看见了、动作播完了、却一直没认出 ── */
    // 要求 !active：动作还在播时识别器随时可能改口成 ok，不能抢答。
    if (!out && !stable && isSeen && epoch !== null && !active && epoch !== firedEpoch
      && now - lastFireAt >= c.cooldownSec) {
      if (vagueSince === null) vagueSince = now;
      if (now - vagueSince >= c.settleSec) {
        out = {
          kind: REFLEX_KIND.VAGUE,
          sem: gesture?.token ?? null,
          visibility,
          ambiguous: false,
          epoch,
        };
      }
    } else if (active || !isSeen || out) {
      vagueSince = null;
    }

    /* ── 收尾：记账 ── */
    if (out) {
      firedEpoch = out.epoch;
      lastFireAt = now;
      vagueSince = null;
      candidate = null;
      // 现在既然看见了、并且给了反应，那笔「刚才没看见」的账就结清。
      // MISSED_LATE 本身就是那笔账的兑现，同样要清，否则会在下一次
      // seen 上升沿重复补同一句话。
      pendingMiss = null;
    }

    prevSeen = isSeen;
    return out;
  }

  return {
    update,
    reset,
    /** 调试用：把内部状态摊开，别靠猜 */
    get state() {
      return {
        lastEpoch,
        firedEpoch,
        pendingMiss: pendingMiss ? { ...pendingMiss } : null,
        vagueSince,
        candidate: candidate ? { ...candidate } : null,
        prevSeen,
        lastFireAt,
      };
    },
  };
}
