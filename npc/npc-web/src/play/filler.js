/**
 * P4 垫音调度：把「等模型」的那 1–2 s 补成连续的犹豫声
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么要单独成模块
 * ══════════════════════════════════════════════════════════════
 * 原来这段逻辑是 main.js 里的一个递归：播一句「嗯……」，播完了若真话还没
 * 回来，再播一句，**最多两句**。真机上听到的是「嗯……」→「嗯」→ 静默几百
 * 毫秒 → 真话。两个问题都不是"多播几句"能解决的：
 *
 *   ① **覆盖不够**。两句加起来约 1 s，而 LLM 实测 P50 2.0 s
 *      （见 `WorkBuddyVersion/10-延迟拆解`）。垫音先播完，剩下那段纯静音，
 *      比不垫更像掉线 —— 因为「嗯」建立起来的是"她在想"的预期，
 *      然后这个预期被一秒的空白打断。
 *
 *   ② **长句会把真话顶后**。垫音和真话在 speechSynthesis 里是**同一条队列**，
 *      真话只能排在前一句后面（`queue:true` 的意义就在这，见 play/tts.js）。
 *      所以垫音越长，真话启动得越晚：一句「嗯……让我想想」（≈1.5 s）如果在
 *      第 1.4 s 才排上，真话要白等 1 s 才轮到。
 *
 * 于是定下两条约束，这个模块就只是把约束写成代码：
 *
 *   1. **每条都短**（≤ 0.8 s）。真话回来时，最多余下 0.8 s 的尾巴要等。
 *      短句 + 多条的听感是「嗯。那个……嗯……就是……」，像真的在斟酌；
 *      长句 + 少条的听感是「让我想想——」被掐断或者顶住真话。
 *   2. **一直不断**。预算（默认 3.0 s）之内一条接一条，宁可多犹豫两声，
 *      也不留静音。超出预算说明模型真卡住了，这时候安静下来比一直哼更像
 *      正常人，也更不容易让人以为是故障。
 *
 * 职责边界：这里不管「什么时候该开口」——那是 main 的事（提交即 `start()`，
 * 计划到了 `markSpeechReady()`）。这里只管：**在允许说话的时间窗里让队列
 * 一直有声音**，并记下「最后一条垫音结束的时刻」（`stats.idleAt`），
 * 让 main 能算出垫音尾 → 真话首声之间的那道缝。
 */

/**
 * 垫音词表：**由短到长再由长回短**，避免连着三个「嗯」。
 *
 * `ms` 是实测量级（Chrome zh-CN，rate 1.02），不是精确值 —— 这个模块只拿它
 * 算预算够不够，不拿它对齐时间（对齐时间靠 `speak()` 的 onend）。
 * 「……」在 SAPI 里是一个真实停顿，所以「那个……」比「那个」长一截。
 */
export const FILLER_POOL = [
  { text: '嗯', ms: 300 }, // 开口第一声：短，模型很快答复时也只赔 0.3 s
  { text: '那个……', ms: 800 },
  { text: '嗯……就是……', ms: 700 },
  { text: '唔……', ms: 500 },
  { text: '嗯……', ms: 650 },
];

/**
 * 预算。定这么个数是两件事的和：
 *   LLM 实测 P50 2.02 s（§10）+ 引擎起播 ~0.1–0.3 s，再留一点余量。
 * 前四条累计 2.3 s，第五条到 2.95 s —— 也就是 P50 到 P80 这一段都有声音盖着。
 *
 * 2026-12-09 01:23 由 2800 调到 3000：真机上 1958 ms 那一次垫到第 4 条、
 * 真话被顶后 0.39 s，听感偏密；放宽预算的意义是**慢回合（2.3 s 以上）不再
 * 断声**，代价是那一类回合的最后一声更长。P50 回合的条数不变（仍是 4 条）。
 */
export const FILLER_BUDGET_MS = 3000;

/** 硬上限：预算之外的第二道保险，防递归失控（预算算错时不至于一直「嗯」）。 */
export const FILLER_MAX = 5;

/**
 * 创建一条垫音链。
 *
 * @param {object} o
 * @param {(text:string, opts:{onStart?:Function}) => Promise<void>} o.speak
 *   真正发声的函数。**不要传 `queue:true`**：新回合的第一条垫音要能把上一轮
 *   还没播完的真话掐掉（见 main 里 `busy` 的处理），这和 tts 的默认行为一致。
 * @param {number} [o.budgetMs]  超过这个时长就不再续垫
 * @param {number} [o.maxCount]  最多几条
 * @param {Array<{text:string,ms:number}>} [o.pool] 词表
 * @param {() => boolean} [o.enabled] 运行时开关（`tts.enabled`）；返回 false 则一条不播
 * @param {() => number} [o.now] 时钟（测试注入）
 * @param {() => void} [o.onFirstSound] 第一条垫音**真的出声**时回调一次
 */
export function createFillerChain(o = {}) {
  const {
    speak,
    budgetMs = FILLER_BUDGET_MS,
    maxCount = FILLER_MAX,
    pool = FILLER_POOL,
    enabled = () => true,
    now = () => performance.now(),
    onFirstSound,
  } = o;

  // 令牌：同一实例被 start() 重新拉起来时，上一代的 .then 必须自己失效，
  // 否则旧链会在新回合里接着「嗯」（和 main 里 fillerTurn 是同一个道理）。
  let token = 0;
  /** idle | running | ready | stopped */
  let phase = 'idle';
  let startedAt = 0;
  let count = 0;
  let lastEndAt = null;
  let idleAt = null;
  let firstSound = false;

  function kick(my) {
    if (my !== token || phase !== 'running') return;

    const elapsed = now() - startedAt;
    if (count >= maxCount || elapsed >= budgetMs) return;

    // 词表用完就停在最后一条上循环（不会越界，也不会突然静音）
    const item = pool[Math.min(count, pool.length - 1)];
    count += 1;
    idleAt = null; // 有声音在队列里了，"空"的时刻作废

    let p;
    try {
      p = speak(item.text, {
        onStart: () => {
          if (my !== token || firstSound) return;
          firstSound = true;
          try {
            onFirstSound?.();
          } catch (e) {
            /* 回调里炸了不该带走整条链 */
          }
        },
      });
    } catch (e) {
      p = Promise.resolve(); // speak 同步抛（引擎没起来）→ 当作"这条没播"
    }

    Promise.resolve(p)
      .catch(() => {})
      .then(() => {
        if (my !== token) return;
        lastEndAt = now();
        idleAt = lastEndAt;
        // 真话还没交给 TTS 吗？交给了就到此为止
        kick(my);
      });
  }

  return {
    /** 开始垫（提交那一刻）。重复调用只生效一次。 */
    start() {
      if (phase === 'running') return;
      token += 1;
      phase = 'running';
      startedAt = now();
      count = 0;
      lastEndAt = null;
      idleAt = null;
      firstSound = false;
      if (!enabled()) {
        phase = 'idle';
        return;
      }
      kick(token);
    },

    /** 真话已经排进队列：当前这条播完就不要再续了。 */
    markSpeechReady() {
      if (phase === 'running') phase = 'ready';
    },

    /** 作废（新回合抢占 / 关语音）。已经排上的那条不会被打断，但不再续。 */
    stop() {
      token += 1;
      phase = 'stopped';
    },

    get phase() {
      return phase;
    },

    get stats() {
      return {
        count,
        startedAt,
        lastEndAt,
        /** 最后一条垫音结束的时刻；null = 队列里还有声音 / 还没开始 */
        idleAt,
        /**
         * 垫音尾 → 某个时刻的间隙（ms）。null = 量不到（队列里有声音，
         * 或压根没垫）。真话 onstart 时调它，就是"衔接缝"。
         */
        seamAt(t) {
          return idleAt == null ? null : Math.max(0, Math.round(t - idleAt));
        },
      };
    },
  };
}
