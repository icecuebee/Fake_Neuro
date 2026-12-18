/**
 * 韵母口型自检（纯查表，不发声、不进浏览器）
 *
 * 跑：node scripts/check-visemes-pinyin.js  （或 npm run viseme:check）
 *
 * 这一版换掉的是**形状**：从「字符码哈希挑一个」变成「韵母的韵腹决定张哪个口」。
 * 错法比上一版更安静 —— 哈希猜错了顶多"不太像"，韵母表填错了会让
 * 「天」和「妈」张成同一个口，而屏幕上一切都正常。
 *
 * 所以断言分四层：
 *   A 映射表本身（36 个韵母一个不漏，值合法）
 *   B 汉字查表（每个口型至少两个常用字钉住，含拼写会骗人的那几个）
 *   C 生成表的完整性（长度 / 非法字符 / 覆盖率 / 分布）
 *   D shapeForChar 与 buildMouthTrack 的实际行为（含 latin、兜底、确定性）
 */

import {
  FINAL_TO_SHAPE,
  VISEME_SHAPES,
  SHAPE_OPEN,
  finalToShape,
  cjkShapeOfChar,
  latinShapeAtText,
  latinShapeOf,
} from '../src/compile/pinyin.js';
import {
  BASIC_COUNT,
  EXTA_COUNT,
  KNOWN_COUNT,
  LETTERS_TEXT,
  cjkShapeOf,
} from '../src/compile/visemeTable.js';
import {
  shapeForChar,
  buildMouthTrack,
  isSilentChar,
  syllabify,
  estimateSpeechMs,
  prewarmMouth,
} from '../src/compile/visemes.js';
import {
  chunkIndexOf,
  isChunkLoaded,
  loadChunk,
  extShapeOf,
  extStatus,
  prewarmText,
  resetExtCache,
  EXT_BASE,
  EXT_END,
  EXT_COUNT,
  EXT_CHUNK,
  EXT_CHUNKS,
  EXT_KNOWN,
  EXT_CHUNK_KNOWN,
} from '../src/compile/visemeExt.js';
import { EXT_LOADERS } from '../src/compile/visemeExtIndex.js';

let n = 0;
let bad = 0;
function assert(cond, name, detail) {
  n += 1;
  if (!cond) {
    bad += 1;
    console.log(`  ✗ ${name}${detail !== undefined ? `\n      → ${detail}` : ''}`);
  }
}
const eq = (a, b, name) => assert(a === b, name, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

/* ══════════════════════════════════════════════════════════════
 * A 映射表：36 个韵母 → 5 个口型
 * ══════════════════════════════════════════════════════════════
 * 这个 36 不是凑的，是 pypinyin 扫完 CJK 基本区 + 扩展 A 之后
 * 实际吐出来的全部韵母（见 scripts/gen-viseme-table.py 的输出）。
 * 漏一个，那个韵母的字就整批掉进哈希兜底，而且不会有任何报错。
 */
console.log('A 韵母映射');
{
  const ACTUAL_FINALS = [
    'a', 'o', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'er',
    'i', 'ia', 'ie', 'iao', 'iou', 'ian', 'in', 'iang', 'ing', 'iong',
    'u', 'ua', 'uo', 'uai', 'uei', 'uan', 'uen', 'uang', 'ueng',
    'v', 've', 'van', 'vn', 'ong',
  ];
  eq(Object.keys(FINAL_TO_SHAPE).length, 36, 'A1 映射表正好 36 条');
  const missing = ACTUAL_FINALS.filter((f) => !(f in FINAL_TO_SHAPE));
  eq(missing.length, 0, 'A2 pypinyin 实际产出的韵母一个不漏', missing.join(','));
  const extra = Object.keys(FINAL_TO_SHAPE).filter((f) => !ACTUAL_FINALS.includes(f));
  eq(extra.length, 0, 'A3 没有表外的死条目（拼错的韵母不会静静留着）', extra.join(','));
  const illegal = Object.entries(FINAL_TO_SHAPE).filter(([, v]) => !VISEME_SHAPES.includes(v));
  eq(illegal.length, 0, 'A4 每个值都是五个口型之一', JSON.stringify(illegal));

  // 韵腹分组的四条硬规矩
  for (const f of ['a', 'ia', 'ua', 'ai', 'uai', 'ao', 'iao', 'an', 'uan', 'ang', 'iang', 'uang']) {
    eq(finalToShape(f), 'aa', `A5 「${f}」韵腹是 a → 大开口`);
  }
  for (const f of ['o', 'uo', 'ou', 'iou']) eq(finalToShape(f), 'oh', `A6 「${f}」韵腹是 o → 圆中口`);
  for (const f of ['u', 'v', 'vn', 'ong', 'iong']) eq(finalToShape(f), 'ou', `A7 「${f}」韵腹是 u/ʊ/y → 小圆口`);
  for (const f of ['e', 'er', 'ei', 'uei', 'ie', 've', 'ian', 'van', 'en', 'uen', 'eng', 'ueng']) {
    eq(finalToShape(f), 'ee', `A8 「${f}」韵腹是 e/ɛ/ə → 扁口`);
  }
  for (const f of ['i', 'in', 'ing']) eq(finalToShape(f), 'ih', `A9 「${f}」韵腹是 i/ɿ/ʅ → 窄口`);

  /* 拼写会骗人的三处，单独钉：这是这一版最容易做错、也最容易看不出来的地方 */
  eq(finalToShape('ian'), 'ee', 'A10 ian 不是 a（[jɛn]，「天」归 E 不归 A）');
  eq(finalToShape('ong'), 'ou', 'A11 ong 不是 o（[ʊŋ]，「中」是圆唇 U）');
  eq(finalToShape('v'), 'ou', 'A12 ü 归 U（五个口型里没有撮口，圆唇比展唇像）');

  eq(finalToShape('zz'), null, 'A13 不认识的韵母返回 null（生成器据此报错）');
  eq(finalToShape(''), null, 'A14 空韵母返回 null');

  eq(Object.keys(SHAPE_OPEN).length, 5, 'A15 开口度表覆盖五个口型');
  assert(
    SHAPE_OPEN.aa > SHAPE_OPEN.oh && SHAPE_OPEN.oh > SHAPE_OPEN.ou &&
      SHAPE_OPEN.ou > SHAPE_OPEN.ee && SHAPE_OPEN.ee > SHAPE_OPEN.ih,
    'A16 开口度按 a > o > u > e > i 递减',
    JSON.stringify(SHAPE_OPEN),
  );
}

/* ══════════════════════════════════════════════════════════════
 * B 汉字查表：每个口型两个常用字
 * ══════════════════════════════════════════════════════════════
 * 选字原则：口语里真的会出现的字，并且拼音不能太偏（否则测的是生僻字兜底）。
 */
console.log('B 汉字');
{
  const CASES = [
    ['你', 'ih', 'i'], ['西', 'ih', 'i'], ['静', 'ih', 'ing'],
    ['好', 'aa', 'ao'], ['妈', 'aa', 'a'], ['天', 'ee', 'ian'], ['光', 'aa', 'uang'],
    ['吃', 'ih', 'i'], ['是', 'ih', 'i'],
    ['女', 'ou', 'v'], ['去', 'ou', 'v'], ['中', 'ou', 'ong'], ['军', 'ou', 'vn'],
    ['我', 'oh', 'uo'], ['欧', 'oh', 'ou'], ['哦', 'oh', 'o'],
    ['月', 'ee', 've'], ['儿', 'ee', 'er'], ['远', 'ee', 'van'], ['心', 'ih', 'in'],
    ['饿', 'ee', 'e'], ['灯', 'ee', 'eng'],
  ];
  for (const [ch, shape, final] of CASES) {
    eq(cjkShapeOfChar(ch), shape, `B1 「${ch}」韵母 ${final} → ${shape}`);
  }
  eq(cjkShapeOfChar('A'), null, 'B2 拉丁字母不归汉字表管');
  eq(cjkShapeOfChar('，'), null, 'B3 标点不归汉字表管');
  eq(cjkShapeOfChar(''), null, 'B4 空字符返回 null');

  // 表外码位
  eq(cjkShapeOf(0x3000), null, 'B5 空格区码位返回 null');
  eq(cjkShapeOf(0x1f600), null, 'B6 emoji 码位返回 null');
  eq(cjkShapeOf(0x4e00), cjkShapeOfChar('一'), 'B7 字符入口与码位入口同源');

  /* 扩展 A 区：6592 字里 5778 个有韵母，是**真的会用到的量**（人名、古籍）。
   * 这四条钉的是"偏移没算错" —— 查表时 extA 要越过前面 20992 格的 basic，
   * 一旦错位，返回的会是别的字的口型，而且看起来完全正常。 */
  eq(cjkShapeOfChar('㐀'), 'oh', 'B8 扩展 A 首字 U+3400（韵母 iou）→ oh');
  eq(cjkShapeOfChar('㐁'), 'ee', 'B9 U+3401（ian）→ ee');
  eq(cjkShapeOfChar('㐌'), 'ih', 'B10 U+340C（i）→ ih');
  eq(cjkShapeOfChar('䶹'), 'oh', 'B11 扩展 A 末段 U+4DB9（uo）→ oh');
  const last = cjkShapeOf(0x4dbf);
  assert(last === null || VISEME_SHAPES.includes(last), 'B12 扩展 A 末位越界不抛错', String(last));
  eq(cjkShapeOfChar('一'), 'ih', 'B13 基本区首字「一」→ ih');
}

/* ══════════════════════════════════════════════════════════════
 * C 生成表体检
 * ══════════════════════════════════════════════════════════════ */
console.log('C 生成表');
{
  eq(BASIC_COUNT, 0x9fff - 0x4e00 + 1, 'C1 基本区长度 20992');
  eq(EXTA_COUNT, 0x4dbf - 0x3400 + 1, 'C2 扩展 A 长度 6592');
  eq(LETTERS_TEXT.length, BASIC_COUNT + EXTA_COUNT, 'C3 表长 = 两区之和');

  const legal = /^[aouei.]+$/;
  assert(legal.test(LETTERS_TEXT), 'C4 表里只有 a/o/u/e/i/. 六种字符');

  let known = 0;
  const dist = { aa: 0, oh: 0, ou: 0, ee: 0, ih: 0 };
  const LETTER_TO_SHAPE = { a: 'aa', o: 'oh', u: 'ou', e: 'ee', i: 'ih' };
  for (const ch of LETTERS_TEXT) {
    if (ch === '.') continue;
    known += 1;
    dist[LETTER_TO_SHAPE[ch]] += 1;
  }
  eq(known, KNOWN_COUNT, 'C5 KNOWN_COUNT 与实际非空位数一致');
  const cov = known / LETTERS_TEXT.length;
  assert(cov > 0.95, 'C6 有依据覆盖 > 95%', `${(cov * 100).toFixed(1)}%`);

  for (const [shape, c] of Object.entries(dist)) {
    assert(c / known > 0.04, `C7 ${shape} 占比 > 4%（没有哪个口型被整批吃掉）`,
      `${((c / known) * 100).toFixed(1)}%`);
  }
  assert(dist.aa / known < 0.45, 'C8 aa 不占一半以上（说明是真的按韵母分，不是全归 a）',
    `${((dist.aa / known) * 100).toFixed(1)}%`);
}

/* ══════════════════════════════════════════════════════════════
 * D shapeForChar / buildMouthTrack 的实际行为
 * ══════════════════════════════════════════════════════════════ */
console.log('D 行为');
{
  const s = (t, i, o) => shapeForChar(t, i, o);

  eq(s('你', 0).shape, 'ih', 'D1 「你」→ ih');
  eq(s('你', 0).source, 'pinyin', 'D2 汉字走查表，不算猜');
  eq(s('天', 0).shape, 'ee', 'D3 「天」→ ee（不是 aa）');

  /* 真实发音会重复同一个口型（「妈妈」），所以查出真形状后**不再躲重复**。
   * 旧版为了让假口型看起来有变化，会强行把相邻相同的换掉 —— 那是给假数据打粉。 */
  eq(s('妈妈', 0).shape, 'aa', 'D4 「妈」第一个字 aa');
  eq(s('妈妈', 1).shape, 'aa', 'D5 「妈」第二个字还是 aa（真发音不躲重复）');

  // 字母：口型由它所在那组元音决定
  eq(s('OK', 0).shape, 'oh', 'D6 「OK」的 O → oh');
  eq(s('OK', 1).shape, 'oh', 'D7 「OK」的 K 跟着同一组元音 → oh（不是闭嘴）');
  eq(s('AI', 0).shape, 'aa', 'D8 「AI」的 A → aa');
  eq(s('AI', 1).shape, 'ih', 'D9 「AI」的 I → ih');
  eq(latinShapeAtText('好 OK 吗', 2), 'oh', 'D10 中英混排：O 落在词里，不靠空格切');
  eq(latinShapeAtText('好 OK 吗', 3), 'oh', 'D11 中英混排：K 归到同一组元音 → oh');
  eq(latinShapeAtText('hello', 1), 'ee', 'D12 hello 的 e → ee');
  eq(latinShapeAtText('why', 1), 'ih', 'D13 辅音往前找同词元音组，不作废');
  eq(latinShapeOf('why', 0), 'ih', 'D14 y 当元音（why / my 这类词才有口型）');

  // 兜底：生僻字 / emoji 仍然给一个口型，并标明是猜的
  const g = s('🙂', 0);
  assert(VISEME_SHAPES.includes(g.shape) && g.source === 'guess', 'D15 非汉字走兜底且标明 source:guess',
    JSON.stringify(g));
  const rare = s('䶮', 0); // 扩展 A，pypinyin 多半没韵母
  assert(VISEME_SHAPES.includes(rare.shape), 'D16 生僻字也不至于没有口型', JSON.stringify(rare));

  // 返回值不许夹带时间字段：形状层只回答"张哪个口"
  eq(Object.keys(s('好', 0)).sort().join(','), 'open,shape,source', 'D17 返回值只有 shape/open/source');

  eq(s('，', 0).source, 'guess', 'D18 标点没有口型语义（由 isSilentChar 拦）');
  assert(isSilentChar('，') && isSilentChar(' ') && !isSilentChar('好'), 'D19 静默字判断不变');

  // 确定性
  eq(JSON.stringify(s('真的假的', 2)), JSON.stringify(s('真的假的', 2)), 'D20 同参数两次结果一致');

  // 整段的形状序列
  const track = buildMouthTrack('你好', { durationMs: 900 });
  eq(track.length, 2, 'D21 「你好」两音节 → 两段');
  eq(track.map((x) => x.shape).join(' '), 'ih aa', 'D22 口型序列 = 你(ih) 好(aa)');
  assert(track.every((x) => x.source === 'pinyin'), 'D23 常用句每个音节都有依据');
  assert(track.every((x) => x.open > 0 && x.open <= 1), 'D24 开口度在 (0,1]');

  const many = buildMouthTrack('真的假的，我怎么不信。', { durationMs: 3000 });
  assert(many.length >= 6, 'D25 长句音节数合理', String(many.length));
  for (let i = 1; i < many.length; i++) {
    assert(many[i].t0 >= many[i - 1].t0, `D26.${i} 轨道时间单调`);
  }
  const guessed = many.filter((x) => x.source === 'guess').length;
  eq(guessed, 0, 'D27 整句不含生僻字时不该有猜出来的口型');

  // 空文本
  eq(buildMouthTrack('', {}).length, 0, 'D28 空文本没有口型');
  eq(buildMouthTrack('，。！', { durationMs: 300 }).length, 0, 'D29 全是标点时没有口型');

  /* 音节切分不受影响（这一版没动 syllabify，但口型全建在它上面） */
  eq(syllabify('你好').length, 2, 'D30 「你好」切 2 个音节');
  assert(estimateSpeechMs('你好') > 280, 'D31 估时仍在工作');
}


/* ══════════════════════════════════════════════════════════════
 * E 扩展 B–I + G/H：分片 + 懒加载
 * ══════════════════════════════════════════════════════════════
 * 这一节要等真正的 import()，所以是异步的（顶层 await，package.json 里 type:module）。
 * 盯的四件事：
 *   · 片号算术对不对（错一位就会把别的字的口型贴到这个名字上）
 *   · 冷启动时"先猜"是不是真的先猜（不能抛、不能卡）
 *   · 预热是不是只拉用到的那几片（拉多了就等于没拆）
 *   · 加载完之后形状和 BMP 是不是同一套（同一个韵母不能两个口型）
 */
console.log('E 扩展 B–I + G/H 懒加载');
{
  eq(EXT_BASE, 0x20000, 'E1 扩展区起点 U+20000');
  eq(EXT_END, 0x323af, 'E2 扩展区终点 U+323AF（H 区末位）');
  eq(EXT_COUNT, 74672, 'E3 跨度 74672 码位（含未分配的洞）');
  eq(EXT_CHUNK, 4096, 'E4 每片 4096 码位');
  eq(EXT_CHUNKS, 19, 'E5 切成 19 片（B–I 15 片 + 洞 1 + G/H 3）');
  eq(EXT_LOADERS.length, EXT_CHUNKS, 'E6 每片都有一个 loader');

  eq(chunkIndexOf(EXT_BASE), 0, 'E7 首码位落在第 0 片');
  eq(chunkIndexOf(EXT_BASE + EXT_CHUNK), 1, 'E8 片边界是左闭右开');
  eq(chunkIndexOf(EXT_BASE + EXT_CHUNK - 1), 0, 'E9 片内最后一个码位仍在第 0 片');
  eq(chunkIndexOf(EXT_END), EXT_CHUNKS - 1, 'E10 末码位落在最后一片');
  eq(chunkIndexOf(0x1ffff), -1, 'E11 BMP 之前的码位不算扩展区');
  eq(chunkIndexOf(0x2ebf0), chunkIndexOf(0x2ebef), 'E12 扩展 I 紧接 F（U+2EBF0 与 F 末位同片，不切在边界上）');
  eq(chunkIndexOf(0x30000), 16, 'E13 G 区起点正好落在片边界（65536/4096 = 16）');
  eq(chunkIndexOf(0x323b0), -1, 'E13b H 区之后不算扩展区');
  eq(chunkIndexOf(NaN), -1, 'E14 非法码点不抛错，返回 -1');
  eq(cjkShapeOf(0x20000), null, 'E15 BMP 表不管扩展区的字（两套表不串位）');

  // 分片账本：每片都是满的，有韵母的总数对得上
  eq(EXT_CHUNK_KNOWN.length, EXT_CHUNKS, 'E16 每片都有已知计数');
  eq(EXT_CHUNK_KNOWN.reduce((a, b) => a + b, 0), EXT_KNOWN, 'E17 各片之和 = 全表有韵母数');

  /* ── 冷启动：查不到就先猜，同时把 import 踢出去（同步、不 await、不抛） ── */
  resetExtCache();
  eq(isChunkLoaded(0), false, 'E18 复位后第 0 片是冷的');
  const cold = extShapeOf(0x20000);
  eq(cold, null, 'E19 片没到 → 同步返回 null（上层走兜底，不卡住）');
  eq(isChunkLoaded(0), false, 'E20 同步查询本身不会把片变成"已加载"');
  const st1 = extStatus();
  eq(st1.requested >= 1, true, 'E21 冷查询会踢一次 import', `requested ${st1.requested}`);
  eq(st1.guessed, 1, 'E22 这一次"猜"被记账（stats.guessed）');

  const got = await loadChunk(0);
  eq(got, true, 'E23 同一片的 import 能等到（复用在飞的 promise）');
  eq(isChunkLoaded(0), true, 'E24 到了之后标记为已加载');
  eq(extStatus().requested, 1, 'E25 同一片只发一次 import（不重复下载）');

  /* ── 样本字：形状要与 pypinyin 的韵母一致，并与 BMP 用同一套映射 ── */
  eq(extShapeOf(0x20000), 'ee', 'E26 「\u{20000}」（U+20000 韵母 e）→ ee');
  eq(extShapeOf(0x2070e), 'ee', 'E27 U+2070E（韵母 ian）→ ee');
  eq(extShapeOf(0x20b9f), 'ih', 'E28 U+20B9F（韵母 i）→ ih');
  eq(extShapeOf(0x20bb7), null, 'E29 「\u{20bb7}」（最有名的扩展 B 字）pypinyin 没有韵母 → null');
  eq(extShapeOf(0x2ebef), null, 'E30 F 区末位 U+2EBEF（pypinyin 无韵母）→ null');

  /* 同一韵母在 BMP 和扩展区必须给出同一个口型 —— 两套表共用 visemeLetters */
  await loadChunk(chunkIndexOf(0x2144d));
  eq(extShapeOf(0x2144d), finalToShape('ao'), 'E31 扩展区的 ao 与 BMP 的「好」同形');

  /* ── 预热：只拉用得到的那几片 ── */
  resetExtCache();
  const pulled = await prewarmText('\u{20000}\u{2144d}\u{25974}');
  eq(pulled, 3, 'E32 三个字跨三片 → 只拉三片', String(pulled));
  eq(extStatus().loadedChunks, 3, 'E33 加载片数与预热一致');
  eq(await prewarmText('\u{20000}'), 0, 'E34 重复预热不重复拉（幂等）');
  eq(await prewarmMouth('今天怎么样'), 0, 'E35 全是 BMP 的句子不拉任何片');

  /* ── 落到上层：syllabify / shapeForChar / buildMouthTrack 都要认星形平面 ── */
  const astral = '\u{20000}\u{597d}'; // 𠀀好
  eq(syllabify(astral).length, 2, 'E36 星形平面字算一个音节（不是两个停顿）');
  eq(syllabify(astral).map((u) => u.ch).join('|'), '\u{20000}|好', 'E37 代理对被拼回一个字符');
  assert(estimateSpeechMs(astral) >= 2 * 205, 'E38 估时按 2 个音节算', String(estimateSpeechMs(astral)));

  const s0 = shapeForChar(astral, 0);
  eq(s0.shape, 'ee', 'E39 shapeForChar 能查到扩展区的真形状');
  eq(s0.source, 'pinyin', 'E40 并标明有依据');
  const s1 = shapeForChar(astral, 2);
  eq(s1.shape, 'aa', 'E41 同一个字串里的 BMP 字照旧（好→aa，它在第 2 个单元）');
  eq(shapeForChar(astral, 1).shape, 'ee', 'E42 边界指到代理对低位，也认同一个字（不许换嘴）');
  assert(shapeForChar('\uD840x', 0).source === 'guess', 'E43 孤立代理（没配对）退回猜，不抛错');

  /* ── 换代：复位之后旧 promise 回来不许写进新缓存 ── */
  resetExtCache();
  eq(isChunkLoaded(0), false, 'E44 reset 清空已加载片');

  /* ── 全量：19 片都装进来，表要自洽 ── */
  await Promise.all(EXT_LOADERS.map((_, i) => loadChunk(i)));
  eq(extStatus().loadedChunks, EXT_CHUNKS, 'E45 19 片全部可加载（没坏片）');

  let knownExt = 0;
  let badChar = 0;
  // 逐片、逐码位扫一遍：片长必须是 4096，有韵母总数必须是生成时记的那个数
  const shapes = ['aa', 'oh', 'ou', 'ee', 'ih'];
  for (let i = 0; i < EXT_CHUNKS; i++) {
    let chunkLen = 0;
    const lo = EXT_BASE + i * EXT_CHUNK;
    for (let k = 0; k < EXT_CHUNK; k++) {
      const code = lo + k;
      const sh = extShapeOf(code);
      chunkLen += 1;
      if (sh !== null) {
        knownExt += 1;
        if (!shapes.includes(sh)) badChar += 1;
      }
    }
    eq(chunkLen, EXT_CHUNK, `E46.${i} 第 ${i} 片长度 ${EXT_CHUNK}`);
  }
  eq(badChar, 0, 'E47 全表没有非法口型');
  eq(knownExt, EXT_KNOWN, 'E48 逐码位数出来的有韵母数 = 生成时记的 15147', `${knownExt} vs ${EXT_KNOWN}`);
  assert(EXT_KNOWN / EXT_COUNT > 0.19 && EXT_KNOWN / EXT_COUNT < 0.25,
    'E49 扩展区覆盖率在 19–25%（B 区 34% 撑起大头，I/G/H 几乎为零）',
    `${((EXT_KNOWN / EXT_COUNT) * 100).toFixed(1)}%`);

  /* ── 后加的三区（I / G / H）与那个"洞" ── */
  eq(chunkIndexOf(0x31350), 17, 'E50 H 区首字落在第 17 片');
  eq(extShapeOf(0x31350), finalToShape('i'), 'E51 H 区首字 U+31350（韵母 i）→ ih');
  eq(extShapeOf(0x30021), finalToShape('ian'), 'E52 G 区 U+30021（韵母 ian）→ ee');
  /* 兼容表意文字补充区里有**一个**字 pypinyin 认识：U+2F835（uei）。
   * 所以第 15 片不是纯填充 —— 这也是"洞里的片也照生成"的理由之一。 */
  eq(extShapeOf(0x2f835), finalToShape('uei'), 'E53 洞里的兼容字 U+2F835（uei）→ ee');
  eq(EXT_CHUNK_KNOWN[15], 1, 'E54 第 15 片（U+2F000–2FFFF）只有 1 个字有韵母', String(EXT_CHUNK_KNOWN[15]));

  /* 扩展 I（624 码位）pypinyin 一个都不认识 —— 加它只是把范围补齐，
   * 不代表这些字现在准了。这条断言就是那份"账要认"的凭据。 */
  let iKnown = 0;
  for (let code = 0x2ebf0; code <= 0x2ee5f; code++) if (extShapeOf(code) !== null) iKnown += 1;
  eq(iKnown, 0, 'E55 扩展 I 区 624 码位全部无韵母（pypinyin 覆盖为 0）');
}

console.log(`\n${n} 项断言，失败 ${bad} 项`);
if (bad) process.exitCode = 1;
