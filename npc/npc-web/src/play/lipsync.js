/**
 * 口型跟随：由 TTS 的**逐词边界事件**驱动，不再按估算时长铺开
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么必须换掉"按估算时长铺开"
 * ══════════════════════════════════════════════════════════════
 * 旧做法（compile/visemes.js 的 buildMouthTrack）把音节均匀铺在
 * `estimateSpeechMs(text)` 上。这个估时按 205 ms/音节算，实测 SAPI 说
 * 「你今天看起来有点累，是不是没睡好？」：
 *
 *     估算 3425 ms · 实测 4745 ms · 轨道在 3137 ms 就结束了
 *
 * 也就是**最后 1.6 秒嘴是闭着的，而声音还在响**。这不是"精度不够"，
 * 是"整段没有口型"。即使总时长估对了，句中的字也会逐字累积偏移。
 *
 * 实测 SAPI 的 onboundary（Windows 音色 Huihui / Yaoyao / Kangkang）会
 * **逐字**报 charIndex + charLength。同一句连说三次，第 2、3 次的逐字时刻
 * 差 ≤ 4 ms —— 是音频时间，不是事件派发时间（变速实验也验证了这一点）。
 * 所以真正的问题只剩一个：**什么时候张哪个口**，而这个引擎已经告诉我们了。
 *
 * ══════════════════════════════════════════════════════════════
 * 这一层做的事
 * ══════════════════════════════════════════════════════════════
 *   begin(text)             —— 开口那一刻（TTS onstart）建时间原点
 *   word(charIndex, len)    —— 边界到了：上一个词在此刻结束，这一段从此刻开始
 *   end()                   —— 说完：把最后一段收尾
 *   sample(nowMs)           —— 当前该张什么口
 *
 * 两条必须处理的：
 *   1. **当前词的结束时刻还不知道**（要等下一个边界）。所以正在说的那一段
 *      边按"字数 × 估时"切，等下一条边界来了再坐实。这样既不卡住，
 *      又不会让已经过去的词继续变形。
 *   2. **标点没有边界**（实测 `，` `？` 都不报）。它们本来就不该有口型，
 *      但要说清"漏报标点"不是丢事件。
 *
 * 已知的、没解决的：
 *   - 第一个边界比 onstart 晚约 200~400 ms（引擎冷启动 + 派发延迟）。
 *     这一层把口型锚在**第一个边界**上，所以句首那一小段可能偏晚。
 *     宁可从第一个边界开始，也不要用一个不确定的原点把整句推歪。
 *   - boundary 是 Chromium 在**主线程**派发的，主线程一忙就会晚到。
 *     实测空闲时抖动 ≤ 4 ms；重负载下会变差，这个量在 lipsync:ab 里报。
 */

import {
  shapeForChar,
  isSilentChar,
  prewarmMouth,
  MS_PER_SYLLABLE,
} from '../compile/visemes.js';

/** 词与词之间的过渡时长：开口形状换得太硬会像机器人 */
const TRANSITION_MS = 45;
/** 单个字最长占多长（防止最后一段无限拉长） */
const MAX_CHUNK_MS = 900;

/**
 * @param {object} [opts]
 * @param {() => number} [opts.now] 毫秒时钟（注入是为了自检塞假时钟）
 * @param {number} [opts.seed]
 */
/**
 * 按 **UTF-16 单元** 切一段文本，且**不切在代理对中间**。
 *
 * SAPI 报的 charIndex 是 UTF-16 单元口径（见 compile/visemes.js 里 syllabify 的注释），
 * 所以切点也可能落在星形平面字符的两个单元之间。落到那种位置时让给下一半 ——
 * 那个字其实还没说完，把它算作"已听到"会让 prompt 里出现一个孤立代理，
 * 不但乱码，还会让她误判边界。
 *
 * @param {string} text
 * @param {number} n UTF-16 单元数
 * @returns {string}
 */
export function sliceByUnits(text, n) {
  const s = String(text ?? '');
  const k = Math.max(0, Math.min(s.length, Math.trunc(Number(n) || 0)));
  if (k === 0) return '';
  const last = s.charCodeAt(k - 1);
  const isHighSurrogate = last >= 0xd800 && last <= 0xdbff;
  return s.slice(0, isHighSurrogate ? k - 1 : k);
}

export function createLipsync(opts = {}) {
  const now = opts.now ?? (() => performance.now());
  const seed = opts.seed ?? 1;

  /** 当前这轮说话：文本与时间原点 */
  let text = '';
  let originAt = 0;
  let active = false;
  let ended = false;

  /** 已坐实的段（有明确起止） */
  /** @type {Array<{fromMs:number,toMs:number,shape:string,open:number}>} */
  let done = [];
  /** 正在说、结束时刻还未知的那一段 */
  /** @type {{fromMs:number, shapes:Array<{shape:string,open:number}>}|null} */
  let pending = null;

  /** 上一个口型：避免连续两个相同形状 */
  let prevShape = 'aa';

  const stats = {
    begins: 0,
    words: 0,
    /** 越过前一条边界（charIndex 回退）被忽略的次数 */
    outOfOrder: 0,
    /** 没等到下一条边界就被 end 收尾的次数 */
    closedByEnd: 0,
    /** 实际用了多少段 */
    segments: 0,
    /** 边界里报过的字长累加 = 已经"说出"多少字（打断时用来算听到多少） */
    charsSpoken: 0,
    /** 这些段里，形状有依据（查韵母表）的个数 */
    pinyin: 0,
    /** 这些段里，形状是哈希兜底的个数 */
    guess: 0,
    /** 首条边界相对 onstart 的滞后（文本锚点的已知误差） */
    firstBoundaryLagMs: null,
    /** 最后一个边界相对 onstart 的时刻；和总时长的落差说明句尾有多少空白 */
    lastBoundaryMs: null,
  };

  /* 每轮说话都要归零的计数。`begins` 例外 —— 它是累计值（这个页面说过几次话），
   * 其余都是"这一句"的量：首条边界滞后、丢了几条边界，混着算就没有意义。 */
  function resetCounts() {
    stats.words = 0;
    stats.outOfOrder = 0;
    stats.closedByEnd = 0;
    stats.segments = 0;
    stats.charsSpoken = 0;
    stats.pinyin = 0;
    stats.guess = 0;
    stats.firstBoundaryLagMs = null;
    stats.lastBoundaryMs = null;
  }

  function reset() {
    done = [];
    pending = null;
    prevShape = 'aa';
    ended = false;
    resetCounts();
  }

  /**
   * 开口。以此刻为时间原点 —— 传的是 TTS 的 onstart，不是 speak() 调用时刻：
   * 引擎从被调用到真的出声有 30~300 ms，差这段口型就会整体提前。
   * @param {string} t 这一轮要说的台词
   * @param {number} [atMs] 原点（默认取 now()）
   */
  function begin(t, atMs) {
    text = String(t ?? '');
    /* 台词到手的这一刻先去拉星形平面（B–I + G/H）的口型片：若有生僻字/名用字，
     * 等第一条边界（约 300 ms 后）到来时那 4 KB 一般已经就位。
     * 不 await —— 开口不能等文件。没赶上就那一个字先猜（lipsync.stats.guess 会记）。 */
    prewarmMouth(text);
    originAt = atMs ?? now();
    active = true;
    stats.begins += 1;
    reset();
  }

  /** 把一段字切成形状序列（跳过标点/空白） */
  function shapesOf(charIndex, charLength) {
    const out = [];
    const n = Math.max(1, charLength || 1);
    for (let k = 0; k < n; k++) {
      const i = charIndex + k;
      if (i >= text.length) break;
      if (isSilentChar(text[i])) continue;
      const s = shapeForChar(text, i, { seed, prev: prevShape });
      prevShape = s.shape;
      // 有依据 / 猜的，分开数：整句全是"猜"说明表没覆盖到（生僻字、外文名）
      if (s.source === 'pinyin') stats.pinyin += 1;
      else stats.guess += 1;
      out.push(s);
    }
    // 整段都是标点（比如单独一个「，」）时给一个中性开口，别让嘴突然闭上
    if (!out.length) {
      stats.guess += 1;
      out.push({ shape: prevShape, open: 0.12, source: 'guess' });
    }
    return out;
  }

  /** 把 pending 按给定结束时刻坐实 */
  function settle(toMs) {
    if (!pending) return;
    const { fromMs, shapes } = pending;
    const span = Math.max(60, toMs - fromMs);
    const each = span / shapes.length;
    for (let i = 0; i < shapes.length; i++) {
      const from = fromMs + each * i;
      // 每段前 TRANSITION_MS 是过渡，真正张满的时间从后面开始；
      // 最后一个字占满到段尾，否则句末会多出一小段闭合感
      const isLast = i === shapes.length - 1;
      done.push({
        fromMs: from,
        toMs: from + each,
        shape: shapes[i].shape,
        open: shapes[i].open,
        closedAfter: !isLast && each < TRANSITION_MS * 2 ? false : true,
      });
    }
    stats.segments += shapes.length;
    pending = null;
  }

  /**
   * 一条边界到了。
   * @param {{charIndex:number, charLength?:number, atMs?:number}} ev
   */
  function word(ev) {
    if (!active || ended) return;
    const at = ev?.atMs ?? now();
    const rel = at - originAt;
    if (!Number.isFinite(rel)) return;
    if (stats.firstBoundaryLagMs == null) stats.firstBoundaryLagMs = Math.round(rel);
    stats.lastBoundaryMs = Math.round(rel);

    if (pending !== null) {
      // 上一条边界说"从我这儿开始"的那一段，到这里就结束了
      if (rel <= pending.fromMs) {
        // 时间倒流（同在 1 ms 内的重复边界）→ 忽略，别把上一段做成负长度
        stats.outOfOrder += 1;
        return;
      }
      settle(rel);
    } else if (done.length) {
      const last = done[done.length - 1];
      if (rel <= last.fromMs) {
        stats.outOfOrder += 1;
        return;
      }
    }

    pending = { fromMs: rel, shapes: shapesOf(ev.charIndex ?? 0, ev.charLength ?? 1) };
    stats.words += 1;
    stats.charsSpoken += Math.max(1, ev.charLength ?? 1);
  }

  /** 说完了：把最后一段按字数估个长度收掉 */
  function end(atMs) {
    if (!active || ended) return;
    ended = true;
    /* 说完就退出激活态。`sample()` 本来也会因为"已过最后一段"返回 null，
     * 但那要等真的过了段尾 —— 这中间主循环会一直走 lipsync 分支。
     * 关掉更干净：视觉上一句说完立刻回到 idle 的手势轨。 */
    active = false;
    if (pending) {
      const est = pending.shapes.length * MS_PER_SYLLABLE;
      const to = (atMs ?? now()) - originAt;
      stats.closedByEnd += 1;
      settle(Math.min(to, pending.fromMs + Math.max(est, 120)));
    }
  }

  /** 立刻关掉（被打断 / 新回合） */
  function stop() {
    active = false;
    ended = true;
    pending = null;
    done = [];
  }

  /**
   * 当前该张什么口。
   * @param {number} [atMs]
   * @returns {{shape:string, open:number}|null} null = 闭嘴
   */
  function sample(atMs) {
    if (!active) return null;
    const rel = (atMs ?? now()) - originAt;

    /* 第一条边界还没来 —— 声音已经开始了，嘴不该是死的。
     * 给一个很小的开口（不是张口型），看起来像"刚准备说话"。 */
    if (!done.length && !pending) {
      if (ended) return null;
      return { shape: 'aa', open: 0.08 };
    }

    // 正在说的那一段：结束时刻未知，按字数估一份
    if (pending && rel >= pending.fromMs) {
      const n = pending.shapes.length;
      const each = Math.min(MAX_CHUNK_MS, MS_PER_SYLLABLE);
      const k = Math.min(n - 1, Math.floor((rel - pending.fromMs) / each));
      return pending.shapes[k];
    }

    // 已坐实的段：二分找覆盖当前时刻的那一条
    let lo = 0;
    let hi = done.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = done[mid];
      if (rel < s.fromMs) hi = mid - 1;
      else if (rel > s.toMs) lo = mid + 1;
      else return { shape: s.shape, open: s.open };
    }

    // 段与段之间的那一点缝（或者已经说完最后一段）
    return null;
  }

  /**
   * 说到哪儿了。
   *
   * 打断时唯一需要的东西：**对方听到了多少**。它跟"已经说了多久"不是一回事 ——
   * 引擎的 pre-roll 和句尾静音都不算字，所以按边界累加的 `charsSpoken` 才是
   * "出口了几个字"。两样都给，让上层自己选口径。
   *
   * @param {number} [atMs]
   */
  function progress(atMs) {
    const rel = Math.max(0, (atMs ?? now()) - originAt);
    return {
      text,
      active,
      elapsedMs: Math.round(rel),
      charsSpoken: stats.charsSpoken,
      totalChars: text.length,
      /* 对方**实际听到的**那几个字。
       *
       * 为什么不给 selfState 自己去切：`text.slice(0, charsSpoken)` 看起来等价，
       * 但 `charsSpoken` 是引擎报的 charIndex 累加（UTF-16 单元口径），星形平面
       * 的字一个占两个单元，直接在中间切会切出半个字 —— 那半个字进 prompt 就是乱码。
       * 边界只在"打断那一刻"是真的，也只有这里同时握着 text 与出口位置，所以由这里切。
       */
      heard: sliceByUnits(text, stats.charsSpoken),
    };
  }

  return {
    begin,
    word,
    end,
    stop,
    sample,
    progress,
    get active() {
      return active;
    },
    get text() {
      return text;
    },
    /** 已坐实的口型段（自检与诊断用） */
    get segments() {
      return done.map((s) => ({ ...s }));
    },
    /** 用来和"估算时长"对比：真实最后一个字落在第几毫秒 */
    get stats() {
      return { ...stats };
    },
  };
}
