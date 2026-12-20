/**
 * 注意意愿自检（S1c）
 *
 * 这一层只有三句话，但每一句都能单独坏掉，而且坏掉之后画面上的表现完全不同：
 *
 *   1) 看不见就不转。坏了 → 玩家走到背后，她照样偏 45°（S1b 的状态）。
 *   2) 余光里有人要转。坏了 → 她变成"只有正对才反应"的人偶，比不转更像机器。
 *   3) 放手要比抓住慢。坏了 → 站在视野边界上，她的头跟着噪声左右抽。
 *
 *   第三句是唯一没法靠读代码确认的，所以 C / D 两节专门测它。
 *
 *   node scripts/check-attention.js
 */

import {
  ATTENTION,
  WANT_BY_VISIBILITY,
  wantFor,
  createAttention,
} from '../src/play/attention.js';
import { VISIBILITY } from '../src/perceive/gate.js';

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
function near(a, b, eps = 0.02) {
  return Math.abs(a - b) <= eps;
}
function section(title) {
  console.log(`\n${title}`);
}

/** 造一个 gate 的实体条目，只保留本层关心的字段 */
function entry(visibility, extra = {}) {
  const seen = visibility === VISIBILITY.CLEAR
    || visibility === VISIBILITY.PARTIAL
    || visibility === VISIBILITY.PERIPHERAL;
  return { id: 'player_1', visibility, seen, heard: false, ...extra };
}

/* ── A. 表与 gate 的枚举必须一一对应 ── */
section('A. 覆盖：gate 的每一档都必须有明确态度');
{
  const all = Object.values(VISIBILITY);
  const missing = all.filter((v) => !(v in WANT_BY_VISIBILITY));
  assert(missing.length === 0, `A1 有档位没有定义意愿：${missing.join(', ')}（会在运行时静默取 0）`);
  assert(all.length === 7, `A2 gate 现在有 ${all.length} 档，若新增了档位这条要跟着改`);

  const vals = Object.values(WANT_BY_VISIBILITY);
  assert(vals.every((v) => v >= 0 && v <= 1), 'A3 意愿必须落在 0..1');
  assert(WANT_BY_VISIBILITY[VISIBILITY.CLEAR] === 1, 'A4 clear 必须是满值（正在看她）');
}

/* ── B. 「看不见不转、余光要转」两条主契约 ── */
section('B. 主契约：看得见才转');
{
  // 看不见的四档必须严格为 0。这条挂了 = S1c 白做
  for (const v of [VISIBILITY.OCCLUDED, VISIBILITY.OUT, VISIBILITY.FAR, VISIBILITY.CLOSE]) {
    const e = entry(v);
    assert(e.seen === false, `B1 ${v} 在 gate 里本该是 seen=false`);
    assert(wantFor(e) === 0, `B2 ${v} 的意愿必须是 0，实际 ${wantFor(e)} —— 看不见也转 = 人偶`);
  }

  // 看得见的三档必须明确大于 0，且 clear 最大
  assert(near(wantFor(entry(VISIBILITY.CLEAR)), 1), 'B3 clear → 1');
  assert(wantFor(entry(VISIBILITY.PERIPHERAL)) > 0.5, 'B4 余光里有人要转（否则人偶只会正对反应）');
  assert(wantFor(entry(VISIBILITY.PARTIAL)) > 0.5, 'B5 半挡着也要转（知道那边有人）');
  assert(
    wantFor(entry(VISIBILITY.CLEAR)) >= wantFor(entry(VISIBILITY.PERIPHERAL)),
    'B6 clear 的意愿不该低于 peripheral',
  );

  // 没有实体 / 未知档位
  assert(wantFor(null) === 0, 'B7 场景里没人 → 0');
  assert(wantFor(undefined) === 0, 'B8 undefined → 0');
  assert(wantFor({ visibility: 'wat', seen: true }) === 0, 'B9 未知档位 → 0，不能默认满值');

  // 双重保险：即使有人往表里给 occluded 写了非零，seen=false 仍然拦住
  const hacked = Object.create(ATTENTION);
  hacked.byVisibility = { ...WANT_BY_VISIBILITY, occluded: 1 };
  assert(
    wantFor({ visibility: VISIBILITY.OCCLUDED, seen: false }, hacked) === 0,
    'B10 seen 是硬闸：表写错也不能让"看不见"转起来',
  );
}

/* ── C. 听觉：背后喊一声要回头 ── */
section('C. 听觉穿透视野');
{
  const behind = entry(VISIBILITY.OUT, { heard: true });
  assert(behind.seen === false, 'C1 背后时视觉确实是看不见的');
  assert(near(wantFor(behind), ATTENTION.heardWant), `C2 背后喊一声 → ${ATTENTION.heardWant}（偏过头去听）`);
  assert(wantFor(behind) > 0 && wantFor(behind) < 1, 'C3 不能是 0（听不见=没耳朵），也不能是 1（那是循声定位）');

  assert(wantFor(entry(VISIBILITY.CLEAR, { heard: true })) === 1, 'C4 看得见又听见：取 max 不叠加，仍是 1');
  assert(wantFor(entry(VISIBILITY.OUT, { heard: false })) === 0, 'C5 没声音就是 0');
}

/* ── D. 不对称平滑：抓住快、放手慢 ── */
section('D. 不对称平滑（唯一必须靠跑数值确认的一条）');
{
  const a = createAttention();
  a.reset();
  for (let i = 0; i < 30; i++) a.update(entry(VISIBILITY.OUT), 1 / 60);
  assert(a.want === 0, 'D1 一直看不见：稳在 0');

  // 上升：看见之后 0.1 s
  for (let i = 0; i < 6; i++) a.update(entry(VISIBILITY.CLEAR), 1 / 60);
  const up01 = a.want;
  assert(up01 > 0.6, `D2 看见 0.1s 后意愿应已过 0.6，实际 ${up01.toFixed(3)}（捕获要快）`);

  // 收敛到 1
  for (let i = 0; i < 60; i++) a.update(entry(VISIBILITY.CLEAR), 1 / 60);
  assert(near(a.want, 1, 0.01), `D3 1 秒内收敛到 1，实际 ${a.want.toFixed(3)}`);
  assert(a.want <= 1, 'D4 不能越过 1');

  // 下降：看不见之后 0.1 s
  const b = createAttention();
  for (let i = 0; i < 120; i++) b.update(entry(VISIBILITY.CLEAR), 1 / 60);
  for (let i = 0; i < 6; i++) b.update(entry(VISIBILITY.OUT), 1 / 60);
  const down01 = b.want;
  assert(down01 > 0.7, `D5 看不见 0.1s 后应仍 >0.7（人会愣一下才放弃），实际 ${down01.toFixed(3)}`);
  assert(down01 > up01, `D6 核心不对称：同样 0.1 s，放手(${down01.toFixed(2)}) 必须比抓住(${up01.toFixed(2)}) 慢`);

  // 但也不能永远不放手
  for (let i = 0; i < 90; i++) b.update(entry(VISIBILITY.OUT), 1 / 60);
  assert(b.want < 0.1, `D7 离开 1.5s 后基本放开，实际 ${b.want.toFixed(3)}`);
}

/* ── E. 视野边界：闸门式的开关不能让它抽 ── */
section('E. 边界抖动（站在视野锥边缘来回挪）');
{
  const a = createAttention();
  for (let i = 0; i < 120; i++) a.update(entry(VISIBILITY.PERIPHERAL), 1 / 60);

  let lo = 1;
  let hi = 0;
  // 12.5 Hz 的判定在 60 Hz 的渲染里交替出现：进、出、进、出……
  for (let i = 0; i < 240; i++) {
    const vis = Math.floor(i / 5) % 2 === 0 ? VISIBILITY.PERIPHERAL : VISIBILITY.OUT;
    a.update(entry(vis), 1 / 60);
    if (i > 60) {
      lo = Math.min(lo, a.want);
      hi = Math.max(hi, a.want);
    }
  }
  const swing = hi - lo;
  assert(swing < 0.12, `E1 边界抖动时意愿摆幅应 <0.12（对应头 <5°），实际 ${swing.toFixed(3)}`);
  assert(hi < 1 && lo > 0.5, `E2 也不该直接塌成 0 或冲到 1，实际 ${lo.toFixed(2)}–${hi.toFixed(2)}`);
}

/* ── F. 异常输入 ── */
section('F. 异常输入不能崩');
{
  const a = createAttention();
  assert(a.update(null, 1 / 60) === 0, 'F1 首帧没人：0');
  assert(Number.isFinite(a.update(null, 0)), 'F2 dt=0 不产生 NaN');
  assert(Number.isFinite(a.update(entry(VISIBILITY.CLEAR), -1)), 'F3 dt 为负不产生 NaN');
  assert(Number.isFinite(a.update(entry(VISIBILITY.CLEAR), 99)), 'F4 dt 巨大（切标签页回来）也不越界');
  assert(a.want >= 0 && a.want <= 1, `F5 dt=99 之后仍在 0..1，实际 ${a.want}`);
  a.reset();
  assert(a.want === 0, 'F6 reset 回 0');
  assert(a.state.visibility === null, 'F7 reset 清掉档位');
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
console.log(`${DIM}  意愿层：看得见才转 / 余光要转 / 放手比抓住慢${RESET}`);
