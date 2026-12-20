/**
 * 打断：把「正在发生的事」一次收干净
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要一个集中入口（三个洞，实测过的）
 * ══════════════════════════════════════════════════════════════
 * 玩家在她说话时再发一句，以前只做了一件事：`tts.cancel()`。
 * 声音停了，但**其他三件还在继续**：
 *
 *   ① **嘴一直张着。** `tts.cancel()` 不回调 `onend`（`play/tts.js`
 *      的注释写明了：打断和说完要分开），而 `lipsync` 只有 `end()` / `stop()`
 *      才会退出激活态。实测（`probe-interrupt-leak.mjs`，喂 4 条边界后掐断）：
 *
 *          t=1200ms  active=true  mouth=aa open=0.92
 *          t=60000ms active=true  mouth=aa open=0.92   ← 一分钟后还张着
 *
 *      也就是说：掐断之后她的嘴定格在最后一个元音上，直到下一句真话的
 *      `onStart` 才被 `begin()` 重置 —— 中间那 2 秒（等新回合的 LLM）
 *      观众看到的是「被打断了还张着嘴不动」。
 *
 *   ② **身体继续演。** `player` 要等下一个计划到达（约 2 s 后）才 `closeLast('cut')`，
 *      这 2 秒里她在对着空气比划一个已经作废的回答。
 *
 *   ③ **「被打断」进不了 prompt。** `player.state.last.outcome === 'cut'` 只在
 *      **下一个计划起播时**才写下来，而那已经晚于新回合的 prompt 定格时刻。
 *      于是 `brain/selfState.js` 里那句「你上一轮的动作被打断了……只演到 x/y 秒」
 *      成了**永远走不到的分支**。在这里 `player.stop()` 之后它就活了 ——
 *      而且说的是真话（身体确实停了）。
 *
 * ══════════════════════════════════════════════════════════════
 * 顺序不是随便排的
 * ══════════════════════════════════════════════════════════════
 *   ① `tts.cancel()`  先断声 —— 这是对方**立刻**能感觉到的一步，也是唯一
 *                      会继续往外吐字的源头。先掐它，后面的收尾才是"静音中收尾"。
 *   ② `lipsync.stop()` 再闭嘴。**不能等 onend**：cancel 不回调它（见上）。
 *   ③ `filler.stop()`  垫音链别再造下一条「嗯」。
 *   ④ `player.stop()`  身体停下并记 `cut`（回灌要用这一笔）。
 *
 * 刻意**不碰** `arbiter`：
 *   · 打断之后她进入"听/想"的状态，身体该留给马上要来的这一轮，不该放反射进来
 *     （反射优先级 2 < 对话 3，本来也抢不到；主动 release 反而是给反射开门）。
 *   · 锁自己会过期（holdMs），不需要这里兜。
 *   这条写在这里是为了防止以后有人"顺手补一句 release"—— 那会把
 *   「打断后她先做反射动作再听你说」变成默认行为。
 *
 * ══════════════════════════════════════════════════════════════
 * 幂等
 * ══════════════════════════════════════════════════════════════
 * 什么都没在发生时 `run()` 直接返回 `{did:false}`，一个副作用都不产生
 * （尤其**不调用** `tts.cancel()`：那会清掉已经排进队列的下一条垫音，
 * 把"刚开口的嗯"变成静音）。连按两下也只掐一次 —— 第二次时四样都已经停了。
 */

/** 保留最近多少条打断事件（面板与真机排查用） */
const KEEP = 20;

/**
 * @param {object} deps
 * @param {() => ({cancel:Function, speaking:boolean}|null)} deps.tts
 * @param {() => ({stop:Function, active:boolean}|null)} deps.lipsync
 * @param {() => ({stop:Function, state:object}|null)} deps.player
 * @param {() => ({stop:Function, phase:string}|null)} deps.filler
 *        ⚠ 四个都是**取值函数**：`main.js` 里垫音链是每回合新建的（`activeFiller`），
 *        传实例就会掐到上一回合的链上。
 * @param {() => number} [deps.now] 毫秒时钟（假时钟用）
 * @param {(ev:object) => void} [deps.onEvent] 每次真掐断后回调（状态栏/日志）
 */
export function createInterrupt(deps = {}) {
  const now = deps.now ?? (() => performance.now());
  const read = (get) => {
    try {
      return typeof get === 'function' ? get() ?? null : null;
    } catch {
      return null; // 取值函数自己炸了不该让打断失败
    }
  };

  const events = [];
  const stats = { runs: 0, interrupts: 0, idle: 0, byReason: {} };

  /**
   * 最近一次被掐断的**台词**（不是动作）。
   *
   * 为什么要单独留一份：`player.state.last` 只说动作被 cut 了，说不出
   * "我上一句话说到第 7 个字"。而给大脑的那一节（`brain/selfState.js` 的
   * `cutLine`）要的正是这个 —— 否则她只能知道"我动作没演完"，
   * 却不知道自己话没说完、对方没听完。
   *
   * `heard` 是对方**实际听到的那几个字**（`lipsync.progress().heard`）—— 不是
   * `text.slice(0, charsSpoken)` 现切，理由见 play/lipsync.js 的 sliceByUnits：
   * 切点可能落在星形平面字符的两个 UTF-16 单元之间。
   *
   * @type {{reason:string, atMs:number, text:string, spokenMs:number, charsSpoken:number, totalChars:number, heard:string}|null}
   */
  let lastCut = null;

  /** 此刻四样各自的活/停（打断前的快照，会进事件与返回值） */
  /** 最近一次被掐断的台词，带 agoSec（相对此刻）。没有就 null */
  function last() {
    if (!lastCut) return null;
    return { ...lastCut, agoSec: Math.max(0, (now() - lastCut.atMs) / 1000) };
  }

  /** 此刻四样各自的活/停 */
  function snapshot() {
    const tts = read(deps.tts);
    const ls = read(deps.lipsync);
    const pl = read(deps.player);
    const fl = read(deps.filler);
    const phase = fl?.phase ?? 'idle';
    return {
      speaking: !!tts?.speaking,
      mouth: !!ls?.active,
      body: !!pl?.state?.playing,
      /* 只有 `running` 算"还在嗯"。
       * `ready` 的意思是"真话已经排进队列，不再续下一条了" —— 这一相位会**一直**
       * 停在链上（回合结束后也不会回到 idle），拿它当活的东西会让"空转时打断"
       * 永远 did:true，还顺手 cancel 一次 TTS。残留的那条垫音由 tts.speaking 覆盖。 */
      filling: phase === 'running',
    };
  }

  /**
   * 掐断。
   * @param {'player'|'manual'|'reflex'} [reason] 谁打断的（只影响记账，不影响动作）
   * @param {{stopBody?: boolean}} [opts] stopBody:false = 只静音、身体继续演
   * @returns {{did:boolean, reason:string, before:object}}
   */
  function run(reason = 'player', opts = {}) {
    const before = snapshot();
    stats.runs += 1;

    const any = before.speaking || before.mouth || before.body || before.filling;
    if (!any) {
      stats.idle += 1;
      return { did: false, reason, before };
    }

    const tts = read(deps.tts);
    const ls = read(deps.lipsync);
    const pl = read(deps.player);
    const fl = read(deps.filler);

    /* 先记下"说到哪儿了"，再掐 —— 掐完 progress 就归零了（stop 会清）。
     * 没有在说的台词（只有动作/垫音）时记 null：那一轮没有"话没说完"这回事。 */
    const speech = before.mouth && typeof ls?.progress === 'function' ? ls.progress() : null;

    tts?.cancel();
    ls?.stop();
    fl?.stop();
    const stopBody = opts.stopBody !== false;
    if (stopBody) pl?.stop();

    const atMs = Math.round(now());
    if (speech && speech.totalChars > 0) {
      lastCut = {
        reason,
        atMs,
        text: speech.text,
        spokenMs: speech.elapsedMs,
        charsSpoken: speech.charsSpoken,
        totalChars: speech.totalChars,
        /* 边界：已出口的那几个字。给 prompt 用，让她能精确说"你听到的是『…』"，
         * 而不是自己数"第 7 个字"是哪个字（长句一定数错）。 */
        heard: typeof speech.heard === 'string' ? speech.heard : null,
      };
    }

    const ev = { reason, atMs, before, stopBody, speech };
    events.push(ev);
    if (events.length > KEEP) events.shift();

    stats.interrupts += 1;
    stats.byReason[reason] = (stats.byReason[reason] ?? 0) + 1;
    try {
      deps.onEvent?.(ev);
    } catch {
      /* 回调坏了不影响已经完成的收尾 */
    }

    return { did: true, reason, before };
  }

  return {
    run,
    snapshot,
    /**
     * 最近一次被掐断的台词，**带 agoSec**（相对此刻）。
     * 没有台词被打断过 / 已经从"最近"里过期 → null。
     * @param {number} [ttlSec] 超过这个年纪就不算"刚刚"了（默认由调用方判断，这里只算 age）
     */
    last,

    /**
     * 取走这份记录（返回并**清空**）。
     *
     * 为什么要有"取走"而不是一直 peek：这句话的处境只对**紧接着的那一轮**有意义。
     * 一直留着会让"3 秒前被打断"在后续每一轮 prompt 里重复出现（她每轮都在
     * 想"我上一句没说完"，像卡住了）。事件列表里另有副本，日志/排查不受影响。
     */
    take() {
      const v = last();
      lastCut = null;
      return v;
    },
    /** 最近的打断事件（新的在后） */
    get events() {
      return events.map((e) => ({
        ...e,
        before: { ...e.before },
        speech: e.speech ? { ...e.speech } : null,
      }));
    },
    stats() {
      return { ...stats, byReason: { ...stats.byReason } };
    },
    reset() {
      lastCut = null;
      events.length = 0;
      stats.runs = 0;
      stats.interrupts = 0;
      stats.idle = 0;
      for (const k of Object.keys(stats.byReason)) delete stats.byReason[k];
    },
  };
}
