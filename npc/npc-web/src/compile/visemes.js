/**
 * 文本 → 口型轨（**没有 TTS 边界时**的兜底路径）
 *
 * ══════════════════════════════════════════════════════════════
 * 这个文件现在管什么、不管什么
 * ══════════════════════════════════════════════════════════════
 * 说话时真正用的是 `play/lipsync.js`：TTS 每报一个字的时间戳，它就把
 * 那个字的口型安上去。**时间**由引擎给，所以准。
 *
 * 这里只剩两件事：
 *   ① `shapeForChar()` —— 「这个字该张哪个口」。2026-12-10 起不再靠哈希猜，
 *      而是查 pypinyin 生成的死表（见 `compile/pinyin.js`）。
 *   ② `buildMouthTrack()` —— **没有逐字时间戳**时（预演、无 TTS 的 mock、
 *      离线编译产物）用 205 ms/音节把整句铺开。**这条路的时长仍是估的**，
 *      所以它天生会漂：实测 SAPI 说 4.7 s 的句子，估出来 3.4 s。
 *
 * 换句话说：**形状现在是真的一半，时间在兜底路径上还是假的**。
 * 只要走 lipsync，两头就都是真的。
 *
 * ══════════════════════════════════════════════════════════════
 * 形状从哪来
 * ══════════════════════════════════════════════════════════════
 *   汉字 → pypinyin 韵母 → 韵腹 → 五个口型之一（aa/oh/ou/ee/ih）
 *   字母 → 这个词里它所在那组元音的首字母 → 口型
 *   其余（生僻字 / emoji / 符号）→ 保留原来的字符码哈希，`source:'guess'`
 *
 * 返回值里带 `source`，是为了让调用方和日志能区分「有依据」和「猜的」——
 * 别再把两者混成一个"看起来像在说话"就完事。
 */

import {
  SHAPE_OPEN,
  VISEME_SHAPES,
  cjkShapeOfChar,
  latinShapeAtText,
  latinShapeOf,
} from './pinyin.js';
import { prewarmText } from './visemeExt.js';

export { VISEME_SHAPES };

/** 中文一音节大致时长（毫秒），rate=1 时 */
export const MS_PER_SYLLABLE = 205;

/** 开口度兜底（生僻字 / 非汉字）→ 权重分配 */
const GUESS_OPEN = {
  aa: 0.95,
  oh: 0.8,
  ou: 0.6,
  ee: 0.5,
  ih: 0.42,
};

/** 兜底时五个口型的抽样权重：aa 出现得多，符合中文开口率 */
const GUESS_VOWELS = ['aa', 'aa', 'oh', 'ou', 'ee', 'ih'];

/* 汉字判定要含星形平面（U+20000 以上）：那些字一个顶两个 UTF-16 单元。
 * 写成两段是为了不用 `u` 标志也能读，但 `\u{...}` 必须带 `u` —— 统一带上。 */
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]|[\u{20000}-\u{2ebef}]/u;
const PUNCT = /[，。！？、；：…—～,.!?;:()（）「」『』“”"'']/;
// 这些标点带明显停顿
const LONG_PAUSE = /[。！？…—.!?;；]/;

/** UTF-16 代理对的两半（星形平面字符才会出现） */
const isHighSurrogate = (c) => !!c && c >= '\uD800' && c <= '\uDBFF';
const isLowSurrogate = (c) => !!c && c >= '\uDC00' && c <= '\uDFFF';

/** 稳定的字符哈希（同一句话每次结果一致，避免口型乱跳） */
function hashChar(code, salt) {
  let h = (code * 2654435761 + salt * 40503) >>> 0;
  h ^= h >>> 13;
  h = (h * 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

const clampOpen = (v) => Math.max(0, Math.min(1, v));

/**
 * 有依据的形状：形状是查表来的，开口度只在基线附近抖 6%。
 *
 * 抖动不是装饰 —— 同一个元音连着出现（「妈妈」= aa aa）时，两帧完全相同的
 * 开口度看起来像卡住。真实发音里每次张口的幅度都不一样，所以留一点确定性的
 * 微差（同一句话每次都一样，不会乱跳）。
 */
function realShape(shape, h) {
  const jitter = 0.94 + ((h >>> 8) % 13) / 100; // 0.94 ~ 1.06
  return { shape, open: clampOpen(SHAPE_OPEN[shape] * jitter), source: 'pinyin' };
}

/** 兜底形状：老办法，纯为了「不是死嘴」 */
function guessShape(code, salt, prev) {
  const h = hashChar(code, salt);
  let shape = GUESS_VOWELS[h % GUESS_VOWELS.length];
  // 猜的时候才需要躲开重复：两个相邻音节哈希撞成同一个口型没有道理
  if (shape === prev) shape = GUESS_VOWELS[(GUESS_VOWELS.indexOf(shape) + 2) % GUESS_VOWELS.length];
  const jitter = 0.88 + ((h >>> 8) % 100) / 420; // 0.88 ~ 1.12
  return { shape, open: clampOpen((GUESS_OPEN[shape] ?? 0.7) * jitter), source: 'guess' };
}

/**
 * 粗略切音节。
 * @param {string} text
 * @returns {Array<{ kind: 'syllable'|'pause', ch?: string, long?: boolean, latin?: boolean, syllables?: number }>}
 */
export function syllabify(text) {
  const out = [];
  if (!text) return out;

  for (let i = 0; i < text.length; i++) {
    /* 星形平面的字在 UTF-16 里是两个单元：高位代理 + 低位代理。
     * 不拼起来的话，"𠀀"会被当成两个未知符号、变成两个停顿 —— 没有音节、没有口型。
     * 注意 i 仍然按 UTF-16 单元走，因为 TTS 报的 charIndex 也是这个口径。 */
    let ch = text[i];
    if (isHighSurrogate(ch) && i + 1 < text.length && isLowSurrogate(text[i + 1])) {
      ch += text[i + 1];
      i += 1;
    }

    if (CJK.test(ch)) {
      out.push({ kind: 'syllable', ch });
      continue;
    }

    if (PUNCT.test(ch)) {
      out.push({ kind: 'pause', ch, long: LONG_PAUSE.test(ch) });
      continue;
    }

    if (/\s/.test(ch)) {
      out.push({ kind: 'pause', ch, long: false });
      continue;
    }

    // 拉丁字母 / 数字：按元音组数估音节，整体当成一个「词」
    if (/[A-Za-z0-9]/.test(ch)) {
      let word = ch;
      while (i + 1 < text.length && /[A-Za-z0-9'’-]/.test(text[i + 1])) {
        word += text[++i];
      }
      const groups = word.toLowerCase().match(/[aeiouy]+/g);
      const n = Math.max(1, groups ? groups.length : Math.ceil(word.length / 2));
      out.push({ kind: 'syllable', ch: word, latin: true, syllables: n });
      continue;
    }

    // 其他字符（emoji 等）当短停顿
    out.push({ kind: 'pause', ch, long: false });
  }
  return out;
}

/**
 * 估算这段文本说出来的时长（毫秒）。
 * 注意：这是**估**的，SAPI 实测能差 30%+。只给兜底轨和无 TTS 的场景用。
 * @param {string} text
 * @param {number} rate 语速倍率，1 = 正常
 */
export function estimateSpeechMs(text, rate = 1) {
  const units = syllabify(text);
  let ms = 0;
  for (const u of units) {
    if (u.kind === 'syllable') {
      ms += MS_PER_SYLLABLE * (u.syllables ?? 1);
    } else {
      ms += u.long ? 260 : 90;
    }
  }
  return Math.max(280, Math.round(ms / Math.max(0.5, Math.min(2, rate))));
}

/**
 * 生成口型轨（兜底路径：时长按音节均摊）。
 *
 * @param {string} text
 * @param {object} opts
 * @param {number} opts.startMs   口型相对整段计划的起点
 * @param {number} opts.durationMs 语音实际时长（用来把音节均摊进去）
 * @param {number} [opts.seed]
 * @returns {Array<{ t0: number, dur: number, shape: string, open: number, source: string }>}
 */
export function buildMouthTrack(text, { startMs = 0, durationMs, seed = 1 } = {}) {
  /* 编译时就预热扩展区：这时离真的出声还有几百毫秒到几秒，4 KB 一片来得及。
   * 不 await —— 预览/编译不能因为"等一个生僻字"而卡住；没赶上就那一个字猜。 */
  prewarmText(text);

  const units = syllabify(text);
  const sylCount = units.reduce(
    (n, u) => n + (u.kind === 'syllable' ? u.syllables ?? 1 : 0),
    0,
  );
  if (!sylCount) return [];

  const total = durationMs ?? estimateSpeechMs(text);

  // 先算「权重总时长」，再把实际时长按比例分配，保证塞得进去
  let weight = 0;
  for (const u of units) {
    weight += u.kind === 'syllable' ? u.syllables ?? 1 : (u.long ? 1.3 : 0.45);
  }
  const msPerWeight = total / Math.max(weight, 0.001);

  const track = [];
  let t = startMs;
  let idx = 0;
  let prevShape = 'aa';

  for (const u of units) {
    if (u.kind === 'pause') {
      t += (u.long ? 1.3 : 0.45) * msPerWeight;
      continue;
    }

    const n = u.syllables ?? 1;
    const span = n * msPerWeight;

    for (let k = 0; k < n; k++) {
      const code = u.latin ? u.ch.charCodeAt(Math.min(k, u.ch.length - 1)) : u.ch.charCodeAt(0);
      const h = hashChar(code, seed + idx);
      const real = u.latin ? latinShapeOf(u.ch, k) : cjkShapeOfChar(u.ch);
      const s = real ? realShape(real, h) : guessShape(code, seed + idx, prevShape);
      prevShape = s.shape;

      // 单个音节：占 78% 时长发声，剩下 22% 是闭合过渡
      track.push({
        t0: t + span * 0.11,
        dur: span * 0.78,
        shape: s.shape,
        open: s.open,
        source: s.source,
      });

      t += span;
      idx++;
    }
  }

  return track;
}

/**
 * 口型提供者接口 —— 以后换成真音素时间轴时，只实现这个函数。
 * @type {(text: string, opts: object) => Array<{t0:number,dur:number,shape:string,open:number}>}
 */
let provider = buildMouthTrack;

/** 替换口型实现（真·音素对齐时用） */
export function setVisemeProvider(fn) {
  provider = fn ?? buildMouthTrack;
}

/** 上层统一从这里取口型 */
export function makeMouthTrack(text, opts) {
  return provider(text, opts);
}

/**
 * 单个字的元音口型。
 *
 * 为什么单独暴露：`play/lipsync.js` 拿到的不是"整段时长"，而是 TTS 报的
 * **逐字边界**（"第 i 个字从现在开始"）。它需要的是"这个字该张哪个口"，
 * 不需要时间轴。把这个判断抽出来，两条路（整段铺开 / 事件驱动）用同一套
 * 形状逻辑，观感才一致。
 *
 * 形状来源见上：汉字查 pypinyin 韵母表，字母看它在这个词里的元音组，
 * 都没有才落到哈希兜底（`source:'guess'`）。
 *
 * @param {string} text
 * @param {number} charIndex
 * @param {{seed?:number, prev?:string}} [opts] prev 只对兜底分支有意义
 * @returns {{shape:string, open:number, source:'pinyin'|'guess'}}
 */
export function shapeForChar(text, charIndex, opts = {}) {
  const { seed = 1, prev = 'aa' } = opts;
  /* 边界可能落在代理对的高位或低位上（SAPI 一般给高位，但不保证）。
   * 两种情况都拼成同一个字 —— 同一个字不该因为边界指到了另一半就换一张嘴。 */
  let ch = text?.[charIndex] ?? '';
  if (isHighSurrogate(ch) && isLowSurrogate(text?.[charIndex + 1])) ch += text[charIndex + 1];
  else if (isLowSurrogate(ch) && isHighSurrogate(text?.[charIndex - 1])) ch = text[charIndex - 1] + ch;
  const code = ch.codePointAt(0) || 0;
  const h = hashChar(code, seed + charIndex);

  let real = null;
  if (CJK.test(ch)) real = cjkShapeOfChar(ch);
  else if (/[A-Za-z]/.test(ch)) real = latinShapeAtText(text, charIndex);

  return real ? realShape(real, h) : guessShape(code, seed + charIndex, prev);
}

/**
 * 预热星形平面（B–I + G/H）的口型片。
 *
 * 台词一确定就该调 —— `play/lipsync.js` 在 `begin()` 里调一次，
 * 兜住"编译路径没经过 buildMouthTrack"的情况（比如直接喂文本的预演）。
 *
 * @param {string} text
 * @returns {Promise<number>} 这一轮新拉了几片
 */
export function prewarmMouth(text) {
  return prewarmText(text);
}

/** 标点/空白不出声，不该有口型 */
export function isSilentChar(ch) {
  return !ch || PUNCT.test(ch) || /\s/.test(ch);
}
