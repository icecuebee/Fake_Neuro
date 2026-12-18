/**
 * 移动自检（纯模块，不起浏览器）
 *
 * 2026-11-25 起控制方案改成标准 3D：W/S 前后、Q/E 左右平移、A/D 转身，
 * 且 W 的方向**相对人物朝向**，不再是相机 / 世界的固定 −Z。
 *
 * 这一层最容易「看起来对」：符号反了只是人稍微走偏一点，
 * 肉眼看不出，但按 W 会往斜后方走；A/D 反了只是「转身方向反直觉」。
 * 所以全部钉成数字，并且和 check-plan.js / check-player-avatar.js 的
 * 既有约定交叉验证（+yaw = 左转、+X = 角色左边）。
 *
 *   A 方向向量   forward / right / wrapYaw / wishDirOf
 *   B 输入语义   六个键 + Shift + 角色相对 + 斜向归一化
 *   C 转身积分   A 左 D 右、按住时长、累计角折叠、enabled:false
 *   D 契约       朝向不进 entity（门控只认位置）、位置与朝向解耦、旧相机相对已废
 *
 *   node scripts/check-body-move.js
 */

import * as THREE from 'three';
import {
  D2R, R2D, wrapYaw, forwardOf, rightOf, wishDirOf, faceYawTo,
} from '../src/play/heading.js';
import { stepMotion, createBody, capsuleWireGeometry } from '../src/play/body.js';
import { PLAYER_AVATAR } from '../src/play/playerAvatar.js';

const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

let pass = 0;
const failures = [];
function check(cond, msg) {
  if (cond) pass += 1;
  else failures.push(msg);
}
function near(a, b, eps = 1e-6) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < eps;
}
function section(name) {
  console.log(`\n${DIM}── ${name} ──${RESET}`);
}
const keys = (...codes) => new Set(codes);
const deg = (rad) => rad * R2D;

/* ═════════════ A. 方向向量 ═════════════ */
section('A. 方向向量：全项目只有这一份符号约定');

const F0 = forwardOf(0);
check(near(F0.x, 0) && near(F0.z, 1), 'A1 yaw=0 朝 +Z（和 alignToForward 后的模型一致）');
check(near(forwardOf(Math.PI / 2).x, 1) && near(forwardOf(Math.PI / 2).z, 0),
  'A2 yaw=+90° → +X（+yaw 左转，见 check-plan.js）');
check(near(forwardOf(Math.PI).z, -1), 'A3 yaw=180° → −Z');

const R0 = rightOf(0);
check(near(R0.x, -1) && near(R0.z, 0), 'A4 yaw=0 时角色右手边是 −X（+X 是角色左边）');
check(near(rightOf(Math.PI / 2).x, 0) && near(rightOf(Math.PI / 2).z, 1),
  'A5 左转 90° 后角色右手边转到 +Z');
// forward × right 必须恒为单位正交（点积 0、叉积 y 恒定）
let ortho = true;
let handed = true;
for (let d = 0; d < 360; d += 15) {
  const a = d * D2R;
  const f = forwardOf(a);
  const r = rightOf(a);
  if (!near(f.x * r.x + f.z * r.z, 0)) ortho = false;
  // forward × right 的 y 分量：f.z*r.x − f.x*r.z 应为 −1
  if (!near(f.z * r.x - f.x * r.z, -1)) handed = false;
}
check(ortho, 'A6 任意朝向下 forward ⊥ right');
check(handed, 'A7 任意朝向下 (forward, right) 手性恒定，没有随角度翻面');

check(near(wrapYaw(0), 0), 'A8 wrapYaw(0)=0');
check(near(wrapYaw(Math.PI * 2), 0, 1e-9), 'A9 整圈折回 0');
check(near(wrapYaw(Math.PI + 0.3), -Math.PI + 0.3), 'A10 越过 +π 折到负侧');
check(near(wrapYaw(-Math.PI - 0.3), Math.PI - 0.3), 'A11 越过 −π 折到正侧');
check(near(wrapYaw(20 * Math.PI + 0.4), 0.4, 1e-9), 'A12 按住 A 十圈也不会涨成 1e6');
check(wrapYaw(NaN) === 0 && wrapYaw(Infinity) === 0, 'A13 非法角 → 0，不把 NaN 写进 rotation.y');
check(near(wrapYaw(-Math.PI), -Math.PI) || near(wrapYaw(-Math.PI), Math.PI),
  'A14 边界 ±π 仍是有限值');

check(near(wishDirOf(0, 0, 0).x, 0) && near(wishDirOf(0, 0, 0).z, 0),
  'A15 无输入 → 零向量（不能 NaN / 不能继承上一帧）');
const w0 = wishDirOf(0, 1, 0);
check(near(w0.x, 0) && near(w0.z, 1), 'A16 yaw=0 按 W → +Z');
const w90 = wishDirOf(Math.PI / 2, 1, 0);
check(near(w90.x, 1) && near(w90.z, 0), 'A17 左转 90° 后按同一个 W → +X（方向跟着人转）');
const diag = wishDirOf(0, 1, 1);
check(near(Math.hypot(diag.x, diag.z), 1), 'A18 W+E 斜向归一化，速度不叠成 √2 倍');
check(near(diag.x, -Math.SQRT1_2) && near(diag.z, Math.SQRT1_2),
  'A19 yaw=0 时 W+E 指向 (右前) = (−X,+Z)');
check(near(wishDirOf(0, 1, 0).z, -wishDirOf(0, -1, 0).z), 'A20 S 严格是 W 的反向');
check(near(wishDirOf(0, 0, 1).x, -wishDirOf(0, 0, -1).x), 'A21 E 严格是 Q 的反向');
check(near(wishDirOf(NaN, 1, 0).z, 1), 'A22 yaw 为 NaN 时退回 0，不产生 NaN 速度');

// faceYawTo 从 playerAvatar 挪到 heading 后，默认值必须仍是那批断言用的 75°
check(near(faceYawTo({ x: 0, z: 1.5 }), PLAYER_AVATAR.maxFaceDeg * D2R),
  'A23 heading.faceYawTo 的默认上限仍等于 PLAYER_AVATAR.maxFaceDeg（A 节 17 条断言不漂移）');

/* ═════════════ B. 输入语义 ═════════════ */
section('B. 六个键：W/S 前后、Q/E 平移、A/D 转身');

const M = (held, yaw = 0, dt = 0.1) => stepMotion(yaw, held, dt);
check(near(M(keys('KeyW')).wish.z, 1.9) && near(M(keys('KeyW')).wish.x, 0),
  'B1 W → 沿 +Z 全速（yaw=0）');
check(near(M(keys('KeyS')).wish.z, -1.9), 'B2 S → 沿 −Z');
check(near(M(keys('KeyQ')).wish.x, 1.9) && near(M(keys('KeyQ')).wish.z, 0),
  'B3 Q → 角色左平移（yaw=0 时 +X）');
check(near(M(keys('KeyE')).wish.x, -1.9), 'B4 E → 角色右平移（yaw=0 时 −X）');
check(near(M(keys('KeyA')).wish.x, 0) && near(M(keys('KeyA')).wish.z, 0),
  'B5 单按 A 只转身，不产生位移');
check(near(M(keys('KeyD')).wish.x, 0) && near(M(keys('KeyD')).wish.z, 0),
  'B6 单按 D 只转身，不产生位移');
check(near(M(keys('KeyW', 'KeyS')).wish.z, 0), 'B7 W+S 互相抵消');
check(near(M(keys('KeyQ', 'KeyE')).wish.x, 0), 'B8 Q+E 互相抵消');
check(near(M(keys('KeyA', 'KeyD')).yaw, 0), 'B9 A+D 同时按不转');
check(near(M(keys()).wish.z, 0) && near(M(keys()).yaw, 0), 'B10 无按键完全静止');

const run = M(keys('KeyW', 'ShiftLeft'));
check(near(run.wish.z, 3.5) && near(M(keys('KeyW', 'ShiftRight')).wish.z, 3.5),
  'B11 左右 Shift 都加速到 runSpeed');
check(near(Math.hypot(M(keys('KeyW', 'KeyE')).wish.x, M(keys('KeyW', 'KeyE')).wish.z), 1.9),
  'B12 W+E 斜向仍是 walkSpeed，不是 1.9×√2');

// 转身后移动方向必须跟着变 —— 这是本次改动的核心
const afterLeft = M(keys('KeyW'), Math.PI / 2, 0);
check(near(afterLeft.wish.x, 1.9) && near(afterLeft.wish.z, 0, 1e-6),
  'B13 人朝 +X 时按 W 往 +X 走（不再是固定 −Z）');
const afterBack = M(keys('KeyW'), Math.PI, 0);
check(near(afterBack.wish.z, -1.9), 'B14 人朝 −Z 时按 W 往 −Z 走');
check(near(M(keys('KeyS'), Math.PI / 2, 0).wish.x, -1.9),
  'B15 人朝 +X 时按 S 往 −X 退');
check(near(M(keys('KeyE'), Math.PI / 2, 0).wish.z, 1.9),
  'B16 人朝 +X 时 E 平移方向也跟着转到 +Z');

/* ═════════════ C. 转身积分 ═════════════ */
section('C. A/D 转身：方向、速率、累计角折叠');

const a1 = M(keys('KeyA'), 0, 1);
check(near(deg(a1.yaw), 150), 'C1 按住 A 1 秒 → 左转 150°（turnSpeed 默认）');
const d1 = M(keys('KeyD'), 0, 1);
check(near(deg(d1.yaw), -150), 'C2 按住 D 1 秒 → 右转 150°');
check(a1.yaw > 0 && d1.yaw < 0, 'C3 A 为正（左转）/ D 为负（右转），和 +yaw 约定一致');
check(near(deg(M(keys('KeyA'), 0, 0.5).yaw), 75), 'C4 半秒转 75°，速率线性');
check(near(M(keys('KeyA'), 0, 0, {}).yaw, 0), 'C5 dt=0 不转');
check(near(deg(M(keys('KeyA'), 3.0, 1).yaw), deg(wrapYaw(3.0 + 150 * D2R))),
  'C6 接近 +π 时折回负侧，不出现 300° 这种未折叠角');
check(near(deg(M(keys('KeyD'), -3.0, 1).yaw), deg(wrapYaw(-3.0 - 150 * D2R))),
  'C7 反向越过 −π 同样折叠');
const custom = stepMotion(0, keys('KeyA'), 1, { turnSpeed: 90 });
check(near(deg(custom.yaw), 90), 'C8 turnSpeed 可配置');
const faster = stepMotion(0, keys('KeyW'), 0, { walkSpeed: 4, runSpeed: 9 });
check(near(faster.wish.z, 4), 'C9 walkSpeed 可配置');
check(near(stepMotion(0, keys('KeyW', 'ShiftLeft'), 0, { runSpeed: 9 }).wish.z, 9),
  'C10 runSpeed 可配置');
check(Number.isFinite(stepMotion(0, keys('KeyA'), NaN).yaw),
  'C11 dt=NaN 时 wrapYaw 兜底成 0，不污染朝向');

/* ═════════════ D. 契约：门控只认位置 ═════════════ */
section('D. 契约：朝向是玩家状态，不是感知输入');

// node 里没有 window，给最小 stub；createBody 的其余部分用真 THREE
const prevWindow = globalThis.window;
globalThis.window = { addEventListener() {}, removeEventListener() {} };
let body;
try {
  const scene = new THREE.Scene();
  body = createBody({ scene, spawn: { x: -0.75, z: 1.15 } });
} finally {
  if (prevWindow === undefined) delete globalThis.window;
  else globalThis.window = prevWindow;
}

const e0 = body.entity();
check(Object.prototype.hasOwnProperty.call(e0, 'pos') && !Object.prototype.hasOwnProperty.call(e0, 'yaw'),
  'D1 entity() 不含 yaw —— 转身不能偷偷改变「她有没有看见你」');
check(e0.pos.y === 0 && e0.height === 1.7, 'D2 pos 仍是脚底、高度单独给（门控契约没被顺手改）');

const yaw0 = body.yaw;
body.teleport(0, 1.6);
check(near(body.yaw, yaw0), 'D3 teleport 只挪位置，不重置朝向（位置与朝向解耦）');
body.setYaw(Math.PI);
// wrapYaw 的区间是 [−π, π)，π 会折成 −π；两者朝向等价
check(near(body.yaw, wrapYaw(Math.PI)) && near(body.forward.z, -1),
  'D4 setYaw 能显式摆出背身，forward 跟着变');
body.teleport(0, -1.6);
check(Math.abs(Math.abs(body.yaw) - Math.PI) < 1e-6,
  'D5 走到背后朝向也不自动转回来（不再是「位置 → 朝向」的函数）');

// A/D 转身 + W 前进：一个完整的「先转身再走」序列
body.reset();
const yStart = body.yaw;
for (let i = 0; i < 60; i += 1) body.update(1 / 60, { turnDt: 1 / 60 });
check(near(body.yaw, yStart), 'D6 没按键时朝向稳定不漂');

// 用 held 集合驱动需要真的 keydown 事件；这里改用 stepMotion 验序列，
// 真键盘链路交给 avatar:e2e / m2:shot
const seq = stepMotion(stepMotion(0, keys('KeyD'), 1).yaw, keys('KeyW'), 0);
check(seq.wish.z < 0, 'D7 「右转 150° 再按 W」应朝 −Z 偏 −X 走，而不是固定 +Z');
check(near(Math.hypot(seq.wish.x, seq.wish.z), 1.9), 'D8 转身后 W 速度不打折');

check(capsuleWireGeometry(1.7, 0.26).attributes.position.count > 0,
  'D9 胶囊线框仍可生成（body.js 的导出面没被改坏）');
check(body.object.getObjectByName('playerHeading') instanceof THREE.LineSegments,
  'D10 朝向短线真的挂在胶囊上 —— W 往哪走必须看得见');

/* ── 结果 ── */
console.log(`\n${'─'.repeat(56)}`);
if (failures.length === 0) {
  console.log(`${GREEN}✓ 全部通过${RESET}  ${pass} 项断言`);
} else {
  console.log(`${RED}✗ ${failures.length} 项失败${RESET} / 共 ${pass + failures.length} 项\n`);
  for (const f of failures) console.log(`  ${RED}·${RESET} ${f}`);
  process.exitCode = 1;
}
console.log(`${DIM}  移动：角色相对 / A 左 D 右 / Q 左 E 右 / 朝向不进 entity${RESET}`);
