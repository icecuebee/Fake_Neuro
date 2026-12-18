/**
 * 口型跟随自检（假时钟，不发声）
 *
 * 跑：node scripts/check-lipsync.js
 *
 * 这一层只做一件事：**什么时候张哪个口**。错法都很安静 ——
 * 段与段之间差一段时间会"闪一下"，时间倒流会让某一帧的张嘴度变成负数，
 * 待机时返回口型会让嘴一直半张着。所以断言盯的是边界条件：
 *   - 第一条边界之前不许是"死嘴"，也不许张太大
 *   - 相邻两条边界之间，口型必须连续推进，不许回退
 *   - 标点没有边界（实测如此），但不能因此把前后两个字挤成一段
 *   - end / stop / 重复 begin 之后状态要干净
 */

import { createLipsync } from '../src/play/lipsync.js';
import { estimateSpeechMs } from '../src/compile/visemes.js';

let n = 0;
let bad = 0;
function assert(cond, name, detail) {
  n += 1;
  if (!cond) {
    bad += 1;
    console.log(`  ✗ ${name}${detail !== undefined ? `\n      → ${detail}` : ''}`);
  }
}

const TEXT = '你今天看起来有点累，是不是没睡好？';

function mk() {
  let t = 0;
  const ls = createLipsync({ now: () => t, seed: 3 });
  return { ls, at: (ms) => { t = ms; }, tick: (ms) => { t += ms; return t; } };
}

/* ── A 基本流程 ── */
console.log('A 基本流程');
{
  const { ls, at } = mk();
  at(0);
  ls.begin(TEXT, 0);
  assert(ls.active === true, 'A1 begin 之后 active');

  // 第一条边界之前：声音已经在响，嘴不该是死的，也不该张满
  const pre = ls.sample(0);
  assert(pre && pre.open > 0 && pre.open < 0.15, 'A2 首条边界之前是小开口（不是闭嘴也不是张嘴）',
    JSON.stringify(pre));

  ls.word({ charIndex: 0, charLength: 1, atMs: 400 });
  const at400 = ls.sample(400);
  assert(at400 && at400.open > 0.1, 'A3 边界到来时立刻有口型', JSON.stringify(at400));

  // 当前词还没有下一条边界 → 按字数估着往下走
  const later = ls.sample(400 + 600);
  assert(later !== null, 'A4 下一条边界没来也能继续动（不会卡在第一个字）', JSON.stringify(later));

  ls.word({ charIndex: 1, charLength: 2, atMs: 1100 });
  assert(ls.stats.words === 2, 'A5 记了两条边界', String(ls.stats.words));
  const segs = ls.segments;
  assert(segs.length >= 1, 'A6 第一条边界那段被坐实', String(segs.length));
  assert(segs[0].fromMs === 400 && segs[0].toMs === 1100, 'A7 坐实的区间是 [400, 1100]',
    JSON.stringify(segs[0]));

  // 段内采样必须落在段里
  const mid = ls.sample(700);
  assert(mid !== null && mid.open > 0, 'A8 段内采样有口型');

  /* 形状来源要说清楚：这句全是常用字，不该有一个落到哈希兜底。
   * （2026-12-10 起 shapeForChar 查韵母表，返回 source:'pinyin'|'guess'） */
  assert(ls.stats.pinyin > 0 && ls.stats.guess === 0, 'A9 常用字的形状都有依据（无兜底段）',
    `pinyin ${ls.stats.pinyin} / guess ${ls.stats.guess}`);
}

/* ── B 连续推进，不许回退 ── */
console.log('B 单调性');
{
  const { ls } = mk();
  ls.begin(TEXT, 0);
  // 逐字报，每 200 ms 一个（模拟真实 SAPI）
  const seen = [];
  for (let i = 0; i < TEXT.length; i++) {
    if ('，？'.includes(TEXT[i])) continue;
    ls.word({ charIndex: i, charLength: 1, atMs: 300 + seen.length * 200 });
    seen.push(i);
  }
  const segs = ls.segments;
  let monotonic = true;
  for (let i = 1; i < segs.length; i++) {
    if (segs[i].fromMs < segs[i - 1].fromMs) monotonic = false;
    if (segs[i - 1].toMs > segs[i].fromMs + 1) monotonic = false;
  }
  assert(monotonic, 'B1 段的时间轴单调不重叠');
  /* 最后一条边界之后说的那一段**要等 end() 才坐实** —— 在它之前结束时刻是未知的。
   * 所以段数 = 边界数 - 1 是正确行为，不是漏了一段。 */
  assert(segs.length === seen.length - 1, 'B2 除最后一段外都已坐实', `${segs.length} vs ${seen.length - 1}`);
  assert(ls.stats.segments === segs.length, 'B2b segments 计数与实际段数一致');
  assert(segs.every((s) => s.toMs > s.fromMs), 'B3 没有零长度或负长度段');
}

/* ── C 时间倒流 / 重复边界 ── */
console.log('C 脏输入');
{
  const { ls } = mk();
  ls.begin(TEXT, 0);
  ls.word({ charIndex: 0, charLength: 1, atMs: 500 });
  ls.word({ charIndex: 1, charLength: 1, atMs: 900 });
  const before = ls.stats.outOfOrder;
  ls.word({ charIndex: 5, charLength: 1, atMs: 700 }); // 回到过去
  assert(ls.stats.outOfOrder === before + 1, 'C1 时间倒流的边界被忽略并计数',
    String(ls.stats.outOfOrder));
  const segs = ls.segments;
  assert(segs.every((s) => s.toMs > s.fromMs), 'C2 负长度段没有混进来');

  // 重复同一时刻
  ls.word({ charIndex: 6, charLength: 1, atMs: 900 });
  assert(ls.segments.every((s) => s.toMs > s.fromMs), 'C3 同一毫秒的重复边界也不产生负长度');

  // 越界 charIndex
  ls.word({ charIndex: 999, charLength: 3, atMs: 1500 });
  assert(true, 'C4 越界 charIndex 不抛错');
}

/* ── D 标点 ── */
console.log('D 标点');
{
  const { ls } = mk();
  ls.begin('好，走。', 0);
  ls.word({ charIndex: 0, charLength: 1, atMs: 300 }); // 好
  ls.word({ charIndex: 2, charLength: 1, atMs: 900 }); // 走（跳过逗号）
  const segs = ls.segments;
  assert(segs.length === 1, 'D1 逗号不产生口型段', String(segs.length));
  assert(segs[0].toMs === 900, 'D2 但逗号的时长算在前一个字里（0.3→0.9 s）',
    JSON.stringify(segs[0]));

  // 整段都是标点：给中性小开口，别让嘴突然闭上
  const p2 = mk();
  p2.ls.begin('。', 0);
  p2.ls.word({ charIndex: 0, charLength: 1, atMs: 200 });
  const s = p2.ls.sample(300);
  assert(s && s.open > 0 && s.open <= 0.2, 'D3 纯标点段给中性小开口', JSON.stringify(s));
  assert(p2.ls.stats.guess === 1, 'D4 纯标点段是猜出来的（没有韵母可查）', String(p2.ls.stats.guess));
}

/* ── E 结束与打断 ── */
console.log('E 结束');
{
  const { ls } = mk();
  ls.begin('外面好像要下雨了。', 0);
  ls.word({ charIndex: 0, charLength: 1, atMs: 300 });
  ls.word({ charIndex: 1, charLength: 2, atMs: 800 });
  ls.end(1400);
  assert(ls.stats.closedByEnd === 1, 'E1 end 收尾了最后一段');
  const segs = ls.segments;
  assert(segs[segs.length - 1].toMs <= 1400, 'E2 最后一段不超过结束时刻',
    String(segs[segs.length - 1].toMs));
  assert(ls.sample(5000) === null, 'E3 说完之后闭嘴');

  const { ls: ls2 } = mk();
  ls2.begin(TEXT, 0);
  ls2.word({ charIndex: 0, charLength: 1, atMs: 300 });
  ls2.stop();
  assert(ls2.active === false && ls2.sample(400) === null, 'E4 stop 之后立刻闭嘴');
  assert(ls2.segments.length === 0, 'E5 stop 清空段');
}

/* ── F 没 begin 就来的边界 ── */
console.log('F 未开口');
{
  const { ls } = mk();
  ls.word({ charIndex: 0, charLength: 1, atMs: 300 });
  assert(ls.stats.words === 0, 'F1 没 begin 时忽略边界', String(ls.stats.words));
  assert(ls.sample(0) === null, 'F2 没开口时闭嘴');

  const { ls: ls2 } = mk();
  ls2.begin(TEXT, 0);
  ls2.word({ charIndex: 0, charLength: 1, atMs: 300 });
  ls2.begin(TEXT, 0); // 重新开口
  assert(ls2.segments.length === 0 && ls2.stats.words === 0, 'F3 重新 begin 会清掉上一轮');
}

/* ── G 确定性 ── */
console.log('G 确定性');
{
  const a = mk();
  const b = mk();
  for (const x of [a, b]) {
    x.ls.begin(TEXT, 0);
    x.ls.word({ charIndex: 0, charLength: 3, atMs: 300 });
    x.ls.word({ charIndex: 3, charLength: 3, atMs: 1000 });
  }
  assert(JSON.stringify(a.ls.segments) === JSON.stringify(b.ls.segments),
    'G1 同一文本同一 seed → 同一口型序列');
}

/* ── H 统计能对上 ── */
console.log('H 统计');
{
  const { ls } = mk();
  ls.begin(TEXT, 0);
  ls.word({ charIndex: 0, charLength: 1, atMs: 420 });
  assert(ls.stats.firstBoundaryLagMs === 420, 'H1 首条边界滞后被记下来', String(ls.stats.firstBoundaryLagMs));
  assert(ls.stats.lastBoundaryMs === 420, 'H2 末条边界时刻被记下来');
  assert(ls.text === TEXT, 'H3 text 保留');
}

/* ── I 与估算轨的差距（这一版要解决的那个问题） ── */
console.log('I 旧做法的漂移');
{
  const est = estimateSpeechMs(TEXT);
  /* 实测 SAPI 说这句 4745 ms（scripts/probe-sapi-boundary.mjs）。
   * 这里只钉住"估算确实短一截"，具体数字随音色/机器变，不做硬断言。 */
  assert(est < 4745, 'I1 估算时长比实测短（这就是旧口型轨提前结束的原因）', `${est} vs 4745`);
  assert(est > 2000, 'I2 估算不是离谱地短', String(est));
}

console.log(`\n${n} 项断言，失败 ${bad} 项`);
if (bad) process.exitCode = 1;
