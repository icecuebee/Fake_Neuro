/**
 * 控制延迟指标自检
 *
 * 这个模块只有一个危险点：**百分位算错 1 位**的时候，所有结论看起来都
 * 合理，但数字是错的。所以这里不测"大概对"，逐个数地测：
 *
 *   最近秩百分位 / 达标边界（恰好 500 算不算）/ 按来源分开 /
 *   环形容量 / 脏输入 / 空样本
 *
 *   node scripts/check-control-latency.js
 */

import { createControlLatency, OK_MS } from '../src/play/controlLatency.js';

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
function section(t) {
  console.log(`\n${t}`);
}
function eq(a, b, msg) {
  assert(a === b, `${msg}（期望 ${b}，实际 ${a}）`);
}

/* ── A. 空样本不能说谎 ── */
section('A. 空样本');
{
  const l = createControlLatency();
  const s = l.stats();
  eq(s.n, 0, 'A1 空样本 n=0');
  eq(s.p50, null, 'A2 空样本 p50 必须是 null，不能是 0');
  eq(s.okRate, null, 'A3 空样本达标率必须 null');
  eq(l.format(), null, 'A4 空样本不产出面板文字');
  eq(l.reflexLine(), null, 'A5 空样本不产出反射文字');
}

/* ── B. 百分位：最近秩 ── */
section('B. 百分位');
{
  const l = createControlLatency();
  l.record('reflex', 200);
  eq(l.stats().p50, 200, 'B1 单样本 p50 = 它自己');
  eq(l.stats().p90, 200, 'B2 单样本 p90 = 它自己');

  const l2 = createControlLatency();
  [100, 200, 300, 400, 500].forEach((ms) => l2.record('reflex', ms));
  eq(l2.stats().p50, 300, 'B3 5 个样本的 p50 是第 3 个（最近秩，不插值）');
  eq(l2.stats().p90, 500, 'B4 p90 落在最后一个');
  eq(l2.stats().max, 500, 'B5 max 是最大值');

  const l3 = createControlLatency();
  [900, 100, 500, 300].forEach((ms) => l3.record('reflex', ms));
  eq(l3.stats().p50, 300, 'B6 乱序进来也要先排序');
}

/* ── C. 达标边界 ── */
section('C. 达标线');
{
  const l = createControlLatency();
  l.record('reflex', 500);
  eq(l.stats().ok, 1, 'C1 恰好 500 ms 算达标（"≤500"）');
  l.record('reflex', 501);
  eq(l.stats().ok, 1, 'C2 501 ms 不算');
  eq(l.stats().okRate, 0.5, 'C3 达标率 = 1/2');

  eq(OK_MS, 500, 'C4 判据常量是 500 ms');
}

/* ── D. 按来源分开 ── */
section('D. 分来源');
{
  const l = createControlLatency();
  l.record('reflex', 300);
  l.record('reflex', 700);
  l.record('dialogue', 2000);
  const s = l.stats();
  eq(s.n, 3, 'D1 总数含所有来源');
  eq(s.bySource.reflex.n, 2, 'D2 reflex 单独计数');
  eq(s.bySource.dialogue.n, 1, 'D3 dialogue 单独计数');
  eq(s.bySource.reflex.ok, 1, 'D4 达标只按 reflex 自己算');
  assert(!/2000/.test(l.reflexLine() ?? ''), 'D5 反射那行不能混进 2 s 的对话延迟');
  eq(s.bySource.dialogue.p50, 2000, 'D6 对话那条单独看');
}

/* ── E. 环形容量与脏输入 ── */
section('E. 容量与脏输入');
{
  const l = createControlLatency({ capacity: 3 });
  [100, 200, 300, 400, 500].forEach((ms) => l.record('reflex', ms));
  eq(l.size, 3, 'E1 只留最近 capacity 条');
  eq(l.stats().p50, 400, 'E2 留下的是最近的三个（300/400/500）');

  const bad = l.record('reflex', -1);
  eq(bad, null, 'E3 负数不记录');
  eq(l.record('reflex', NaN), null, 'E4 NaN 不记录');
  eq(l.size, 3, 'E5 脏输入不占容量');

  eq(l.record('reflex', 123.6), 124, 'E6 小数四舍五入成整数毫秒');
}

/* ── F. 文字与重置 ── */
section('F. 输出与重置');
{
  const l = createControlLatency();
  [200, 300, 900].forEach((ms) => l.record('reflex', ms));
  const line = l.format();
  assert(/p50 300 ms/.test(line), `F1 format 要带 p50，实际「${line}」`);
  assert(/≤500 ms 2\/3/.test(line), `F2 format 要带达标比，实际「${line}」`);
  assert(/反射 2\/3/.test(l.reflexLine() ?? ''), 'F3 reflexLine 的计数格式');

  l.reset();
  eq(l.size, 0, 'F4 reset 清空');
  eq(l.stats().n, 0, 'F5 reset 后统计也归零');
}

/* ── 结果 ── */
console.log(`\n${'─'.repeat(56)}`);
if (failures.length === 0) {
  console.log(`${GREEN}✓ 全部通过${RESET}  ${pass} 项断言`);
} else {
  console.log(`${RED}✗ ${failures.length} 项失败${RESET} / 共 ${pass + failures.length} 项\n`);
  for (const f of failures) console.log(`  ${RED}·${RESET} ${f}`);
  process.exitCode = 1;
}
console.log(`${DIM}  控制延迟：分来源 / 最近秩百分位 / ≤500 ms 达标率${RESET}`);
