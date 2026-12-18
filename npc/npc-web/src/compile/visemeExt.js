/**
 * 星形平面（扩展 B–I + G/H）的口型表：按片懒加载
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么要拆、为什么要懒
 * ══════════════════════════════════════════════════════════════
 * 基本区 + 扩展 A（27584 字）在 BMP 里，一张 27 KB 的死表随包发出去不心疼：
 * 口语里 99% 的字在那儿。但星形平面是另一回事 ——
 *
 *   跨度 74672 码位（U+20000–U+323AF），有韵母的只有 15147 个（20.3%）
 *   （B 区 34% 撑起大头；I 区 0%、G 0.5%、H 5.5% —— 范围补齐了，准确度没变）
 *
 * 整包塞进去，每个访客都要为"人名、古籍、生僻姓"这些字先下载 60 KB，
 * 而它们绝大多数会话里一个都不会出现。所以切成 19 片、每片 4096 码位（4 KB），
 * 句子用到哪片才 `import()` 哪片。
 *
 * ══════════════════════════════════════════════════════════════
 * 这里是同步的，加载是异步的 —— 冲突怎么处理
 * ══════════════════════════════════════════════════════════════
 * `shapeForChar()` 是同步的（TTS 边界一来就得给出这个字的口型，不能 await）。
 * 所以分成两条路：
 *
 *   extShapeOf(code)   同步查。片没加载 → **当场的先猜**（返回 null，上层走哈希），
 *                      同时把 import() 踢出去。
 *   prewarmText(text)  提前拉。整句台词在**编译时/开口前**就已经知道了，
 *                      那时把需要的片先拉下来，等边界到时基本都到位。
 *
 * 也就是说：预热命中 → 形状有依据；预热没赶上 → 这一个字先猜，下一个字就对了。
 * 别把这个说成"保证对齐"：`stats.guessed` 就是"没赶上"的次数，它会诚实地涨。
 *
 * 已知代价：同一句话里同一个生僻字出现两次，可能出现"第一次猜、第二次准"。
 * 这是异步加载的固有形状，不是 bug —— 要彻底消掉，得在开口前 await 一次，
 * 而那会直接推迟出声（P4 刚把首声压到 35 ms，不值得为一个生僻字还回去）。
 */

import {
  EXT_BASE,
  EXT_END,
  EXT_COUNT,
  EXT_CHUNK,
  EXT_CHUNKS,
  EXT_KNOWN,
  EXT_CHUNK_KNOWN,
  EXT_LOADERS,
} from './visemeExtIndex.js';
import { shapeOfLetter } from './visemeLetters.js';

export { EXT_BASE, EXT_END, EXT_COUNT, EXT_CHUNK, EXT_CHUNKS, EXT_KNOWN, EXT_CHUNK_KNOWN };

/** 已加载的片（字符串，'.' = 无韵母） */
const loaded = new Array(EXT_CHUNKS).fill(null);
/** 在飞的 import（同片只发一次） */
const inflight = new Array(EXT_CHUNKS).fill(null);
/** 复位代：reset 之后旧的 promise 回来不许再写进 loaded */
let epoch = 0;

const stats = {
  /** 落在扩展区的同步查询次数 */
  lookups: 0,
  /** 命中已加载的片（拿到了真形状） */
  hits: 0,
  /** 片还没到，当场猜了（这就是那个诚实的代价） */
  guessed: 0,
  /** 发出去过几次 import */
  requested: 0,
};

/**
 * 码位 → 片号。
 * @param {number} code 必须传**码点**（`codePointAt`），别传 UTF-16 单元
 * @returns {number} 不在 B–I/G/H 跨度内 → -1
 */
export function chunkIndexOf(code) {
  if (!Number.isFinite(code) || code < EXT_BASE || code > EXT_END) return -1;
  return Math.floor((code - EXT_BASE) / EXT_CHUNK);
}

/** 这一片加载完了吗（不触发加载） */
export function isChunkLoaded(i) {
  return i >= 0 && i < EXT_CHUNKS && loaded[i] !== null;
}

/**
 * 拉一片。
 * @param {number} i 片号
 * @returns {Promise<boolean>} true = 已就绪
 */
export function loadChunk(i) {
  if (i < 0 || i >= EXT_CHUNKS) return Promise.resolve(false);
  if (loaded[i] !== null) return Promise.resolve(true);
  if (inflight[i]) return inflight[i];

  const mine = epoch;
  stats.requested += 1;
  const p = EXT_LOADERS[i]()
    .then((mod) => {
      const text = typeof mod?.default === 'string' ? mod.default : null;
      if (mine !== epoch) return false;
      if (text !== null) loaded[i] = text;
      return text !== null;
    })
    .catch(() => false)
    .finally(() => {
      if (mine === epoch) inflight[i] = null;
    });

  inflight[i] = p;
  return p;
}

/**
 * 同步查扩展区。
 * @param {number} code 码点
 * @returns {string|null} 五个口型之一；没加载 / 表里没有 / 不在范围内 → null
 */
export function extShapeOf(code) {
  const i = chunkIndexOf(code);
  if (i < 0) return null;
  stats.lookups += 1;
  const text = loaded[i];
  if (text === null) {
    stats.guessed += 1;
    loadChunk(i); // 不 await：这次先猜，下次就准
    return null;
  }
  stats.hits += 1;
  const shape = shapeOfLetter(text[code - EXT_BASE - i * EXT_CHUNK]);
  if (shape === null) stats.hits -= 1; // 片到了但这个码位没有韵母，不算命中
  return shape;
}

/**
 * 预热：这段文本里用到的扩展区片，先拉下来。
 *
 * 调用点有两处，都是在"话还没说出口"的时候：
 *   · `compile/visemes.js buildMouthTrack()` —— 计划编译时（离出声还有几百毫秒到几秒）
 *   · `play/lipsync.js begin()`             —— TTS onstart，兜住编译路径没覆盖的情况
 *
 * 幂等：同一片已经在飞或已加载，直接跳过。
 *
 * @param {string} text
 * @returns {Promise<number>} 这一轮**新拉**了几片
 */
export function prewarmText(text) {
  if (!text) return Promise.resolve(0);
  const wanted = new Set();
  // 按码点遍历：星形平面一个字符是两个 UTF-16 单元
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    const i = chunkIndexOf(code);
    if (i >= 0 && loaded[i] === null) wanted.add(i);
  }
  if (!wanted.size) return Promise.resolve(0);
  return Promise.all([...wanted].map((i) => loadChunk(i))).then(
    (rs) => rs.filter(Boolean).length,
  );
}

/** 诊断快照（状态栏 / 自检用） */
export function extStatus() {
  return {
    ...stats,
    chunks: EXT_CHUNKS,
    loadedChunks: loaded.filter((x) => x !== null).length,
    eager: false,
  };
}

/**
 * 清空缓存并换代（自检要测"冷启动"，浏览器 HMR 时也不该留下半张表）。
 * 在飞的 promise 已经发出去了，回来时凭 epoch 自行丢弃。
 */
export function resetExtCache() {
  epoch += 1;
  loaded.fill(null);
  inflight.fill(null);
  stats.lookups = 0;
  stats.hits = 0;
  stats.guessed = 0;
  stats.requested = 0;
}
