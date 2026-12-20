/**
 * 回合号：让「过期的回合」自己发现过期
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要它（不是"多此一举的序号"）
 * ══════════════════════════════════════════════════════════════
 * 一个回合不是一次函数调用，它是一条**异步长链**：
 *
 *     提交 → LLM 流式（1.4–2.3 s）→ 校验 → 编译 → 起身 + 出声（2–5 s）
 *
 * 玩家在这条链的任何一段都可能再发一句（项目明确允许打断）。以前的做法
 * 是 `if (busy) tts.cancel()` —— 只掐了"声音"，没掐"回合"：
 *
 *   · 旧回合的 `await brain.think()` 照样返回，接着 `player.play(旧计划)`，
 *     于是**她的身体开始演一个已经被作废的回答**，而新回合还在想
 *   · 更糟的次序：旧回合的 LLM 比新回合快回来时，屏幕上先出现旧答案
 *   · 流式早播那段 `onPartial` 也会继续把**旧回合**的台词送进 TTS
 *
 * 这些都不是"偶发的时序问题"，是**没有回合号**的必然结果：长链上每一段
 * 都只能靠 `busy` 猜自己是不是还活着，而 `busy` 分不清"我在跑"和
 * "我是最新那一轮"。
 *
 * ══════════════════════════════════════════════════════════════
 * 用法（三个点，缺一个就漏）
 * ══════════════════════════════════════════════════════════════
 *   const my = turns.open();            // 提交那一刻领号，同时让旧回合过期
 *   ...
 *   if (!turns.isCurrent(my)) return;   // 每个"要产生外部效果"的地方都问一次
 *                                       // （早播、播放、开口、写日志）
 *
 * 判据是 `id > 0 && id === current`：0 是"从没领过号"的哨兵，任何 hand-made
 * 的 0 都不该被当成当前回合（旧的 `turn_id: 0` 是反射/回想用的，别混）。
 */

export function createTurns() {
  let seq = 0;
  let current = 0;
  let controller;

  return {
    /** 开一个新回合。返回它的号；此前所有在飞的回合就此过期 */
    open() {
      seq += 1;
      current = seq;
      controller?.abort();
      controller = new AbortController();
      return current;
    },

    /** 这个号还是最新的吗。0 永远不是（哨兵） */
    isCurrent(id) {
      return typeof id === 'number' && id > 0 && id === current;
    },

    /** 作废当前回合，且不接替（手动打断：没有新回合要接） */
    invalidate() {
      seq += 1;
      current = 0;
      controller?.abort();
      controller = null;
      return seq;
    },

    /** 当前有效回合号（0 = 没有在跑的回合） */
    get signal() { return controller?.signal; },
    get current() {
      return current;
    },

    /** 开过多少个回合（日志/面板用） */
    get opened() {
      return seq;
    },
  };
}
