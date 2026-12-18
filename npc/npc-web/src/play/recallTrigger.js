/**
 * 回想触发器：决定**什么时候**把她记得的事说出口
 *
 * ══════════════════════════════════════════════════════════════
 * 和 brain/recall.js 的分工
 * ══════════════════════════════════════════════════════════════
 *   recall.js       说什么、做什么（记忆 → 合法 plan）
 *   recallTrigger   什么时候说（边沿 / 冷却 / 沉默 / 让位）
 *   memory.js       记得什么（观测 → 片段 / absence / 把握）
 *
 * 本文件不认识台词、不认识骨骼、不碰 DOM，只吃离散的 seen 和一笔
 * pendingRecall，返回一个离散决策或 null。「大脑不在引擎里」在 S3 的写法。
 *
 * ══════════════════════════════════════════════════════════════
 * 三条必须守住的时机规则
 * ══════════════════════════════════════════════════════════════
 * ① 只在 **seen 上升沿**说。人是在「重新看见你」的那一刻才想起
 *    「哎你刚才去哪了」，不是每帧念叨一遍。
 * ② 看不见时**永不**产出决策。让一个看不见你的人说「你刚才走开了」，
 *    等于她凭空知道你离开过 —— 和 §12 的沉默契约是同一条。
 * ③ 冷却 + TTL。连续在视野边界抖动不该刷屏；待回想超过 ttl 就当忘了，
 *    ttl 直接取 gate.js 的 DEFAULTS.ttl，不另写一个 8。
 *
 * ══════════════════════════════════════════════════════════════
 * 和 S2.5 反射抢同一帧怎么办
 * ══════════════════════════════════════════════════════════════
 * 从背后走回正面、同时刚做过动作时，reaction 的 `missed_late` 和这里的
 * `returned` 都想开口。本模块**不自己判断谁优先**：main.js 先跑 reaction，
 * 有决策就 `memory.clearRecall()`，本模块那一帧自然拿不到 recall。
 * 让位逻辑放在接线层，是为了两边都能单独跑断言（见 check-memory 的 E 节）。
 */

import { DEFAULTS } from '../perceive/gate.js';

export const RECALL_TRIGGER = Object.freeze({
  /** 两次回想之间至少隔多久 */
  cooldownSec: 2.0,
  /** 待回想最多留多久 —— 直接复用感知记忆的 TTL，不另起一套常数 */
  ttlSec: DEFAULTS.ttl,
});

export function createRecallTrigger(cfg = {}) {
  const c = { ...RECALL_TRIGGER, ...cfg };
  let prevSeen = false;
  let lastFireAt = -Infinity;

  function reset() {
    prevSeen = false;
    lastFireAt = -Infinity;
  }

  /**
   * @param {object} o
   * @param {number} o.now 秒
   * @param {boolean} o.seen 这一帧门控看不看得见
   * @param {object|null} o.recall memory.pendingRecall（还没被消费）
   * @param {boolean} [o.enabled] 开关「记得刚才」
   * @returns {object|null} 原样带回 recall，另加 kind 供播放层分派
   */
  function update({ now, seen, recall = null, enabled = true }) {
    const isSeen = !!seen;
    let out = null;

    if (enabled && isSeen && !prevSeen && recall) {
      const age = now - recall.at;
      if (age <= c.ttlSec && age >= -0.001 && now - lastFireAt >= c.cooldownSec) {
        out = { ...recall };
        lastFireAt = now;
      }
    }

    // 就算开关关着也要推进 prevSeen：否则重新打开的第一帧会被当成上升沿，
    // 冒出一句几秒前的幽灵回想（§12.4② 踩过同样的坑）。
    prevSeen = isSeen;
    return out;
  }

  return {
    update,
    reset,
    get state() {
      return { prevSeen, lastFireAt, cooldownSec: c.cooldownSec, ttlSec: c.ttlSec };
    },
  };
}
