/**
 * 汉字 → 口型形状：从「哈希瞎猜」换成「按韵母归类」
 *
 * ══════════════════════════════════════════════════════════════
 * 这一层解决的是**形状**，不是**时间**
 * ══════════════════════════════════════════════════════════════
 * 上一版 `shapeForChar()` 用 `hashChar(code)` 在五个元音里挑一个 ——
 * 同一个字每次挑到同一个口型（确定性有了），但那口型跟它怎么念没关系。
 * 「妈」和「摸」在哈希眼里一样，「天」和「吞」也一样。
 *
 * 现在改成：取这个字的**韵母**，按韵腹（韵母里最响的那个元音）归到五个口型。
 * 时间仍然由 TTS 的逐字边界给（见 play/lipsync.js），这一层只管「张成什么样」。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么是 pypinyin，以及为什么运行时没有它
 * ══════════════════════════════════════════════════════════════
 * `pypinyin` 是 Python 包，这个项目跑在浏览器里。做法是**离线生成一张死表**：
 *
 *   scripts/gen-viseme-table.py   （pypinyin 0.55.0，逐字取 Style.FINALS）
 *        ↓ 生成
 *   src/compile/visemeTable.js    （基本区 20992 + 扩展 A 6592，一字一字节）
 *
 * 运行时只查表，不装任何依赖、不发任何网络请求。代价是表是**静态**的：
 * 以后要换读音规范（比如改成台湾国语），得重跑那条 python。
 *
 * 生成器会**反过来读这个文件的 FINAL_TO_SHAPE**，遇到表里没写的韵母直接报错 ——
 * 这样新增韵母不会静悄悄掉进「猜」的兜底分支。
 *
 * ══════════════════════════════════════════════════════════════
 * 36 个韵母 → 5 个口型：按韵腹的实际音值，不按拼音字母
 * ══════════════════════════════════════════════════════════════
 * VRM 的表情口型只有 A / I / U / E / O 五个，汉语韵母有 36 个，必然要并。
 * 并的依据是**韵腹**（main vowel）而不是拼写 —— 拼音在这里会骗人：
 *
 *   「天」tiān   拼写里有 a，实际读 [tʰjɛn]，韵腹是 ɛ  → 归 E，不是 A
 *   「东」dōng   拼写里有 o，实际读 [tʊŋ]，韵腹是 ʊ   → 归 U，不是 O
 *   「去」qù     拼写是 u，实际是 y（圆唇前高）       → 归 U（圆唇优先）
 *   「知」zhī    拼写是 i，实际是 [ʅ]（舌尖后元音）    → 归 I（窄口，不是扁口）
 *
 * 归并结果（左列是口型，右列是 pypinyin 的韵母；ü 写作 v）：
 *
 *   aa 大开口   a ia ua ai uai ao iao an uan ang iang uang
 *   oh 圆中口   o uo ou iou
 *   ou 小圆口   u v vn ong iong
 *   ee 扁口     e er ei uei ie ve ian van en uen eng ueng
 *   ih 窄口     i in ing
 *
 * 三个值得单独记一笔的判断：
 *   · **ian / üan 归 E**：韵腹是 ɛ。这是最容易被拼写带偏的一类（「年」「远」）。
 *   · **ong / iong 归 U**：韵腹是 ʊ，唇是圆的。归 O 会让「中」「穷」张成圆中口。
 *   · **ü 系列归 U**：五个口型里没有撮口，圆唇比展唇更接近观感。
 *
 * 已知局限（不影响时间，只影响一个音节的形状）：
 *   · **多音字**取单字常用读音：「行」xíng 不取 háng，「重」zhòng 不取 chóng，
 *     「了」le 不取 liǎo。要按词定音得上分词 + 词典，收益（差一个 aa/ee）不值。
 *   · 885 个生僻字 pypinyin 没有韵母（含「嗯」ń、「呣」m 这类成音节鼻音），
 *     退回原来的哈希分支，并在返回值里标 `source:'guess'` 让人看得出。
 *   · **星形平面（B–I + G/H）是懒加载的**：74672 码位切 19 片，用到才 import
 *     （`visemeExt.js`）。片没到之前那几个字先猜，`stats.guessed` 会记账。
 *     最常见的名用字「𠮷」pypinyin 也没有韵母 —— 覆盖率不是 100%，别当成有。
 */

import { cjkShapeOf } from './visemeTable.js';
import { extShapeOf } from './visemeExt.js';

/** 五个口型（VRM 表情名，见 compile/emotions.js 的 MOUTH_PRESETS） */
export const VISEME_SHAPES = ['aa', 'oh', 'ou', 'ee', 'ih'];

/**
 * 每个口型的开口度基线。数值来自「这个元音下颌张多开」的直观排序：
 * a 最大 → o 次之 → u（圆唇收拢）→ e（扁，上下齿近）→ i（最窄）。
 */
export const SHAPE_OPEN = {
  aa: 0.95,
  oh: 0.8,
  ou: 0.55,
  ee: 0.5,
  ih: 0.38,
};

/**
 * 韵母 → 口型。键就是 pypinyin `Style.FINALS` 的输出（ü 统一写作 v）。
 *
 * 这张表是**给生成器和自检共用的单一事实来源**：改这里，重跑
 * `python scripts/gen-viseme-table.py` 才会改到表里；不重跑，自检会红。
 */
export const FINAL_TO_SHAPE = {
  /* ── aa 大开口：韵腹 a / ɑ ── */
  a: 'aa',
  ia: 'aa',
  ua: 'aa',
  ai: 'aa',
  uai: 'aa',
  ao: 'aa',
  iao: 'aa',
  an: 'aa',
  uan: 'aa',
  ang: 'aa',
  iang: 'aa',
  uang: 'aa',

  /* ── oh 圆中口：韵腹 o ── */
  o: 'oh',
  uo: 'oh',
  ou: 'oh',
  iou: 'oh',

  /* ── ou 小圆口：韵腹 u / ʊ / y ── */
  u: 'ou',
  v: 'ou',
  vn: 'ou',
  ong: 'ou',
  iong: 'ou',

  /* ── ee 扁口：韵腹 e / ɛ / ə / ɚ ── */
  e: 'ee',
  er: 'ee',
  ei: 'ee',
  uei: 'ee',
  ie: 'ee',
  ve: 'ee',
  ian: 'ee',
  van: 'ee',
  en: 'ee',
  uen: 'ee',
  eng: 'ee',
  ueng: 'ee',

  /* ── ih 窄口：韵腹 i / ɿ / ʅ ── */
  i: 'ih',
  in: 'ih',
  ing: 'ih',
};

/** 拉丁字母里的元音 → 口型（英文单词也念，别让「OK」「AI」全靠猜） */
const LATIN_VOWEL_TO_SHAPE = {
  a: 'aa',
  o: 'oh',
  u: 'ou',
  e: 'ee',
  i: 'ih',
  y: 'ih',
};

/**
 * 汉字判定：BMP 两个区 + 星形平面（B–I + G/H）。
 * 带 `u` 标志才能写 `\u{20000}` 这种码点转义；这里只判"是不是汉字"，
 * 具体形状交给 visemeTable（BMP）和 visemeExt（懒加载）分头查。
 */
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]|[\u{20000}-\u{2ebef}]/u;

/**
 * 韵母 → 口型。未知韵母返回 null（生成器据此报错）。
 * @param {string} final pypinyin Style.FINALS 的输出
 * @returns {string|null}
 */
export function finalToShape(final) {
  if (!final) return null;
  return FINAL_TO_SHAPE[final] ?? null;
}

/**
 * 一个汉字该张哪个口。
 * @param {string} ch 单个字符
 * @returns {string|null} null = 不是汉字 / 表里没有（交给上层兜底）
 */
export function cjkShapeOfChar(ch) {
  if (!ch || !CJK.test(ch)) return null;
  // 必须用码点：星形平面一个字符占两个 UTF-16 单元，charCodeAt 会拿到半个代理对
  const code = ch.codePointAt(0);
  return cjkShapeOf(code) ?? extShapeOf(code);
}

/**
 * 拉丁单词按字母里的元音取形。`k` 是这个词被均分成的第几个音节：
 * 取第 k 个元音组，取不到就取最后一个 —— 比哈希稳定，也比「整词一个口型」像。
 *
 * @param {string} word
 * @param {number} k
 * @returns {string|null}
 */
export function latinShapeOf(word, k = 0) {
  if (!word) return null;
  const groups = word.toLowerCase().match(/[aeiouy]+/g);
  if (!groups || !groups.length) return null;
  const g = groups[Math.min(k, groups.length - 1)];
  // 一个元音组里有多个字母时取第一个（「ai」念得最开的是 a）
  const v = g[0];
  return LATIN_VOWEL_TO_SHAPE[v] ?? null;
}

/**
 * 文本里第 i 个字母落在这个词的哪一组元音上。
 *
 * 为什么不按单个字母查：`text[i]` 拿到的是 `t`，它自己没有说话的口型 ——
 * 一个音节（「OK」是 o + k，「AI」是 a + i）的口型由**这一组的第一个元音**
 * 决定，所以要先回到词里再定位。这也顺手解决了 lipsync 逐字回调时只有
 * 一个字母索引、拿不到"这是哪个词"的问题。
 *
 * @param {string} text
 * @param {number} i
 * @returns {string|null}
 */
export function latinShapeAtText(text, i) {
  const isWordChar = (c) => c && /[A-Za-z'’-]/.test(c);
  if (!text || !isWordChar(text[i])) return null;

  /* 落在元音字母上时，用它自己的口型 —— 这是最准的一刻：
   * SAPI 逐字报边界，「A」「I」各是一条边界，此刻嘴巴本来就该是那个元音。
   * （下面按"元音组"兜，是给辅音边界用的：`K` 自己不出声，用同词元音） */
  if (/[aeiouy]/i.test(text[i])) return LATIN_VOWEL_TO_SHAPE[text[i].toLowerCase()] ?? null;

  let a = i;
  let b = i;
  while (a > 0 && isWordChar(text[a - 1])) a -= 1;
  while (b + 1 < text.length && isWordChar(text[b + 1])) b += 1;

  const word = text.slice(a, b + 1);
  const rel = i - a;
  const groups = [...word.matchAll(/[aeiouy]+/gi)];
  if (!groups.length) return null;

  const g =
    groups.find((m) => m.index <= rel && rel < m.index + m[0].length) ??
    groups.find((m) => m.index > rel) ??
    groups[groups.length - 1];
  return LATIN_VOWEL_TO_SHAPE[g[0][0].toLowerCase()] ?? null;
}

/**
 * 统一入口：先汉字，再拉丁，都没有就 null（上层用哈希兜底）。
 * @param {string} ch
 * @param {{index?: number}} [opts]
 * @returns {string|null}
 */
export function shapeOfChar(ch, opts = {}) {
  if (!ch) return null;
  if (CJK.test(ch)) return cjkShapeOfChar(ch);
  if (/[A-Za-z]/.test(ch)) return latinShapeOf(ch, opts.index ?? 0);
  return null;
}
