/**
 * 头颈分段自检（S1b）
 *
 * 这一组断言存在的理由：
 *   分段函数是**观感的骨架**，而观感没法断言 —— 能断言的只有它的几何契约。
 *   契约有四条，任何一条破了，画面上都会立刻出问题：
 *
 *   1) 眼睛永远不需要超过眼程（10°）。破了 → 虹膜被推出眼眶，翻白眼。
 *   2) 颈和头不会跳着走。破了 → 转到 35° 时脖子"咔"一下。
 *   3) 超过 55° 就停。破了 → 玩家走到背后，她把头拧成 180°（恐怖片）。
 *   4) 符号一致：目标在她右边 → 骨骼轴 up 取负。
 *      破了 → 她朝反方向转头，但"看起来也在动"，最难靠截图发现。
 *
 *   node scripts/check-head-turn.js
 */

import {
  HEAD_TURN,
  HEAD_YAW_MAX,
  splitHeadTurn,
  boneYawFromGeometric,
  unwrapDeg,
  wrap180,
  createHeadTurn,
} from '../src/play/headTurn.js';
import { EYE_RANGE_H, EYE_RANGE_V } from '../src/play/eyeRange.js';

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

/* ── A. 常量本身 ── */
section('A. 常量一致性（不要有第二份 10）');
{
  assert(HEAD_TURN.eyeYaw === EYE_RANGE_H, 'A1 眼程必须直接取 eyeRange，不能另写一个数');
  assert(HEAD_TURN.eyePitch === EYE_RANGE_V, 'A2 眼程（垂直）同理');
  assert(HEAD_YAW_MAX === HEAD_TURN.eyeYaw + HEAD_TURN.neckYaw + HEAD_TURN.headYaw, 'A3 总行程 = 眼+颈+头');
  assert(HEAD_YAW_MAX === 55, `A4 总行程应为 55°（人抬不抬肩能看到的角度），实际 ${HEAD_YAW_MAX}`);
  assert(HEAD_TURN.neckYaw <= 30, 'A5 颈椎舒适上限约 25–30°，不该超过 30');
}

/* ── B. 三段：0–10 只动眼 / 10–35 加颈 / 35–55 加头 ── */
section('B. 分段边界（左 = 几何正向，即目标在她右边）');
{
  const at0 = splitHeadTurn(0, 0);
  assert(at0.neckYaw === 0 && at0.headYaw === 0, 'B1 正前方：头颈一动不动');

  const at5 = splitHeadTurn(5, 0);
  assert(at5.neckYaw === 0 && at5.headYaw === 0, 'B2 5°：只动眼，颈不动（这是"瞥一眼"）');
  assert(near(at5.residualYaw, 5), 'B3 5° 的方位差全归眼睛');

  const atEye = splitHeadTurn(EYE_RANGE_H, 0);
  assert(atEye.neckYaw === 0, 'B4 正好 10°：颈仍为 0（边界闭区间）');

  const at20 = splitHeadTurn(20, 0);
  assert(at20.neckYaw > 0 && at20.headYaw === 0, 'B5 20°：颈开始接手，头还不动');
  // ease-out: 1-(1-0.4)² = 0.64 → 25 × 0.64 = 16
  assert(near(at20.neckYaw, HEAD_TURN.neckYaw * 0.64, 0.2), 'B6 颈段用 ease-out（段首就出力），不是前半段磨蹭');

  const at35 = splitHeadTurn(35, 0);
  assert(near(at35.neckYaw, HEAD_TURN.neckYaw, 0.05), 'B7 35°：颈已用满 25°');
  assert(at35.headYaw < 0.05, 'B8 35°：头刚好要开始，还没动');

  const at45 = splitHeadTurn(45, 0);
  // ease-out: 1-(1-0.5)² = 0.75 → 20 × 0.75 = 15
  assert(near(at45.headYaw, HEAD_TURN.headYaw * 0.75, 0.2), 'B9 45°：头走到 15°（ease-out 的前半段出力更多）');

  const at60 = splitHeadTurn(60, 0);
  assert(near(at60.neckYaw, HEAD_TURN.neckYaw, 0.05), 'B10 60°：颈仍是 25°');
  assert(near(at60.headYaw, HEAD_TURN.headYaw, 0.05), 'B11 60°：头已用满 20°');
  assert(at60.residualYaw > 0, 'B12 60°：有 5° 谁都接不住（这正是"看不到"的来源）');
}

/* ── C. 核心不变量：眼睛不需要超过眼程 ── */
section('C. 不变量：方位 ≤ 55° 时，残差 ≤ 眼程');
{
  let worst = 0;
  let worstAt = 0;
  for (let a = 0; a <= HEAD_YAW_MAX; a += 0.5) {
    const r = splitHeadTurn(a, 0).residualYaw;
    if (r > worst) {
      worst = r;
      worstAt = a;
    }
  }
  assert(worst <= EYE_RANGE_H + 1e-6, `C1 0–55° 全程残差 ≤ ${EYE_RANGE_H}°，实测最大 ${worst.toFixed(2)}° @ ${worstAt}°`);

  // 反证：89° 一定超出，眼睛会被压在眼眶边缘 —— 这是"看不见"的物理表现，不是 bug
  const at89 = splitHeadTurn(89, 0);
  assert(at89.residualYaw > 30, `C2 89° 时残差 ${at89.residualYaw.toFixed(0)}°，眼睛必然顶到边（设计如此）`);

  // 反证二：如果只做头不做颈，残差会大到什么程度
  const noNeck = Math.max(0, 89 - HEAD_TURN.eyeYaw - HEAD_TURN.headYaw);
  assert(noNeck > at89.residualYaw, 'C3 有颈参与的残差必须显著小于"只转头"（这是加颈的理由）');
}

/* ── D. 单调性：方位变大，颈和头都不许往回走 ── */
section('D. 单调性（不许抖动）');
{
  let ok = true;
  let prevN = -1;
  let prevH = -1;
  for (let a = 0; a <= 120; a += 0.25) {
    const r = splitHeadTurn(a, 0);
    if (r.neckYaw < prevN - 1e-9 || r.headYaw < prevH - 1e-9) {
      ok = false;
      break;
    }
    prevN = r.neckYaw;
    prevH = r.headYaw;
  }
  assert(ok, 'D1 颈/头随方位单调不减（负斜率 = 画面上的回抽）');

  // 连续性：相邻 0.25° 的跨度，角度变化不该超过 0.25°（smoothstep 的斜率 ≤ 1.5/段长）
  let maxJump = 0;
  let lastN = 0;
  for (let a = 0; a <= 90; a += 0.25) {
    const n = splitHeadTurn(a, 0).neckYaw;
    maxJump = Math.max(maxJump, Math.abs(n - lastN));
    lastN = n;
  }
  assert(maxJump < 0.5, `D2 跨段处不许跳变：单步最大 ${maxJump.toFixed(3)}°`);
}

/* ── E. 符号 ── */
section('E. 符号（错了也会动，最难发现）');
{
  assert(boneYawFromGeometric(30) === -30, 'E1 几何角 +30（她在右边）→ 骨骼 up 轴 −30（向她的右侧转）');

  const right = splitHeadTurn(boneYawFromGeometric(40), 0);
  assert(right.neckYaw < 0 && right.headYaw < 0, 'E2 目标在右：颈和头都取负');

  const left = splitHeadTurn(boneYawFromGeometric(-40), 0);
  assert(left.neckYaw > 0 && left.headYaw > 0, 'E3 目标在左：颈和头都取正');

  assert(
    near(Math.abs(right.neckYaw), Math.abs(left.neckYaw), 1e-9),
    'E4 左右对称：幅度只跟距离有关，跟方向无关',
  );
}

/* ── F. 俯仰不对称 ── */
section('F. 俯仰（抬头比低头容易）');
{
  // 抬头总行程 = 10 + 15 + 15 = 40；低头 = 10 + 12 + 12 = 34
  const upFull = splitHeadTurn(0, 40);
  assert(near(upFull.neckPitch, HEAD_TURN.neckPitchUp, 0.05), 'F1 抬头 40°：颈用满 15°');
  assert(near(upFull.headPitch, HEAD_TURN.headPitchUp, 0.05), 'F2 抬头 40°：头用满 15°');

  const dnFull = splitHeadTurn(0, -34);
  assert(near(dnFull.neckPitch, -HEAD_TURN.neckPitchDown, 0.05), 'F3 低头 34°：颈用满 −12°');
  assert(near(dnFull.headPitch, -HEAD_TURN.headPitchDown, 0.05), 'F4 低头 34°：头用满 −12°');

  assert(
    upFull.neckPitch + upFull.headPitch > Math.abs(dnFull.neckPitch + dnFull.headPitch) + 0.5,
    'F5 抬头的总行程必须大于低头（下颌挡着，这是不对称唯一该体现的地方）',
  );

  const flat = splitHeadTurn(0, 0);
  assert(flat.neckPitch === 0 && flat.headPitch === 0, 'F6 平视时俯仰为 0');

  // 俯仰不影响偏航
  assert(splitHeadTurn(20, 25).neckYaw === splitHeadTurn(20, 0).neckYaw, 'F7 俯仰不串到偏航');
}

/* ── G. 平滑器 ── */
section('G. 平滑与限速（头不能"啪"地甩过去）');
{
  const ht = createHeadTurn();
  const first = ht.update(80, 0, 1 / 60);
  assert(first.neckYaw !== 0, 'G1 首帧直接对齐：进来时不该从 0 慢慢转（否则像开机自检）');

  ht.reset();
  ht.update(0, 0, 1 / 60);
  const step = ht.update(80, 0, 1 / 60);
  // 限速在**输出**上，颈部与头各走一份，所以按单根骨判断，不能把两者相加
  const cap = HEAD_TURN.maxRate / 60 + 1e-6;
  assert(
    Math.abs(step.neckYaw) <= cap && Math.abs(step.headYaw) <= cap,
    `G2 单根骨一帧最多走 ${cap.toFixed(2)}°，实测 颈 ${step.neckYaw.toFixed(2)}° / 头 ${step.headYaw.toFixed(2)}°`,
  );

  // 连续推 1.5 秒应该已经收敛
  for (let i = 0; i < 90; i++) ht.update(80, 0, 1 / 60);
  const settled = ht.state;
  assert(near(settled.geoYaw, 80, 0.5), `G3 1.5s 后应跟上 80°，实测 ${settled.geoYaw}°`);
  assert(near(settled.totalYaw, -45, 0.5), `G4 80° 时头颈总转 −45°（已用满），实测 ${settled.totalYaw}°`);

  // 慢速移动时不该被限速影响（限速只挡瞬移）。
  // 注意：一阶滤波对斜坡输入有**稳态滞后** = 速度 × tau，这不是误差。
  // 30°/s × 0.16s = 4.8°，所以跟到 25.2° 才是对的；跟到 30° 说明根本没滤波。
  ht.reset();
  ht.update(0, 0, 1 / 60);
  for (let i = 0; i < 60; i++) ht.update((i + 1) * 0.5, 0, 1 / 60); // 30°/s，远低于 160
  const rampLag = 30 - HEAD_TURN.tau * 30;
  assert(
    near(ht.state.geoYaw, rampLag, 1.5),
    `G5 30°/s 匀速目标：应滞后 ${rampLag.toFixed(1)}°（速度×tau），实测 ${ht.state.geoYaw}°`,
  );

  // 状态可读（探针和面板靠它）
  const s = ht.state;
  assert(
    ['geoYaw', 'neckYaw', 'headYaw', 'residualYaw', 'totalYaw'].every((k) => typeof s[k] === 'number'),
    'G6 state 必须全是普通数字（要能跨进程读）',
  );
}

/* ── H. 与 gate 的六档对齐（说明"看见"与"转过"是两件事） ── */
section('H. 与可见性六档的关系');
{
  const rows = [
    ['正前', 0],
    ['33°', 33],
    ['68°', 68],
    ['89°', 89],
    ['背后', 180],
  ];
  for (const [label, deg] of rows) {
    const r = splitHeadTurn(boneYawFromGeometric(deg), 0);
    console.log(
      `  ${DIM}${label.padEnd(5)} 目标 ${String(deg).padStart(3)}° → 颈 ${r.neckYaw.toFixed(1).padStart(6)}° ` +
        `头 ${r.headYaw.toFixed(1).padStart(6)}° 残差 ${r.residualYaw.toFixed(1).padStart(5)}°${RESET}`,
    );
  }
  const behind = splitHeadTurn(boneYawFromGeometric(180), 0);
  assert(near(behind.neckYaw + behind.headYaw, -45, 0.05), 'H1 正后方：头颈用满 45° 就停，绝不拧 180°');
  assert(behind.residualYaw > 100, 'H2 正后方：残差 135°，她确实"看不到"你 —— 这是设计，不是 bug');
}

/* ── I. 折回与绕圈（真跑暴露的 bug） ── */
section('I. 绕圈不许累加：回到正面必须回正');
{
  assert(wrap180(0) === 0, 'I1 0 不变');
  assert(near(wrap180(190), -170), 'I2 190 → −170');
  assert(near(wrap180(-190), 170), 'I3 −190 → +170');
  assert(near(wrap180(360), 0), 'I4 一整圈回到 0');
  assert(near(wrap180(-180), 180, 1e-9), 'I5 −180 折成 +180（区间取 (−180, 180]）');
  assert(near(wrap180(720 + 35), 35), 'I6 两圈再加 35° 仍是 35°');

  /* 复现路径：从正面出发，绕她一圈，每帧 2°（atan2 给的就是折回后的角） */
  const loop = (turns) => {
    const ht = createHeadTurn();
    ht.update(0, 0, 1 / 60);
    let flips = 0;
    let prev = 0;
    let maxTotal = 0;
    for (let a = 0; a <= 360 * turns; a += 2) {
      ht.update(wrap180(a), 0, 1 / 60);
      const t = ht.state.totalYaw;
      if (prev * t < 0) flips += 1; // 穿过 0 算一次换边
      prev = t;
      maxTotal = Math.max(maxTotal, Math.abs(t));
    }
    for (let i = 0; i < 90; i++) ht.update(0, 0, 1 / 60); // 回正面后收敛
    return { state: ht.state, flips, maxTotal };
  };

  const one = loop(1);
  assert(
    Math.abs(one.state.totalYaw) < 3,
    `I7 绕一圈回到正面：头必须回正，实测 ${one.state.totalYaw}°（旧实现会卡在 ±45°）`,
  );
  const two = loop(2);
  assert(Math.abs(two.state.totalYaw) < 3, `I8 绕两圈同样回正，实测 ${two.state.totalYaw}°`);
  assert(one.maxTotal <= 45.5, `I9 绕行途中不超过 45°，实测 ${one.maxTotal.toFixed(1)}°`);
  assert(one.flips === 1, `I10 一圈只换边一次（正后方翻号），实测 ${one.flips} 次`);

  /* 停在正后方时不许来回翻号（滞回） */
  const ht2 = createHeadTurn();
  ht2.update(170, 0, 1 / 60);
  for (let i = 0; i < 40; i++) ht2.update(i % 2 ? -179.8 : 179.8, 0, 1 / 60);
  assert(
    ht2.state.totalYaw < -20,
    `I11 正后方 ±179.8 来回跳：方向应保持不变（滞回），实测 ${ht2.state.totalYaw}°`,
  );
}

/* ── J. 解缠：只给平滑用 ── */
section('J. 解缠（只喂平滑器，不喂拆段）');
{
  assert(unwrapDeg(170, 160) === 170, 'J1 相邻角度原样返回');
  assert(unwrapDeg(-170, 160) === 190, 'J2 从 +160 看向 −170：应解成 +190（走最短路径，不绕远路）');
  assert(unwrapDeg(170, -160) === -190, 'J3 从 −160 看向 +170：应解成 −190');
  assert(unwrapDeg(-179, 0) === -179, 'J4 起点在 0 时不乱动');
  assert(near(unwrapDeg(10, 350), 370, 1e-9), 'J5 跨 360 也照样解缠');
}

console.log(
  failures.length
    ? `\n${RED}✗ ${failures.length} 项失败${RESET}\n${failures.map((f) => `  ${f}`).join('\n')}`
    : `\n${GREEN}✓ 头颈分段 ${pass} 项断言全部通过${RESET}`,
);
process.exit(failures.length ? 1 : 0);
