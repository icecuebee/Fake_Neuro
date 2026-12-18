/**
 * 眼骨行程自检（S1b 前哨）
 *
 * 这一组断言存在的理由：改 `outputScale` 是个"一行改完看起来没事、但会把观感
 * 一起毁掉"的操作。必须在 node 里先把语义钉死，再去浏览器里看效果。
 *
 * 2026-11-25 追加的教训：最初把行程设到 25°，浏览器实测直接翻白眼
 * （虹膜被推出眼眶，只剩眼白；`npm run eye:scan` 可复现那张六档对照图）。
 * 所以这里不只断言"能写进去"，还断言"越界会被夹回来"——
 * 免得下次有人照着"人眼极限 45°"的直觉又调一遍。
 *
 * 用桩对象而不是真 VRM：`VRMLookAtRangeMap` 只是 `{inputMaxValue, outputScale}` 两个数，
 * 没必要为了测四则运算去加载一个 20MB 的模型。
 *
 *   node scripts/check-eye-range.js
 */

import {
  EYE_RANGE_H,
  EYE_RANGE_V,
  EYE_RANGE_SAFE,
  EYE_RANGE_TESTED_BAD,
  readEyeRange,
  setEyeRange,
  eyeAngleFor,
} from '../src/play/eyeRange.js';

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';

let pass = 0;
const failures = [];

function assert(cond, msg) {
  if (cond) pass += 1;
  else failures.push(msg);
}
function near(a, b, eps = 0.05) {
  return Math.abs(a - b) <= eps;
}
function section(title) {
  console.log(`\n${title}`);
}

/** 造一个 bone applier 的桩：默认值按 AvatarSample_A 的实测结果（水平 8 / 垂直 10 / 饱和 90） */
function makeApplier(h = 8, v = 10, inputMax = 90) {
  const rm = (s) => ({ inputMaxValue: inputMax, outputScale: s });
  return {
    rangeMapHorizontalInner: rm(h),
    rangeMapHorizontalOuter: rm(h),
    rangeMapVerticalUp: rm(v),
    rangeMapVerticalDown: rm(v),
  };
}

/* ══════════════════════════════════════════════════════════════
 * A. 读出来的是不是真实值
 * ══════════════════════════════════════════════════════════════ */

section('A. readEyeRange 读到真实行程（不是猜规范默认值）');
{
  const a = makeApplier(8);
  const r = readEyeRange(a);
  assert(r !== null, 'A1 标准 bone applier 应能读出');
  assert(near(r.scale.hIn, 8), 'A2 本模型水平内侧行程 = 8°（规范默认是 10，模型覆盖了）');
  assert(near(r.scale.hOut, 8), 'A3 水平外侧行程 = 8°');
  assert(near(r.scale.vUp, 10), 'A4 垂直上行程本模型是 10° —— 水平与垂直不一致，必须分别读');
  assert(near(r.inputMax.hIn, 90), 'A5 输入饱和角 90° —— 这是"过了 90° 就全饱和"的来历');

  const custom = makeApplier(15);
  assert(near(readEyeRange(custom).scale.hIn, 15), 'A6 自定义行程如实读出，不能被默认值覆盖');

  assert(readEyeRange(null) === null, 'A7 null applier → null，不能抛');
  assert(readEyeRange({}) === null, 'A8 空对象 → null');
  assert(
    readEyeRange({ rangeMapHorizontalInner: { inputMaxValue: 90 } }) === null,
    'A9 只有 inputMaxValue 没有 outputScale → null（缺字段就是不可用，不能当 0 用）',
  );
}

/* ══════════════════════════════════════════════════════════════
 * B. 写进去的是不是目标值
 * ══════════════════════════════════════════════════════════════ */

section('B. setEyeRange 写入水平 10 / 垂直 10');
{
  const a = makeApplier(8);
  const res = setEyeRange(a);
  assert(res.ok === true, 'B1 写入应成功');
  assert(near(a.rangeMapHorizontalInner.outputScale, EYE_RANGE_H), 'B2 水平内侧 → 10');
  assert(near(a.rangeMapHorizontalOuter.outputScale, EYE_RANGE_H), 'B3 水平外侧 → 10');
  assert(near(a.rangeMapVerticalUp.outputScale, EYE_RANGE_V), 'B4 垂直上 → 10');
  assert(near(a.rangeMapVerticalDown.outputScale, EYE_RANGE_V), 'B5 垂直下 → 10');
  assert(near(res.before.scale.hIn, 8), 'B6 before 记录的是改之前的 8 —— 排查时要能回答"原来是多少"');
  assert(near(res.after.scale.hIn, 10), 'B7 after 与 before 不同，不能只回显目标值');
  assert(res.clamped === false, 'B8 正常值不应触发夹取');

  const again = setEyeRange(a);
  assert(near(again.before.scale.hIn, 10), 'B9 重复调用：before 应为上一次的 10');
  assert(near(again.after.scale.hIn, 10), 'B10 重复调用后仍是 10（幂等）');

  assert(setEyeRange(null).ok === false, 'B11 null applier → ok:false，不能假装改成功');
  assert(setEyeRange({}).ok === false, 'B12 expression applier（无 rangeMap）→ ok:false 并给 reason');
  assert(typeof setEyeRange({}).reason === 'string', 'B13 失败要说原因，不能只返回 false');

  // 2026-11-25：饱和角必须跟着行程一起写，否则增益还是 1/9
  assert(
    near(a.rangeMapHorizontalInner.inputMaxValue, EYE_RANGE_H),
    'B14 水平饱和角被一起写成 10 —— 只改 outputScale 的话"眼 10°"其实是"输入 90° 才转 10°"',
  );
  assert(near(a.rangeMapVerticalUp.inputMaxValue, EYE_RANGE_V), 'B15 垂直饱和角同理');
  assert(
    near(res.after.inputMax.hIn, EYE_RANGE_H),
    'B16 after 里能读到饱和角 —— 探针要回答"到底改成了多少"，不能只看 outputScale',
  );
}

/* ══════════════════════════════════════════════════════════════
 * C. 安全区间：25° 这条路已经被实测堵死
 * ══════════════════════════════════════════════════════════════ */

section('C. 越界写入被夹回 —— 25° 会翻白眼，这个门必须挡住');
{
  // 这一条是整个文件里最重要的一条：它不是"防御性编程"，
  // 是"有人试过 25°，结果是只剩眼白"的可执行记录。
  assert(
    EYE_RANGE_TESTED_BAD > EYE_RANGE_SAFE.max,
    `C0 实测越界值 ${EYE_RANGE_TESTED_BAD}° 必须大于上限 ${EYE_RANGE_SAFE.max}°，否则这个门形同虚设`,
  );

  const bad = makeApplier(8);
  const r0 = setEyeRange(bad, { h: EYE_RANGE_TESTED_BAD });
  assert(near(bad.rangeMapHorizontalInner.outputScale, EYE_RANGE_SAFE.max), 'C1 传 25° → 被夹到 20°（眼皮挡不住更大的）');
  assert(r0.clamped === true, 'C2 夹取要如实上报 clamped:true');

  const tiny = makeApplier(8);
  setEyeRange(tiny, { h: 2, v: 2 });
  assert(near(tiny.rangeMapHorizontalInner.outputScale, EYE_RANGE_SAFE.min), 'C3 行程 2° → 夹到 6°（低于 6 等于不动）');

  const asym = makeApplier(8);
  setEyeRange(asym, { h: 10, v: 14 });
  assert(near(asym.rangeMapHorizontalInner.outputScale, 10), 'C4 水平可单独给');
  assert(near(asym.rangeMapVerticalUp.outputScale, 14), 'C5 垂直可单独给，不被水平覆盖');
}

/* ══════════════════════════════════════════════════════════════
 * D. 映射语义：前 10° 一比一，之后封顶
 * ══════════════════════════════════════════════════════════════ */

section('D. 增益 1:1 —— 前 10° 严格跟随，之后封顶');
{
  assert(near(eyeAngleFor(8, 10), 8, 0.02), 'D1 输入 8° → 眼转 8°（一比一，"看得见的侧视"）');
  assert(near(eyeAngleFor(10, 10), 10, 0.02), 'D2 输入 10° → 正好吃满行程');
  assert(near(eyeAngleFor(20, 10), 10, 0.02), 'D3 输入 20° → 封顶 10°，不会继续放大');
  assert(near(eyeAngleFor(-8, 10), -8, 0.02), 'D4 负号保留 —— 左右方向不能丢');

  // 旧语义（模型自带）作为对照留在这里：它不是"错的历史"，是"为什么以前她像人偶"
  assert(near(eyeAngleFor(8, 10, 90), 0.89, 0.02), 'D5 旧增益 1/9：输入 8° 只转 0.89° —— 这就是"眼球没动"的来源');
  assert(near(eyeAngleFor(89, 10, 90), 9.89, 0.02), 'D6 旧增益下要 89° 才接近 10°，而 89° 已经该转头了');

  // 单调 + 有界：任何输入都不该超过行程，也不该随输入回落
  let prev = -1;
  let bounded = true;
  let monotonic = true;
  for (let d = 0; d <= 60; d += 0.5) {
    const v = eyeAngleFor(d, EYE_RANGE_H);
    if (v > EYE_RANGE_H + 1e-9) bounded = false;
    if (v < prev - 1e-9) monotonic = false;
    prev = v;
  }
  assert(bounded, 'D7 输出永远不超过行程（10°），否则就是翻白眼');
  assert(monotonic, 'D8 输出随输入单调不减（回落 = 画面上的抽动）');
}

/* ══════════════════════════════════════════════════════════════
 * E. 契约：10° 之后必须交给头颈
 * ══════════════════════════════════════════════════════════════ */

section('E. 10° 覆盖不了 89° —— 头颈仍然不是可选项');
{
  const covered = Math.abs(eyeAngleFor(89, EYE_RANGE_H));
  const residual = 89 - covered;
  assert(near(covered, EYE_RANGE_H, 0.01), 'E1 89° 输入封顶 10°（眼眶边界，不能靠眼睛硬扛）');
  assert(residual > 75, `E2 89° 时还剩 ${residual.toFixed(1)}° 没被覆盖 —— 只能由颈+头承担`);
  assert(residual < 85, 'E3 残余量在人的舒适转头范围（单侧约 70–80°）以内，说明头颈接得住');

  // 换成 1:1 以后，25° 这种"近距离斜一眼"眼睛就封顶了 ——
  // 所以更不能靠眼睛：S1b 的残差（≤10°）才是眼睛真正的工作区间。
  assert(near(eyeAngleFor(25, EYE_RANGE_H), EYE_RANGE_H, 1e-9), 'E4 25° 输入即封顶：眼睛独自承担不了斜视，必须头颈接手');

  // 眼睛真正要覆盖的是"头颈分完剩下的残差"，而眼程必须 ≥ 那个残差才能 1:1 跟随
  const typicalResidual = 7.9; // 实测：目标 32.5° 时，颈分走 24.6°，剩 7.9°
  assert(
    near(eyeAngleFor(typicalResidual, EYE_RANGE_H), typicalResidual, 0.01),
    'E5 S1b 的残差（≈8°）落在 1:1 区间内 —— 这才是这一步修增益的意义',
  );
}

/* ══════════════════════════════════════════════════════════════
 * 汇总
 * ══════════════════════════════════════════════════════════════ */

console.log('\n' + '='.repeat(52));
if (failures.length) {
  console.log(`${RED}✗ ${failures.length} 项失败${RESET} / 通过 ${pass} 项\n`);
  for (const f of failures) console.log(`${RED}  · ${f}${RESET}`);
  process.exitCode = 1;
} else {
  console.log(`${GREEN}✓ 全部通过${RESET}（${pass} 项断言）`);
  console.log(`${DIM}行程 10°：上限 20° 是实测眼眶边界；再大不是"看得更远"，是"翻白眼"。${RESET}`);
}
