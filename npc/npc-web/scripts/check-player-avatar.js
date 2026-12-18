/**
 * 玩家人形自检（纯模块，不起浏览器）
 *
 * 这一层最容易"看起来对"：朝向反了只是人稍微侧一点，某根骨没接上只是
 * 挥手幅度小一点，材质没 clone 只是两个人颜色怪一点 —— 肉眼全都发现不了。
 * 所以把能算的都钉成数字：
 *
 *   A 朝向     取景建议函数的夹取、符号、零距离/NaN 兜底；
 *              **运行时朝向已改由 A/D 控制（见 check-body-move.js），允许背对相机**
 *   B 淡出     ghost 不污染输入、同项取 max、aim 也要能合
 *   C 骨骼     5 个动作的每一帧骨名都在 buildFrame 收集范围内；
 *              和 gate 的探针骨名是同一套（"会动的骨" = "被看见的骨"）
 *   D 材质     必须 clone，不能染到 NPC / 不能改原材质
 *   E 契约     配置值本身要在合理区间
 *
 *   node scripts/check-player-avatar.js
 */

import * as THREE from 'three';
import {
  PLAYER_AVATAR,
  faceYawTo,
  mergeBones,
  tintMaterials,
} from '../src/play/playerAvatar.js';
import { createGestureInput, PLAYER_ACTIONS } from '../src/play/gestureInput.js';
import { collectBonesUsed } from '../src/compile/gestures.js';
import { compilePlan, sampleCompiled } from '../src/compile/compile.js';
import { GESTURES, resolveAmp } from '../src/compile/gestures.js';

const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';
const D2R = Math.PI / 180;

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

/* ═════════════════ A. 朝向 ═════════════════ */
section('A. 取景建议函数：夹取与符号');

// 注意：这里测的是**取景建议函数** faceYawTo，不是运行时朝向。
// 2026-11-25 起人形朝向来自 body.yaw（A/D 转身），可以转到任意角度，
// 包括背对相机。A17 只说明「建议值」永远落在 ±90° 内。
const LIM = PLAYER_AVATAR.maxFaceDeg * D2R;

check(faceYawTo({ x: 0, z: 0 }) === 0, 'A1 与目标重合 → 0（不产生 NaN / 乱转）');
check(near(faceYawTo({ x: 0, z: 1.5 }), LIM), 'A2 站在她正前方想转 180° → 必须夹到上限，不能背对相机');
check(near(faceYawTo({ x: 0, z: -1.5 }), 0), 'A3 站在她背后 → 朝 +Z（正对相机，动作可见）');
check(near(faceYawTo({ x: -1.5, z: 0 }), LIM), 'A4 她正左 → 夹到 +上限');
check(near(faceYawTo({ x: 1.5, z: 0 }), -LIM), 'A5 她正右 → 夹到 −上限（左右不能同号）');
check(faceYawTo({ x: -1.5, z: 0 }) > 0, 'A6 左侧为正（+X 方向，符合 right-hand 绕 Y）');
check(faceYawTo({ x: 1.5, z: 0 }) < 0, 'A7 右侧为负');
check(near(faceYawTo({ x: -0.75, z: 1.15 }, { x: 0, z: 0 }, 180), Math.atan2(0.75, -1.15), 1e-9),
  'A8 出生点（右前 33°）在放宽上限时应给出未夹取的精确值');
check(faceYawTo({ x: -0.75, z: 1.15 }) > 0, 'A9 出生点朝向为正（略微转向她，而不是转开）');

// 未夹取区间必须单调：把玩家放在 -Z 侧的圆弧上，指向原点恰好得到 yaw = a。
// （若写成 +Z 侧圆弧，yaw 会从 π 跳到 −π，测出来的"不单调"是参数化问题不是 bug。）
let mono = true;
let last = -Infinity;
for (let deg = 0; deg <= 60; deg += 5) {
  const a = deg * D2R;
  const y = faceYawTo({ x: -Math.sin(a) * 1.5, z: -Math.cos(a) * 1.5 }, { x: 0, z: 0 }, 180);
  if (y < last - 1e-9) mono = false;
  last = y;
}
check(mono, 'A10 上限放宽后 0→60° 单调（atan2 没把 dx/dz 写反）');
check(near(faceYawTo({ x: 0, z: 1.5 }, { x: 0, z: 0 }, 0), 0), 'A11 maxDeg=0 → 恒定朝 +Z');
check(near(faceYawTo({ x: 0, z: 1.5 }, { x: 0, z: 0 }, 999), Math.PI),
  'A12 上限超过 180 也只能到 180（不能转出全向）');
check(near(faceYawTo({ x: 0, z: 1.5 }, { x: 2, z: 3 }), Math.atan2(2, 1.5), 1e-9),
  'A13 自定义目标点生效（她不一定永远在原点）');
check(faceYawTo({ x: NaN, z: 1 }) === 0, 'A14 NaN → 0（不把 NaN 写进 rotation.y，否则整具人消失）');
check(faceYawTo(undefined) === 0, 'A15 缺参 → 0');
check(faceYawTo({ x: 0, z: 1 }, { x: NaN, z: 0 }) === 0, 'A16 目标 NaN → 0');
check(Math.abs(faceYawTo({ x: 0, z: 1.5 })) < Math.PI / 2,
  'A17 取景建议值恒在 ±90° 内（运行时朝向不受此限，见 D 节）');

/* ═════════════════ B. ghost 淡出 ═════════════════ */
section('B. 打断淡出：不污染输入、同项取 max');

const base = {
  leftUpperArm: [{ axis: 'up', deg: 30, w: 0.8 }],
  rightUpperArm: [{ axis: 'right', deg: -12, w: 0.5 }],
};
const ghost = {
  leftUpperArm: [{ axis: 'up', deg: 30, w: 0.9 }, { axis: 'forward', deg: 15, w: 0.6 }],
  head: [{ axis: 'up', deg: 8, w: 1 }],
};
const baseSnapshot = JSON.stringify(base);
const ghostSnapshot = JSON.stringify(ghost);

const m0 = mergeBones(base, ghost, 0);
check(JSON.stringify(m0) === baseSnapshot, 'B1 k=0 → 等于 base 的深拷贝');
check(m0.leftUpperArm[0] !== base.leftUpperArm[0], 'B2 返回的是新对象（不是 base 的引用）');
check(JSON.stringify(base) === baseSnapshot, 'B3 base 未被修改');
check(JSON.stringify(ghost) === ghostSnapshot, 'B4 ghost 未被修改');

const m1 = mergeBones(base, ghost, 1);
check(near(m1.leftUpperArm[0].w, 0.9), 'B5 同项取 max（0.8 vs 0.9 → 0.9），不是相加');
check(m1.leftUpperArm.length === 2, 'B6 同骨不同轴 → 追加');
check(near(m1.leftUpperArm[1].w, 0.6), 'B7 追加项权重 = ghost.w × k');
check(near(m1.head[0].w, 1), 'B8 base 里没有的骨 → 整条追加');
check(near(m1.rightUpperArm[0].w, 0.5), 'B9 不受影响的骨原样保留');

const mHalf = mergeBones(base, ghost, 0.5);
check(near(mHalf.leftUpperArm[0].w, 0.8), 'B10 k=0.5 时 ghost 0.9×0.5=0.45 < base 0.8 → 仍取 base');
check(near(mHalf.head[0].w, 0.5), 'B11 新追加项按 k 缩放');
check(mergeBones(base, null, 1).leftUpperArm.length === 1, 'B12 ghost 为空 → 不追加');
check(Object.keys(mergeBones({}, ghost, 1)).length === 2, 'B13 base 为空 → 得到 ghost 的缩放版');
check(mergeBones(base, ghost, -3).leftUpperArm.length === 1, 'B14 k<0 夹到 0');
check(near(mergeBones(base, ghost, 9).head[0].w, 1), 'B15 k>1 夹到 1');

// aim 项（瞄准式姿势）也要能合，否则挥手里的 aim 通道在打断时会丢
const aimBase = { leftUpperArm: [{ aim: { elev: 40, azim: 10 }, amp: 1, w: 0.4 }] };
const aimGhost = {
  leftUpperArm: [
    { aim: { elev: 40, azim: 10 }, amp: 1, w: 0.9 },
    { aim: { elev: 60, azim: 10 }, amp: 1, w: 0.7 },
  ],
};
const am = mergeBones(aimBase, aimGhost, 1);
check(am.leftUpperArm.length === 2, 'B16 aim 相同 → 合并，不同 → 追加');
check(near(am.leftUpperArm[0].w, 0.9), 'B17 aim 同项取 max');
const am2 = mergeBones(aimBase, { leftUpperArm: [{ axis: 'up', deg: 20, w: 1 }] }, 1);
check(am2.leftUpperArm.length === 2, 'B18 aim 与 axis 不能误判为同项');

/* ═════════════════ C. 骨骼同源与覆盖 ═════════════════ */
section('C. 骨骼：玩家做的 = 她认的 = buildFrame 收得到的');

const used = new Set([...collectBonesUsed(), 'leftHand', 'rightHand']);
check(used.size >= 8, `C1 骨名集合非空（实际 ${used.size} 根）`);

// gate.js 的 PROBES（未导出，这里抄一份做交叉验证）：
// 她用这些骨判"看不看得清"。
const PROBE_BONES = [
  'head', 'neck', 'spine', 'chest', 'leftShoulder', 'rightShoulder', 'hips',
  'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand',
];
// 契约是**反向包含**：玩家会动的每一根骨，都得是她判可见性时探得到的骨，
// 否则"她看见你挥手"在几何上没有对应的身体。反过来不成立 ——
// hips 仍是探针锚点，双腕已经参与手势。
for (const b of used) {
  check(PROBE_BONES.includes(b), `C2 动作骨 ${b} 必须也是她的可见性探针骨`);
}
check(!used.has('hips') && used.has('leftHand') && used.has('rightHand'),
  'C2b 玩家使用双腕，不移动髋部锚点');

const seenBones = new Set();
let frames = 0;
let shapeOk = true;
let wOk = true;
let sawNegative = false;
for (const act of PLAYER_ACTIONS) {
  const gi = createGestureInput({ seed: 1234 });
  const started = gi.play(act.token, 0);
  check(!!started, `C3 「${act.label}」能起播`);
  const dur = started?.dur ?? 0.55;
  let got = 0;
  for (let i = 0; i <= 20; i += 1) {
    const s = gi.sample((i / 20) * dur);
    if (!s) continue;
    frames += 1;
    got += 1;
    for (const [bone, list] of Object.entries(s.bones)) {
      seenBones.add(bone);
      if (!used.has(bone)) shapeOk = false;
      if (!Array.isArray(list)) shapeOk = false;
      for (const r of list) {
        const isAim = !!r.aim;
        if (!isAim && !(typeof r.axis === 'string' && Number.isFinite(r.deg))) shapeOk = false;
        // w 是**带符号**包络：挥手的往返摆动用负权重实现，范围 −1..1。
        // 断言写 [0,1] 会把"手荡回来"误判成 bug（实测 wave 有 −0.8）。
        if (!Number.isFinite(r.w) || r.w < -1.0001 || r.w > 1.0001) wOk = false;
        if (r.w < -1e-6) sawNegative = true;
      }
    }
  }
  check(got > 0, `C4 「${act.label}」在 ${dur}s 内至少采到一帧`);
}
check(frames > 20, `C5 全部动作共采到 ${frames} 帧（够覆盖起手/中段/收手）`);
check(shapeOk, 'C6 每一帧的骨名/字段都合规：buildFrame 一定收得到它');
check(wOk, 'C7 包络权重 w ∈ [−1,1]（rig 拿它做插值，越界会把手甩出去）');
check(sawNegative, 'C7b 挥手往返确实出现负权重（别把摆动 clip 成单向举手）');
check(seenBones.size >= 4, `C8 至少动到 4 根骨（实际 ${seenBones.size}），不是只点头`);
check([...seenBones].some((b) => b.includes('UpperArm') || b.includes('LowerArm')),
  'C9 必须动到手臂（挥手/举手/竖拇指的载体）');

// 同源契约：渲染层拿到的就是识别层那一帧的深拷贝，mergeBones 不改动它
const gi2 = createGestureInput({ seed: 7 });
gi2.play('wave', 0);
const src = gi2.sample(0.4).bones;
const copy = mergeBones(src, {}, 0);
check(JSON.stringify(copy) === JSON.stringify(src), 'C10 mergeBones(空 ghost) 与原始帧逐字节相同');
check(copy !== src, 'C11 但必须是新对象（渲染层不能拿着识别层的引用改）');

// 直接用 compilePlan 再验一次：词表里每个 token 都能编译且产出骨骼
for (const [token, def] of Object.entries(GESTURES)) {
  const plan = {
    turn_id: 1, intent: 'observe', self_check: { want_to_convey: ['observe'] },
    utterance: { text: '' },
    timeline: [{ t0: 0, dur: def.dur, ch: def.ch, sem: token, amp: resolveAmp('medium') }],
  };
  const c = compilePlan(plan, { seed: 11 });
  const s = sampleCompiled(c, def.dur * 500);
  check(Object.keys(s.bones).length > 0, `C12 词表 token ${token} 中段能采到骨骼`);
}

/* ═════════════════ D. 材质染色 ═════════════════ */
section('D. 材质：只染玩家，且必须 clone');

const group = new THREE.Group();
const shared = new THREE.MeshStandardMaterial({ color: 0xffffff });
const originalHex = shared.color.getHex();
const meshA = new THREE.Mesh(new THREE.BoxGeometry(), shared);
const meshB = new THREE.Mesh(new THREE.BoxGeometry(), shared);
const noColor = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.ShaderMaterial());
const arrMesh = new THREE.Mesh(new THREE.BoxGeometry(), [shared, shared]);
group.add(meshA, meshB, noColor, arrMesh);

const n = tintMaterials(group, 0x5f86c4, 0.38);
check(n === 4, `D1 染了 4 个材质槽（2 个共享 mesh + 数组里 2 个；无 color 的跳过。实际 ${n}）`);
check(shared.color.getHex() === originalHex, 'D2 原材质 color 未被改动（不能染到 NPC / 其它 mesh）');
check(meshA.material !== shared && meshB.material !== shared, 'D3 每个 mesh 拿到自己的 clone');
check(meshA.material !== meshB.material, 'D4 共享材质的两个 mesh 不再共享（否则一次全染）');
check(noColor.material instanceof THREE.ShaderMaterial, 'D5 没有 color 的材质原样放过');
check(Array.isArray(arrMesh.material) && arrMesh.material[0] !== shared, 'D6 材质数组也逐个 clone');

const white = new THREE.Color(0xffffff);
const tint = new THREE.Color(0x5f86c4);
const expected = white.clone().lerp(tint, 0.38);
const got = meshA.material.color;
check(near(got.r, expected.r, 1e-6) && near(got.g, expected.g, 1e-6) && near(got.b, expected.b, 1e-6),
  'D7 颜色 = lerp(白, 冷色, amount)');
check(got.r < white.r && got.b > got.r, 'D8 结果确实偏冷（蓝通道 > 红通道）');

const g0 = new THREE.Group();
const mm0 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0xabcdef }));
g0.add(mm0);
tintMaterials(g0, 0x5f86c4, 0);
check(mm0.material.color.getHex() === new THREE.Color(0xabcdef).getHex(), 'D9 amount=0 → 颜色不变（只是白 clone 一次）');
const g1 = new THREE.Group();
const mm1 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0xffffff }));
g1.add(mm1);
tintMaterials(g1, 0x5f86c4, 1);
check(mm1.material.color.getHex() === tint.getHex(), 'D10 amount=1 → 完全变成目标色');
check(tintMaterials(new THREE.Group(), 0x5f86c4, 1) === 0, 'D11 空树 → 0，不报错');

/* ═════════════════ E. 配置契约 ═════════════════ */
section('E. 配置合理性');

check(PLAYER_AVATAR.maxFaceDeg > 0 && PLAYER_AVATAR.maxFaceDeg < 90,
  'E1 取景建议上限 < 90°（只是默认出生朝向，不限制 A/D 转身）');
check(PLAYER_AVATAR.releaseSec > 0 && PLAYER_AVATAR.releaseSec < 1, 'E2 淡出是"一眨眼"，不是慢动作');
check(PLAYER_AVATAR.tintAmount > 0 && PLAYER_AVATAR.tintAmount < 1, 'E3 染色是"偏冷"，不是整块蓝');
check(PLAYER_AVATAR.lookHeight > 1 && PLAYER_AVATAR.lookHeight < 2, 'E4 视线高度落在头/胸之间');
check(Object.isFrozen(PLAYER_AVATAR), 'E5 配置冻结，运行时不能被悄悄改掉');

/* ── 结果 ── */
console.log(`\n${'─'.repeat(56)}`);
if (failures.length === 0) {
  console.log(`${GREEN}✓ 全部通过${RESET}  ${pass} 项断言`);
} else {
  console.log(`${RED}✗ ${failures.length} 项失败${RESET} / 共 ${pass + failures.length} 项\n`);
  for (const f of failures) console.log(`  ${RED}·${RESET} ${f}`);
  process.exitCode = 1;
}
console.log(`${DIM}  玩家人形：同源骨骼 / 取景建议值 / 只染玩家（运行时朝向见 move:check）${RESET}`);
