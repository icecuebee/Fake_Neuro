/**
 * 离线自检（不启动浏览器、不加载 VRM）
 *
 * 跑：npm run check
 *
 * 六块内容（A–F）：
 *   A. 数值验证「语义轴 → 符号」的约定 —— 这是整张手势表的地基，
 *      如果 +pitch 其实是低头，那么所有 token 全错，而且肉眼很难第一时间发现
 *   B. 词表结构 lint —— 轴名、通道、关键帧首尾、角度有限性
 *   C. 计划校验 —— few-shot 和 mock 的所有分支必须全部通过
 *   D. 编译 + 取样 sanity —— 时长合理、曲线在 [0,1] 内、角度不爆
 *   E. amp 语义 —— small/medium/large 对姿势与摆动的两个因子
 *   F. 架构约束 —— brain 不许 import three / 碰 DOM（「大脑不在引擎里」的唯一防线）
 */

import * as THREE from 'three';

import {
  GESTURES,
  CHANNELS,
  SEMANTIC_AXES,
  AMP_SCALE,
  POSE_AXES,
  resolveAmp,
  poseFactorFromSwing,
  sampleKeys,
} from '../src/compile/gestures.js';
import { EMOTIONS } from '../src/compile/emotions.js';
import { estimateSpeechMs, buildMouthTrack } from '../src/compile/visemes.js';
import { validatePlan } from '../src/plan/validate.js';
import { compilePlan, compileBasePose, sampleCompiled } from '../src/compile/compile.js';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { FEW_SHOT } from '../src/brain/prompt.js';
import * as mockBrain from '../src/brain/mock.js';

const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

let failures = 0;
let checks = 0;

function assert(cond, msg, detail = '') {
  checks++;
  if (cond) return true;
  failures++;
  console.log(`  ${RED}✗ ${msg}${RESET}`);
  if (detail) console.log(`    ${DIM}${detail}${RESET}`);
  return false;
}

function section(name) {
  console.log(`\n${name}`);
}

/* ══════════════════════════════════════════════════════════════
 * 角色坐标系（和 avatar/frame.js 用同一套定义）
 * ══════════════════════════════════════════════════════════════
 * 取 F = +Z（模型朝前），U = +Y，则 R = F × U = (-1, 0, 0)
 * 也就是说「角色的右手边」在世界 -X 方向。
 */
const U = new THREE.Vector3(0, 1, 0);
const F = new THREE.Vector3(0, 0, 1);
const R = new THREE.Vector3().crossVectors(F, U).normalize(); // (-1,0,0)

/** 绕轴旋转一个向量 */
function rot(vec, axis, deg) {
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (deg * Math.PI) / 180);
  return vec.clone().applyQuaternion(q);
}

function fmt(v) {
  return `(${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`;
}

/**
 * 和 avatar/frame.js 的 aimQuat 用**同一个公式**算目标方向。
 * 两边必须一致，否则测试通过但画面是错的。
 */
function aimDirection(elevDeg, azimDeg, side = 'right') {
  const e = (elevDeg * Math.PI) / 180;
  const a = (azimDeg * Math.PI) / 180;
  const s = side === 'right' ? R.clone() : R.clone().negate();
  return new THREE.Vector3()
    .addScaledVector(s, Math.cos(e) * Math.cos(a))
    .addScaledVector(F, Math.cos(e) * Math.sin(a))
    .addScaledVector(U, Math.sin(e))
    .normalize();
}

/* ══════════════════════════════════════════════════════════════
 * A. 符号约定
 * ══════════════════════════════════════════════════════════════ */
function checkAxisConventions() {
  section('A. 语义轴符号约定');

  // 先把坐标系本身验证一遍
  assert(
    Math.abs(R.x + 1) < 1e-6 && Math.abs(R.y) < 1e-6 && Math.abs(R.z) < 1e-6,
    'R = F × U 应该等于 (-1, 0, 0)',
    `实际 ${fmt(R)}`,
  );
  assert(R.length() > 0.99, 'R 必须是单位向量');

  // +pitch：上方向应该向后倒（-Z），即「抬头/后仰」
  const pitchUp = rot(U, R, 10);
  assert(
    pitchUp.z < -0.1,
    '+pitch 应让上方向向 -Z 倒（抬头/后仰）',
    `旋转后 ${fmt(pitchUp)}，z 应 < 0`,
  );

  // -pitch：前倾
  const pitchDown = rot(U, R, -10);
  assert(
    pitchDown.z > 0.1,
    '-pitch 应让上方向向 +Z 倒（低头/前倾）',
    `旋转后 ${fmt(pitchDown)}`,
  );

  // +yaw：面朝方向转向 +X，而 +X = 角色的左边
  const yaw = rot(F, U, 10);
  assert(
    yaw.x > 0.1,
    '+yaw 应让面朝方向转向 +X（= 角色自己的左边）',
    `旋转后 ${fmt(yaw)}`,
  );
  assert(
    yaw.dot(R) < 0,
    '+yaw 的结果应与 R（角色右）反向，确认是「向左转」',
    `dot(yaw, R) = ${yaw.dot(R).toFixed(3)}`,
  );

  // +roll：上方向倒向 -X，即倒向角色的右边
  const roll = rot(U, F, 10);
  assert(
    roll.x < -0.1,
    '+roll 应让上方向倒向 -X（= 角色自己的右边）',
    `旋转后 ${fmt(roll)}`,
  );

  // lift：右臂沿 +R 伸展，-lift 应该把它抬起来
  const rightArmRest = R.clone();
  const rightArmLift = rot(rightArmRest, F, -10); // sign = -1 for right
  assert(
    rightArmLift.y > 0.1,
    '右臂 lift（sign=-1）应该抬起（y > 0）',
    `旋转后 ${fmt(rightArmLift)}`,
  );

  const leftArmRest = R.clone().negate();
  const leftArmLift = rot(leftArmRest, F, 10); // sign = +1 for left
  assert(
    leftArmLift.y > 0.1,
    '左臂 lift（sign=+1）应该抬起（y > 0）',
    `旋转后 ${fmt(leftArmLift)}`,
  );

  // swing：右臂 +swing 应该向前（+Z）
  const rightSwing = rot(rightArmRest, U, 10); // sign = +1 for right
  assert(
    rightSwing.z > 0.1,
    '右臂 swing（sign=+1）应该向前（z > 0）',
    `旋转后 ${fmt(rightSwing)}`,
  );

  const leftSwing = rot(leftArmRest, U, -10); // sign = -1 for left
  assert(
    leftSwing.z > 0.1,
    '左臂 swing（sign=-1）应该向前（z > 0）',
    `旋转后 ${fmt(leftSwing)}`,
  );

  // bend：前臂弯曲轴 = cross(前臂方向, F)，+bend 让手往前收
  const bendAxisRight = new THREE.Vector3().crossVectors(rightArmRest, F).normalize();
  const rightBend = rot(rightArmRest, bendAxisRight, 10);
  assert(
    rightBend.z > 0.1,
    '右前臂 +bend 应该让手向前（z > 0）',
    `弯曲轴 ${fmt(bendAxisRight)}，旋转后 ${fmt(rightBend)}`,
  );

  const bendAxisLeft = new THREE.Vector3().crossVectors(leftArmRest, F).normalize();
  const leftBend = rot(leftArmRest, bendAxisLeft, 10);
  assert(
    leftBend.z > 0.1,
    '左前臂 +bend 应该让手向前（z > 0）',
    `弯曲轴 ${fmt(bendAxisLeft)}，旋转后 ${fmt(leftBend)}`,
  );

  // 瞄准式：elev/azim 的语义必须成立
  assert(aimDirection(0, 0).z < 0.01, 'elev=0,azim=0 应指向角色体侧（不加前后分量）');
  assert(aimDirection(-90, 0).y < -0.9, 'elev=-90 应把手臂指向正下方');
  assert(aimDirection(90, 0).y > 0.9, 'elev=+90 应把手臂指向正上方');
  assert(aimDirection(0, 90).z > 0.9, 'azim=90 应把手臂指向正前方');
  const leftAim = aimDirection(-20, 30, 'left');
  const rightAim = aimDirection(-20, 30, 'right');
  assert(
    Math.abs(leftAim.x + rightAim.x) < 1e-6 && Math.abs(leftAim.y - rightAim.y) < 1e-6,
    '同一组 elev/azim 在左右两侧应该镜像（x 反号、y 相同）',
    `右 ${fmt(rightAim)} / 左 ${fmt(leftAim)}`,
  );

  // 基础姿态：手臂应该下来，不是继续平举
  const base = compileBasePose();
  const rightUpper = base.rightUpperArm.find((r) => r.aim)?.aim;
  assert(!!rightUpper, '基础姿态里 rightUpperArm 应该用瞄准式（aim）');
  if (rightUpper) {
    const dir = aimDirection(rightUpper.elev, rightUpper.azim, 'right');
    assert(dir.y < -0.3, '基础姿态应该把右臂放下来（y 明显 < 0）', `实际 ${fmt(dir)}`);
  }
  const leftUpper = base.leftUpperArm.find((r) => r.aim)?.aim;
  if (leftUpper) {
    const dir = aimDirection(leftUpper.elev, leftUpper.azim, 'left');
    assert(dir.y < -0.3, '基础姿态应该把左臂放下来（y 明显 < 0）', `实际 ${fmt(dir)}`);
  }
}

/* ══════════════════════════════════════════════════════════════
 * B. 词表结构 lint
 * ══════════════════════════════════════════════════════════════ */
function checkVocabulary() {
  section('B. 词表结构');

  const tokens = Object.keys(GESTURES);
  assert(tokens.length >= 12 && tokens.length <= 24, `token 数量应在 12–24 之间，实际 ${tokens.length}`);
  assert(Object.keys(EMOTIONS).length >= 8, `情绪数量应 ≥ 8，实际 ${Object.keys(EMOTIONS).length}`);

  for (const [name, token] of Object.entries(GESTURES)) {
    const at = `gestures.${name}`;
    assert(CHANNELS.includes(token.ch), `${at}.ch "${token.ch}" 不在通道枚举里`);
    assert(typeof token.dur === 'number' && token.dur >= 0.1 && token.dur <= 6, `${at}.dur 应在 0.1–6，实际 ${token.dur}`);
    assert(!!token.desc, `${at} 缺 desc（提示词里要用）`);
    assert(Object.keys(token.bones).length > 0, `${at} 没有任何骨骼`);

    for (const [bone, curves] of Object.entries(token.bones)) {
      assert(curves.length > 0, `${at}.${bone} 曲线数组为空`);
      for (const c of curves) {
        const keys = c.keys;

        if (c.aim) {
          // 瞄准式：只校 elev/azim
          assert(Number.isFinite(c.aim.elev), `${at}.${bone} aim.elev 不是有限数`);
          assert(Number.isFinite(c.aim.azim), `${at}.${bone} aim.azim 不是有限数`);
          assert(
            Math.abs(c.aim.elev) <= 120,
            `${at}.${bone} aim.elev=${c.aim.elev} 超出 ±120`,
          );
          assert(
            Math.abs(c.aim.azim) <= 130,
            `${at}.${bone} aim.azim=${c.aim.azim} 超出 ±130`,
          );
        } else {
          assert(SEMANTIC_AXES.includes(c.axis), `${at}.${bone} 用了未知语义轴 "${c.axis}"`);
          assert(Number.isFinite(c.deg), `${at}.${bone} deg 不是有限数：${c.deg}`);
          assert(Math.abs(c.deg) <= 130, `${at}.${bone} deg=${c.deg} 过大（>130°）`);
        }

        // role 只允许 pose / swing，写错了会静默掉进 swing
        if (c.role !== undefined) {
          assert(
            c.role === 'pose' || c.role === 'swing',
            `${at}.${bone} 的 role 只能是 pose / swing，收到 "${c.role}"`,
          );
        }

        assert(Array.isArray(keys) && keys.length >= 2, `${at}.${bone} keys 至少 2 个关键帧`);
        if (Array.isArray(keys) && keys.length >= 2) {
          assert(keys[0][0] === 0, `${at}.${bone} keys 第一个时间必须是 0，实际 ${keys[0][0]}`);
          assert(keys[keys.length - 1][0] === 1, `${at}.${bone} keys 最后一个时间必须是 1，实际 ${keys[keys.length - 1][0]}`);
          let monotonic = true;
          for (let i = 1; i < keys.length; i++) {
            if (keys[i][0] < keys[i - 1][0]) monotonic = false;
          }
          assert(monotonic, `${at}.${bone} keys 时间必须单调递增`);
          for (const [, v] of keys) {
            if (Math.abs(v) > 1.0001) {
              assert(false, `${at}.${bone} keys 幅度超出 [-1,1]：${v}`);
              break;
            }
          }
        }
      }
    }
  }

  // sampleKeys 的边界行为
  const k = [[0, 0], [0.5, 1], [1, 0]];
  assert(Math.abs(sampleKeys(k, 0)) < 1e-6, 'sampleKeys(0) 应为 0');
  assert(Math.abs(sampleKeys(k, 0.5) - 1) < 1e-6, 'sampleKeys(0.5) 应为 1');
  assert(Math.abs(sampleKeys(k, 1)) < 1e-6, 'sampleKeys(1) 应为 0');
  assert(Math.abs(sampleKeys(k, -5)) < 1e-6, 'sampleKeys 应容忍负数进度');
  assert(Math.abs(sampleKeys(k, 5)) < 1e-6, 'sampleKeys 应容忍超过 1 的进度');

  // resolveAmp：返回 { swing, pose } 两个因子
  assert(resolveAmp('small').swing === AMP_SCALE.small.swing, 'resolveAmp(small).swing');
  assert(resolveAmp('large').swing === AMP_SCALE.large.swing, 'resolveAmp(large).swing');
  assert(resolveAmp(1.3).swing === 1.3, 'resolveAmp(数字).swing');
  const dflt = resolveAmp(undefined);
  assert(dflt.swing === 1 && dflt.pose === 1, 'resolveAmp(undefined) 应为 1/1');
  assert(resolveAmp(null).swing === 1, 'resolveAmp(null) 应为 1');
  assert(resolveAmp(1.3).swing === resolveAmp(1.3).swing, 'resolveAmp 应可重复调用');

  // 幂等：把解析结果再喂回去，必须原样返回（录制回放时会遇到）
  const idem = resolveAmp(resolveAmp('small'));
  assert(
    idem.swing === resolveAmp('small').swing && idem.pose === resolveAmp('small').pose,
    'resolveAmp 必须幂等，否则回放同一份计划会静默降级成 medium',
  );

  // 姿势因子的边界：手势形状不许被压扁
  for (const name of ['small', 'medium', 'large']) {
    const f = resolveAmp(name);
    assert(
      f.pose >= 0.85 && f.pose <= 1.2,
      `amp ${name} 的 pose 因子应在 0.85~1.20，实际 ${f.pose.toFixed(3)}`,
    );
  }
  assert(
    resolveAmp('small').pose > resolveAmp('small').swing,
    '小幅度时姿势到位度必须高于摆幅 —— 否则「小声挥手」会变成「把手放下来」',
  );
  assert(
    poseFactorFromSwing(0) === 0.85,
    `swing=0 时姿势应钳在下限 0.85，实际 ${poseFactorFromSwing(0)}`,
  );
  assert(
    poseFactorFromSwing(9) === 1.2,
    `swing 过大时姿势应钳在上限 1.20，实际 ${poseFactorFromSwing(9)}`,
  );

  let threw = false;
  try {
    resolveAmp('huge');
  } catch {
    threw = true;
  }
  assert(threw, 'resolveAmp 遇到非法字符串应该抛错');
}

/* ══════════════════════════════════════════════════════════════
 * C. 计划校验
 * ══════════════════════════════════════════════════════════════ */
async function checkPlans() {
  section('C. 计划校验');

  // few-shot 必须干净通过
  for (const fs of FEW_SHOT) {
    const v = validatePlan(fs.plan);
    assert(v.ok, `few-shot「${fs.user}」没通过校验`, v.errors.join('\n'));
    if (v.warnings.length) {
      console.log(`  ${YELLOW}⚠${RESET} few-shot「${fs.user}」有 warning：${v.warnings.join(' | ')}`);
    }
  }

  // mock 的所有分支
  const inputs = [
    '你好',
    '谢谢',
    '真的吗',
    '你好厉害',
    '我今天有点累',
    '再见',
    '这是为什么',
    '随便说点什么',
    '嗯',
    '在吗？',
  ];
  let mockOk = 0;
  for (const text of inputs) {
    const r = await mockBrain.think(text, 1);
    const v = validatePlan(r.plan);
    if (v.ok) mockOk++;
    else assert(false, `mock 对「${text}」产出了不合法计划`, v.errors.join('\n'));
    if (v.warnings.length) {
      console.log(`  ${YELLOW}⚠${RESET} mock「${text}」warning：${v.warnings.join(' | ')}`);
    }
  }
  assert(mockOk === inputs.length, `mock 应该 ${inputs.length} 条全过，实际 ${mockOk}`);

  // 中文 token 归一化
  const zh = validatePlan({
    turn_id: 3,
    intent: '测试中文 token',
    self_check: { want_to_convey: ['怀疑'] },
    utterance: { text: '嗯？' },
    timeline: [{ t0: 0, dur: 0.5, ch: 'head', sem: '点头' }],
    expression: [{ t0: 0, dur: 1, emotion: '怀疑' }],
  });
  assert(zh.ok, '中文 token 应该被归一化后通过', zh.errors.join('\n'));
  assert(zh.plan?.timeline[0]?.sem === 'nod', '「点头」应归一化成 nod', `实际 ${zh.plan?.timeline[0]?.sem}`);
  assert(zh.plan?.expression[0]?.emotion === 'skeptical', '「怀疑」应归一化成 skeptical');

  // 非法 token 必须被拒
  const bad = validatePlan({
    turn_id: 4,
    intent: 'x',
    self_check: { want_to_convey: ['x'] },
    utterance: { text: '嗯' },
    timeline: [{ t0: 0, dur: 0.5, sem: '不存在的动作' }],
  });
  assert(!bad.ok, '未知 token 必须报错而不是静默通过');

  // 越界数值应被夹住并警告，而不是报错
  const clamp = validatePlan({
    turn_id: 5,
    intent: 'x',
    self_check: { want_to_convey: ['x'] },
    utterance: { text: '嗯' },
    timeline: [{ t0: 999, dur: 999, sem: 'nod' }],
  });
  assert(clamp.ok, '越界数值应该被夹住而不是整体失败', clamp.errors.join('\n'));
  assert(clamp.plan.timeline[0].t0 <= 30, 't0 应被夹到 30 以内');
  assert(clamp.plan.timeline[0].dur <= 6, 'dur 应被夹到 6 以内');

  // markdown 包裹也要能解析
  const wrapped = validatePlan(
    '```json\n{"turn_id":6,"intent":"x","self_check":{"want_to_convey":["x"]},"utterance":{"text":"嗯"},"timeline":[]}\n```',
  );
  assert(wrapped.ok, 'markdown 包裹的 JSON 应该能解析', wrapped.errors.join('\n'));

  // 完全不是 JSON
  const junk = validatePlan('我觉得这样比较好');
  assert(!junk.ok, '非 JSON 输入必须报错');
}

/* ══════════════════════════════════════════════════════════════
 * D. 编译 + 取样
 * ══════════════════════════════════════════════════════════════ */
async function checkCompile() {
  section('D. 编译与取样');

  const v = validatePlan(FEW_SHOT[0].plan);
  const c = compilePlan(v.plan);
  assert(c.durationMs > 400, `总时长应 > 400ms，实际 ${c.durationMs}`);
  assert(c.durationMs < 20000, `总时长应 < 20s，实际 ${c.durationMs}`);
  assert(c.speechMs > 0, 'speechMs 应 > 0（有台词）');
  assert(c.gestures.length === v.plan.timeline.length, '手势事件数应等于 timeline 条数');

  // 手势角度不能爆
  for (const g of c.gestures) {
    for (const [bone, curves] of Object.entries(g.bones)) {
      for (const cur of curves) {
        if (cur.aim) {
          assert(
            Math.abs(cur.aim.elev) <= 130 && Math.abs(cur.aim.azim) <= 140,
            `编译后 ${g.token}.${bone} 的 aim 超出范围：${JSON.stringify(cur.aim)}`,
          );
        } else {
          assert(
            Math.abs(cur.deg) <= 140,
            `编译后 ${g.token}.${bone} 角度 ${cur.deg.toFixed(1)}° 超出合理范围`,
          );
        }
      }
    }
  }

  // 沿时间轴密集取样，确保没有 NaN，且角度有界
  const steps = 120;
  let nanCount = 0;
  let maxDeg = 0;
  for (let i = 0; i <= steps; i++) {
    const t = (c.durationMs * i) / steps;
    const s = sampleCompiled(c, t);
    for (const curves of Object.values(s.bones)) {
      for (const r of curves) {
        if (!Number.isFinite(r.w)) nanCount++;
        if (r.aim) {
          if (!Number.isFinite(r.aim.elev) || !Number.isFinite(r.aim.azim)) nanCount++;
        } else {
          if (!Number.isFinite(r.deg)) nanCount++;
          maxDeg = Math.max(maxDeg, Math.abs(r.deg * r.w));
        }
      }
    }
    for (const [name, val] of Object.entries(s.expressions)) {
      if (!Number.isFinite(val)) nanCount++;
      assert(val >= -1e-6 && val <= 1 + 1e-6, `表情 ${name} 权重越界：${val}`);
    }
    if (s.mouth) {
      assert(s.mouth.open >= 0 && s.mouth.open <= 1, `口型开口度越界：${s.mouth.open}`);
    }
  }
  assert(nanCount === 0, `取样出现 ${nanCount} 个 NaN`);
  assert(maxDeg <= 140, `取样最大角度 ${maxDeg.toFixed(1)}° 超出范围`);

  // 起始和结束都应该是「接近中立」—— 否则动作会突跳
  const start = sampleCompiled(c, 0);
  let startMax = 0;
  for (const curves of Object.values(start.bones)) {
    for (const r of curves) {
      if (r.aim) continue;
      startMax = Math.max(startMax, Math.abs(r.deg * r.w));
    }
  }
  assert(startMax < 6, `t=0 时角度应接近 0（实际 ${startMax.toFixed(2)}°），否则起手会突跳`);

  const end = sampleCompiled(c, c.durationMs);
  assert(end.activeTokens.length === 0, '结束时不应还有活动动作');

  // 口型：音节数应与字数接近
  const text = '真的假的，我怎么不信。';
  const syl = estimateSpeechMs(text);
  assert(syl > 500 && syl < 6000, `「${text}」估时 ${syl}ms 不合理`);
  const mouth = buildMouthTrack(text, { durationMs: syl });
  assert(mouth.length >= 6, `口型音节数应 ≥ 6，实际 ${mouth.length}`);
  for (let i = 1; i < mouth.length; i++) {
    assert(mouth[i].t0 >= mouth[i - 1].t0, '口型轨时间必须单调');
  }
  const last = mouth[mouth.length - 1];
  assert(last.t0 + last.dur <= syl * 1.05, '口型不应超出语音时长');

  // 确定性：同一 seed 两次编译结果一致
  const c2 = compilePlan(v.plan);
  assert(
    Math.abs(c2.gestures[0].bones.head?.[0]?.deg - c.gestures[0].bones.head?.[0]?.deg) < 1e-9,
    '同 seed 的编译结果必须完全一致（可复现）',
  );

  const desc = sampleCompiled(c, c.speechMs * 0.4);
  console.log(`  ${DIM}例：${FEW_SHOT[0].user} → ${c.gestures.length} 动作 / ${c.mouth.length} 音节 / ${(c.durationMs / 1000).toFixed(2)}s${RESET}`);
  if (desc.activeTokens.length) {
    console.log(`  ${DIM}    t=40% 时活动动作：${desc.activeTokens.join(' + ')}${RESET}`);
  }
}

/* ══════════════════════════════════════════════════════════════
 * E. amp 语义：姿势不缩水，只有幅度缩水
 * ══════════════════════════════════════════════════════════════
 * 这一节锁的是 2026-11-22 那次修正：
 *   wave + small 曾经把大臂只抬到目标的 55%（-72 + 124×0.55 ≈ 0°），
 *   手停在水平，挥手被读成「指向旁边」。
 *
 * 断言写在编译产物上而不是渲染图上，所以能离线跑、
 * 而且失败时能直接指出是哪根骨、差了多少度。
 */
function ampPlan(token, amp, dur = 1.6) {
  const def = GESTURES[token];
  const v = validatePlan({
    turn_id: 1,
    intent: `amp 语义：${token}/${amp}`,
    self_check: { want_to_convey: [token] },
    utterance: { text: '', prosody: { rate: 1, pitch_shift: 0, volume: 0.9 } },
    timeline: [{ t0: 0, dur, ch: def.ch, sem: token, amp }],
    gaze: [{ t0: 0, dur: 2, target: 'player' }],
    expression: [{ t0: 0, dur: 2, emotion: 'neutral', intensity: 0.9 }],
  });
  if (!v.ok) throw new Error(`amp 测试计划不合法：${v.errors.join('; ')}`);
  // 固定 seed，让三档拿到同一个抖动值，比值才干净
  return compilePlan(v.plan, { seed: 1 }).gestures[0];
}

/** 某根骨第 index 条曲线的 field（aim 时 field='elev'） */
function curveField(g, bone, index, field) {
  const c = g?.bones?.[bone]?.[index];
  if (!c) return null;
  if (c.aim) return c.aim[field];
  return c[field];
}

/** 按「轴 + role」找曲线，比按下标稳（词表加一条曲线不会把断言打乱） */
function findCurve(g, bone, axis, role) {
  return (g?.bones?.[bone] ?? []).find(
    (c) => !c.aim && c.axis === axis && (role === undefined || (c.role ?? role) === role),
  );
}

function checkAmpSemantics() {
  section('E. amp 语义');

  const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

  /* ── 1. 瞄准目标三档完全一致：amp 不许改「手举向哪」 ── */
  for (const token of ['wave', 'raise_hand', 'point_forward', 'palm_up']) {
    const sm = ampPlan(token, 'small');
    const md = ampPlan(token, 'medium');
    const lg = ampPlan(token, 'large');
    for (const bone of ['rightUpperArm', 'leftUpperArm']) {
      if (!sm.bones[bone]?.some((c) => c.aim)) continue;
      for (const f of ['elev', 'azim']) {
        const a = curveField(sm, bone, 0, f);
        const b = curveField(md, bone, 0, f);
        const c = curveField(lg, bone, 0, f);
        assert(
          near(a, b) && near(b, c),
          `${token}.${bone}.aim.${f} 不应随 amp 变化（small=${a} / medium=${b} / large=${c}）`,
        );
      }
    }
  }

  /* ── 2. 姿势到位度：小幅度也不许低于 85% ── */
  const waveSmall = ampPlan('wave', 'small');
  const poseAmp = waveSmall.bones.rightUpperArm[0].amp;
  assert(
    poseAmp >= 0.85 * 0.92 && poseAmp <= 0.85 * 1.08,
    `wave+small 的大臂到位度应在 ~0.865（含 ±8% 抖动），实际 ${poseAmp.toFixed(3)}`,
  );

  /* ── 3. 姿势类曲线跟 pose 走，不跟 swing 走 ── */
  // 挥手时「前臂竖起来」是姿势：small 应缩到 ~86.5%，不是 70%
  const riseRatio =
    Math.abs(findCurve(ampPlan('wave', 'small'), 'rightLowerArm', 'forward', 'pose').deg) /
    Math.abs(findCurve(ampPlan('wave', 'medium'), 'rightLowerArm', 'forward', 'pose').deg);
  assert(
    Math.abs(riseRatio - 0.865) < 0.01,
    `wave 的「前臂竖起」在 small 下应缩到 86.5%（形状不能塌），实际 ${(riseRatio * 100).toFixed(1)}%`,
  );

  // 肘弯（bend）同理，走 pose 因子
  // 用 hands_clasp 测，它的 bend 是纯姿势、没有 role 覆盖
  const bendRatio =
    Math.abs(findCurve(ampPlan('hands_clasp', 'small'), 'rightLowerArm', 'bend').deg) /
    Math.abs(findCurve(ampPlan('hands_clasp', 'medium'), 'rightLowerArm', 'bend').deg);
  assert(
    Math.abs(bendRatio - 0.865) < 0.01,
    `hands_clasp 的肘弯应走 pose 因子（86.5%），实际 ${(bendRatio * 100).toFixed(1)}%`,
  );

  /* ── 4. 摆动类曲线跟 swing 走 ── */
  // wave 前臂左右摆：small 应是 medium 的 0.70 倍
  const swingRatio =
    Math.abs(findCurve(ampPlan('wave', 'small'), 'rightLowerArm', 'forward', 'swing').deg) /
    Math.abs(findCurve(ampPlan('wave', 'medium'), 'rightLowerArm', 'forward', 'swing').deg);
  assert(
    Math.abs(swingRatio - 0.70) < 0.01,
    `wave 的摆手幅度在 small 下应缩到 70%，实际 ${(swingRatio * 100).toFixed(1)}%`,
  );

  // nod 的俯仰同理（纯位移手势，amp 就该真的改幅度）
  const nodRatio =
    Math.abs(curveField(ampPlan('nod', 'small'), 'head', 0, 'deg')) /
    Math.abs(curveField(ampPlan('nod', 'medium'), 'head', 0, 'deg'));
  assert(
    Math.abs(nodRatio - 0.70) < 0.01,
    `nod 在 small 下应缩到 70%，实际 ${(nodRatio * 100).toFixed(1)}%`,
  );

  /* ── 5. lift 虽然是「抬肩」，但语义上属于姿势（会解析成 forward 轴，容易搞混）── */
  const shrugRatio =
    Math.abs(findCurve(ampPlan('shrug', 'small'), 'rightShoulder', 'forward').deg) /
    Math.abs(findCurve(ampPlan('shrug', 'medium'), 'rightShoulder', 'forward').deg);
  assert(
    Math.abs(shrugRatio - 0.865) < 0.01,
    `shrug 的抬肩应走 pose 因子（86.5%），实际 ${(shrugRatio * 100).toFixed(1)}% —— 用错就会变成「耸肩没耸起来」`,
  );

  /* ── 6. amp=0：姿势照做，零摆动 ── */
  const zero = ampPlan('wave', 0);
  assert(
    Math.abs(findCurve(zero, 'rightLowerArm', 'forward', 'swing').deg) < 1e-9,
    'amp=0 时摆动轴的幅度必须为 0',
  );
  assert(
    zero.bones.rightUpperArm[0].amp >= 0.85 * 0.9,
    `amp=0 时姿势仍应到位（≥0.85），实际 ${zero.bones.rightUpperArm[0].amp.toFixed(3)}`,
  );

  /* ── 7. 全词表扫描：没有 NaN、没有把姿势压到 50% 以下 ── */
  let minPose = Infinity;
  let worst = '';
  for (const token of Object.keys(GESTURES)) {
    for (const amp of ['small', 'large']) {
      const g = ampPlan(token, amp);
      for (const [bone, curves] of Object.entries(g.bones)) {
        for (const c of curves) {
          const vals = c.aim ? Object.values(c.aim) : [c.deg];
          for (const val of vals) {
            assert(
              Number.isFinite(val),
              `${token}/${amp}/${bone} 编译出了非有限数：${val}`,
            );
          }
          if (c.aim && c.amp < minPose) {
            minPose = c.amp;
            worst = `${token}/${amp}/${bone}`;
          }
        }
      }
    }
  }
  assert(
    minPose >= 0.85 * 0.9,
    `全词表里姿势到位度的最小值不应低于 ~0.85（实际 ${minPose.toFixed(3)}，出现在 ${worst}）`,
  );

  /* ── 8. 挥手的形状契约 ── */
  // 前臂必须「竖起来」（forward 负向大角度），大臂不能只抬到水平就停
  const wv = ampPlan('wave', 'small');
  const rise = findCurve(wv, 'rightLowerArm', 'forward', 'pose');
  assert(rise && rise.deg < -60, `挥手的「前臂竖起」应是大的负向角度，实际 ${rise?.deg?.toFixed(0)}°`);
  const upper = wv.bones.rightUpperArm[0].amp;
  assert(upper > 0.8, '挥手时大臂必须抬到位（否则手停在水平面，读成「指向旁边」）');

  console.log(
    `  ${DIM}wave+small：大臂到位 ${(poseAmp * 100).toFixed(0)}% / 前臂竖起 ${(riseRatio * 100).toFixed(0)}% / 摆手 ${(swingRatio * 100).toFixed(0)}%${RESET}`,
  );
  assert(POSE_AXES.has('bend') && POSE_AXES.has('lift'), 'POSE_AXES 必须包含 bend 与 lift');
}

/* ══════════════════════════════════════════════════════════════
 * F. 架构约束：大脑不许长在引擎里
 *
 * 三条硬约束里，"大脑不在引擎里"和"只出离散决策"一直只靠人自觉。
 * 前者尤其容易烂：某天为了让 prompt 里能读到模型高度，顺手在
 * brain/prompt.js 里 `import * as THREE`，编译照样过、页面照样跑，
 * 但大脑从此只能活在浏览器里 —— 换 UE、做服务端、蒸馏小模型全要返工。
 *
 * 所以这里用**静态检查**钉住：src/brain/ 下不许出现 three、DOM、
 * localStorage。这不是风格洁癖，是那条约束唯一的自动化防线。
 * ══════════════════════════════════════════════════════════════ */
function checkArchitecture() {
  section('F. 架构约束：大脑不依赖渲染层');

  const files = [];
  (function walk(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.js')) files.push(p);
    }
  })(fileURLToPath(new URL('../src/brain/', import.meta.url)));

  const norm = (p) => p.replace(/\\/g, '/');
  const read = (p) => readFileSync(p, 'utf8');
  const brains = files.filter((p) => !norm(p).includes('__'));
  assert(brains.length >= 8, `src/brain/ 下应能读到全部模块（读到 ${brains.length} 个）`);

  const threeUsers = brains.filter((p) => /from\s+['"]three/.test(read(p)));
  assert(threeUsers.length === 0,
    'brain 不许 import three（大脑不在引擎里）',
    threeUsers.map(norm).join(', '));

  const domUsers = brains.filter((p) => /\b(document|window|localStorage)\b/.test(read(p)));
  assert(domUsers.length === 0,
    'brain 不许碰 DOM / localStorage（否则只能在浏览器里跑，换后端要返工）',
    domUsers.map(norm).join(', '));

  // 门控同样必须是纯函数：它是"她看不见"的唯一机制，得能在 node 里测
  for (const f of ['perceive/gate.js', 'perceive/presence.js']) {
    const p = new URL(`../src/${f}`, import.meta.url);
    const src = readFileSync(p, 'utf8');
    assert(!/from\s+['"]three/.test(src), `${f} 必须是纯函数（不依赖 three）`);
  }

  console.log(`  ${DIM}${brains.length} 个大脑模块 · 0 处 three / 0 处 DOM${RESET}`);
}

/* ══════════════════════════════════════════════════════════════
 * 主
 * ══════════════════════════════════════════════════════════════ */
async function mainRun() {
  console.log('NPC 网页闭环 · 离线自检\n' + '='.repeat(46));

  checkAxisConventions();
  checkVocabulary();
  await checkPlans();
  await checkCompile();
  checkAmpSemantics();
  checkArchitecture();

  console.log('\n' + '='.repeat(46));
  if (failures === 0) {
    console.log(`${GREEN}全部通过${RESET}  ${checks} 项断言`);
    process.exit(0);
  } else {
    console.log(`${RED}${failures} 项失败${RESET} / ${checks} 项断言`);
    process.exit(1);
  }
}

mainRun().catch((e) => {
  console.error(`${RED}自检脚本自身出错：${RESET}`, e);
  process.exit(2);
});
