/**
 * 几何门控自检（M1）
 *
 * 全部是纯数学：不开浏览器、不加载模型、不需要人看图。
 * 五个坑在这里被钉死：边缘抖动、遮挡比、坐标符号、记忆 TTL、注意瓶颈。
 *
 *   node scripts/check-gate.js
 */

import { createGate, angleOf, DEFAULTS, VISIBILITY } from '../src/perceive/gate.js';
import { GESTURES } from '../src/compile/gestures.js';

/* ══════════════════════════════════════════════════════════════
 * 断言工具
 * ══════════════════════════════════════════════════════════════ */

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';

let pass = 0;
const failures = [];

function assert(cond, msg) {
  if (cond) pass += 1;
  else failures.push(msg);
}
function near(a, b, eps = 1e-6) {
  return Math.abs(a - b) <= eps;
}
function section(title) {
  console.log(`\n${title}`);
}

/* ══════════════════════════════════════════════════════════════
 * 场景工具
 * ══════════════════════════════════════════════════════════════ */

/** 她自己：站在原点，眼睛 1.55 m，面朝 +Z */
const SELF = { eye: { x: 0, y: 1.55, z: 0 }, forward: { x: 0, y: 0, z: 1 } };

/**
 * 造一个实体。
 * @param {number} deg  相对 forward 的水平角，正 = 她的左手边
 * @param {number} d    水平距离（米）
 */
function at(deg, d, extra = {}) {
  const r = (deg * Math.PI) / 180;
  return { id: 'p', pos: { x: Math.sin(r) * d, y: 0, z: Math.cos(r) * d }, ...extra };
}

function one(ent, t = 0, opts = {}) {
  const g = createGate(opts);
  const f = g.update(SELF, [ent], t);
  return { frame: f, e: f.entities[0], gate: g };
}

function visOf(ent, opts) {
  return one(ent, 0, opts).e.visibility;
}

/* ══════════════════════════════════════════════════════════════
 * A. 坐标系符号 —— 这一条错了，所有四档全反
 * ══════════════════════════════════════════════════════════════ */

section('A. 坐标基与角度符号');

{
  // right = forward × up，forward=(0,0,1) 时 right 必须是 (−1,0,0)
  const f = { x: 0, y: 0, z: 1 };
  const u = { x: 0, y: 1, z: 0 };
  const rx = f.y * u.z - f.z * u.y;
  const rz = f.x * u.y - f.y * u.x;
  assert(near(rx, -1) && near(rz, 0), `right = forward×up 应为 (−1,0,0)，实际 (${rx},${rz})`);

  // 因此 +X 是她的左手边，角度正号 = 左
  const a90 = angleOf(SELF, { x: 1, y: 1.445, z: 0 });
  assert(near(a90.h, 90, 1e-6), `正左方应为 +90°，实际 ${a90.h.toFixed(3)}`);
  const aNeg = angleOf(SELF, { x: -1, y: 1.445, z: 0 });
  assert(near(aNeg.h, -90, 1e-6), `正右方应为 −90°，实际 ${aNeg.h.toFixed(3)}`);

  // 正前方 h=0
  const a0 = angleOf(SELF, { x: 0, y: 1.445, z: 1 });
  assert(near(a0.h, 0, 1e-6), `正前方 h 应为 0，实际 ${a0.h}`);

  // 背后 ±180
  const aBack = angleOf(SELF, { x: 0, y: 1.445, z: -1 });
  assert(near(Math.abs(aBack.h), 180, 1e-6), `正后方 |h| 应为 180，实际 ${Math.abs(aBack.h)}`);

  // 垂直：正上方 90，等距 45
  const aUp = angleOf(SELF, { x: 0, y: SELF.eye.y + 1, z: 0.0001 });
  assert(aUp.v > 85, `正上方 v 应接近 90，实际 ${aUp.v.toFixed(2)}`);
  const a45 = angleOf(SELF, { x: 0, y: 1.55 + 1, z: 1 });
  assert(near(a45.v, 45, 0.01), `水平 1 竖直 1 应为 45°，实际 ${a45.v.toFixed(3)}`);

  // 身高差不能污染水平角：蹲着的人（焦点低）在同一方位，h 不变
  const tall = angleOf(SELF, { x: 1, y: 1.8, z: 0 });
  const short = angleOf(SELF, { x: 1, y: 0.9, z: 0 });
  assert(near(tall.h, short.h, 1e-9), `身高不应改变水平角：${tall.h} vs ${short.h}`);
}

/* ══════════════════════════════════════════════════════════════
 * B. 距离闸
 * ══════════════════════════════════════════════════════════════ */

section('B. G1 距离');

{
  assert(visOf(at(0, 0.2)) === VISIBILITY.CLOSE, '20 cm 应为 too_close');
  assert(visOf(at(0, 0.5)) === VISIBILITY.CLEAR, '50 cm 应为 clear');
  assert(visOf(at(0, 8.2)) === VISIBILITY.FAR, '8.2 m 应为 too_far');
  assert(visOf(at(0, 7.5)) === VISIBILITY.CLEAR, '7.5 m 在范围内应可见');

  // 距离用的是「到脸」而不是「到脚」：脚底距离和判定距离必须差得可解释
  const { e } = one(at(0, 1.5));
  assert(e.distance < 1.51 && e.distance > 1.49, `1.5 m 站立者到脸的距离应≈1.5，实际 ${e.distance}`);

  // 焦距点高度按身高缩放：1.4 m 的小孩和 1.9 m 的成人，都要落在垂直视野内
  // （眼睛 1.55 m、水平 1.5 m：小孩焦点 1.19 → −13.5°，成人焦点 1.62 → +2.6°）
  const kid = one({ ...at(0, 1.5), height: 1.4 }).e;
  const adult = one({ ...at(0, 1.5), height: 1.9 }).e;
  assert(kid.seen === true && adult.seen === true, '不同身高的人都应落在视野内');
  assert(Math.abs(kid.angle.v) < DEFAULTS.fovHalfVDown, `小孩垂直角不得越过下视野，实际 ${kid.angle.v}`);
  assert(Math.abs(adult.angle.v) < DEFAULTS.fovHalfVUp, `成人垂直角不得越过上视野，实际 ${adult.angle.v}`);
}

/* ══════════════════════════════════════════════════════════════
 * C. 视野锥四档
 * ══════════════════════════════════════════════════════════════ */

section('C. G2 视野锥与四档可见性');

{
  const front = one(at(0, 1.5)).e;
  assert(front.visibility === VISIBILITY.CLEAR, `正前方应为 clear，实际 ${front.visibility}`);
  assert(front.seen === true, 'clear 的 seen 必须为 true');
  assert(front.attended === true, '正前方唯一的人必须被注意');
  assert(front.occludedRatio === 0, '无遮挡时 occludedRatio 应为 0');
  assert(front.visibleBones.includes('head'), '无遮挡时 visibleBones 应含 head');

  // 精看边界 ±30
  assert(visOf(at(29, 1.5)) === VISIBILITY.CLEAR, '29° 应仍在精看锥内');
  assert(visOf(at(31, 1.5)) === VISIBILITY.PERIPHERAL, '31° 应掉到余光');
  assert(visOf(at(-31, 1.5)) === VISIBILITY.PERIPHERAL, '−31° 应掉到余光（左右对称）');

  // 检测边界 ±90
  assert(visOf(at(89, 1.5)) === VISIBILITY.PERIPHERAL, '89° 仍应在检测锥');
  assert(visOf(at(91, 1.5)) === VISIBILITY.OUT, '91° 应出检测锥');

  // 背后
  const back = one(at(180, 1.5)).e;
  assert(back.visibility === VISIBILITY.OUT, `正后方应为 out_of_fov，实际 ${back.visibility}`);
  assert(back.seen === false && back.attended === false, '背后的人 seen/attended 都必须为 false');
  assert(back.confidence === 0, '看不见的人 confidence 必须为 0');
  assert(back.visibleBones.length === 0, '看不见就不该报可见骨骼');

  // 余光不算注意
  const peri = one(at(50, 1.5)).e;
  assert(peri.seen === true, '余光里的人 seen 应为 true（知道有人）');
  assert(peri.attended === false, '余光里的人不得被注意（不该转头）');

  // 垂直越界：站在她正上方 2 m（比如楼梯上）→ 出视野
  const above = one({ id: 'p', pos: { x: 0, y: 3.6, z: 0.5 } }).e;
  assert(above.seen === false, `正上方 2 m 应出视野，实际 ${above.visibility}（v=${above.angle.v}）`);
}

/* ══════════════════════════════════════════════════════════════
 * D. 滞回（施密特触发器）—— 最关键的一条
 * ══════════════════════════════════════════════════════════════ */

section('D. 边缘抖动与滞回');

{
  const sweep = [88, 89, 90, 91, 92, 91, 90, 89, 88];
  const countFlips = (opts) => {
    const g = createGate(opts);
    let prev = null;
    let flips = 0;
    for (let round = 0; round < 3; round++) {
      for (const deg of sweep) {
        const f = g.update(SELF, [at(deg, 1.5)], round * 10 + deg * 0.01);
        const seen = f.entities[0].seen;
        if (prev !== null && seen !== prev) flips += 1;
        prev = seen;
      }
    }
    return flips;
  };

  const withMargin = countFlips({});
  assert(withMargin <= 1, `有滞回时来回扫边界不应翻转，实际翻了 ${withMargin} 次`);

  const noMargin = countFlips({ exitMarginH: 0, exitMarginV: 0 });
  assert(noMargin >= 4, `去掉滞回应当剧烈翻转（证明这个机制真的在起作用），实际只翻 ${noMargin} 次`);

  // 进入用 90，退出用 100：站在 95° 上不会翻
  const g = createGate({});
  g.update(SELF, [at(89, 1.5)], 0);
  let allSeen = true;
  for (let i = 1; i <= 20; i++) {
    const f = g.update(SELF, [at(95, 1.5)], i * 0.08);
    if (!f.entities[0].seen) allSeen = false;
  }
  assert(allSeen, '已经看见的人挪到 95°（<90+10）应保持可见，否则会疯狂转头');
}

/* ══════════════════════════════════════════════════════════════
 * E. 遮挡
 * ══════════════════════════════════════════════════════════════ */

section('E. G3 遮挡');

{
  // 只挡住胸口以下（桌子、矮墙）
  const lowWall = createGate({ occluder: (from, to) => to.y < SELF.eye.y - 0.1 });
  const e1 = lowWall.update(SELF, [at(0, 1.5)], 0).entities[0];
  assert(e1.visibility === VISIBILITY.PARTIAL, `只露头应为 partial，实际 ${e1.visibility}`);
  assert(e1.seen === true, 'partial 仍然算看得见');
  assert(e1.occludedRatio > 0.5 && e1.occludedRatio < 1, `部分遮挡比例应在 (0.5,1)，实际 ${e1.occludedRatio}`);
  assert(
    e1.visibleBones.length === 2 && e1.visibleBones.includes('head') && e1.visibleBones.includes('neck'),
    `只露头时 visibleBones 应是 head + neck，实际 [${e1.visibleBones.join(',')}]`,
  );

  // 全挡（柱子、墙角）
  const pillar = createGate({ occluder: () => true });
  const e2 = pillar.update(SELF, [at(0, 1.5)], 0).entities[0];
  assert(e2.visibility === VISIBILITY.OCCLUDED, `全挡应为 occluded，实际 ${e2.visibility}`);
  assert(e2.seen === false, 'occluded 不得算看见');
  assert(e2.occludedRatio === 1, `全挡比例应为 1，实际 ${e2.occludedRatio}`);

  // 完全通：三组探针全可见 → 头 2（head+neck）+ 躯干 5 + 手臂 6 = 13 根骨
  const open = createGate({ occluder: () => false });
  const e3 = open.update(SELF, [at(0, 1.5)], 0).entities[0];
  assert(e3.visibility === VISIBILITY.CLEAR, '无遮挡应为 clear');
  assert(e3.visibleBones.length === 13, `无遮挡应报 13 根骨，实际 ${e3.visibleBones.length}`);
  assert(
    new Set(e3.visibleBones).size === e3.visibleBones.length,
    'visibleBones 不应有重复（重复会污染识别器的 coverage）',
  );

  // 探针必须覆盖**词表里出现的每一根骨**。
  //
  // 这条是 S2 接管线时踩出来的：探针原先写的是 'shoulders'（抽象说法），
  // 而真实骨名是 leftShoulder / rightShoulder —— 一个都匹配不上。
  // 后果不是"少认一个动作"，是 `pipeline` 把耸肩的肩部通道当成
  // "看不见的部分"整段丢掉，于是她明明看得见，却在耸肩时判成没看懂。
  // 加了新骨却忘了加探针，会在这里挂，而不是等到演示时才发现。
  const vocabBones = new Set();
  for (const def of Object.values(GESTURES)) {
    for (const b of Object.keys(def.bones ?? {})) vocabBones.add(b);
  }
  const covered = new Set(e3.visibleBones);
  const missing = [...vocabBones].filter((b) => !covered.has(b));
  assert(
    missing.length === 0,
    `词表里的骨必须有对应探针（否则管线会当成"看不见"丢掉）：缺 ${missing.join(', ')}`,
  );

  // 遮挡查询不该在视野外调用 —— 否则一根柱子背后 10 个人会白跑 40 次射线
  let calls = 0;
  const spy = createGate({ occluder: () => { calls += 1; return false; } });
  spy.update(SELF, [at(180, 1.5)], 0);
  assert(calls === 0, `视野外不应触发遮挡查询，实际调了 ${calls} 次`);

  // 但视野内必须调（头1 + 胸1 + 手2 = 4 次）
  const spy2Count = { n: 0 };
  const spy2 = createGate({ occluder: () => { spy2Count.n += 1; return false; } });
  spy2.update(SELF, [at(0, 1.5)], 0);
  assert(spy2Count.n === 4, `视野内一人应打 4 条射线，实际 ${spy2Count.n}`);

  // 全挡的人不能被注意（不能对着柱子转头）
  const p2 = pillar.update(SELF, [at(0, 1.5)], 0);
  assert(p2.attended === null, '柱子背后的人不得成为注意力目标');
}

/* ══════════════════════════════════════════════════════════════
 * F. 注意瓶颈
 * ══════════════════════════════════════════════════════════════ */

section('F. G4 注意瓶颈与显著性');

{
  // 两个都在精看锥里，只能注意一个
  const g = createGate({});
  const f = g.update(
    SELF,
    [
      { id: 'a', pos: at(0, 2.0).pos, vel: { x: 0, y: 0, z: 0 } },
      { id: 'b', pos: at(8, 2.0).pos, vel: { x: 1.2, y: 0, z: 0 } },
    ],
    0,
  );
  const a = f.entities.find((e) => e.id === 'a');
  const b = f.entities.find((e) => e.id === 'b');
  assert(f.entities.filter((e) => e.attended).length === 1, `同时只能注意一个人，实际 ${f.entities.filter((e) => e.attended).length}`);
  assert(f.attended === 'b', `动的那个应该抢到注意，实际 ${f.attended}`);
  assert(b.salience > a.salience, `b 的显著性应更高：${b.salience} vs ${a.salience}`);

  // 静止的人在动的人旁边会掉出注意（"发呆"能成立的原因）
  const g2 = createGate({});
  const f2 = g2.update(
    SELF,
    [
      { id: 'still', pos: at(0, 1.0).pos, vel: { x: 0, y: 0, z: 0 } },
      { id: 'mover', pos: at(20, 3.0).pos, vel: { x: 0, y: 0, z: 1.5 } },
    ],
    0,
  );
  assert(f2.attended === 'mover', `近但静止 vs 远但在动，应看向动的：实际 ${f2.attended}`);

  // 中央凹优势：同距离同运动，越靠中间显著性越高
  const mk = (deg) => one(at(deg, 2.0)).e.salience;
  assert(mk(0) > mk(20) && mk(20) > mk(40), `显著性应随偏角单调下降：${mk(0)} / ${mk(20)} / ${mk(40)}`);

  // 余光最多报 3 个，第 4 个标记为未上报
  const g3 = createGate({});
  const many = [40, 50, 60, 70, 80].map((d, i) => ({ id: `x${i}`, pos: at(d, 2.0).pos }));
  const f3 = g3.update(SELF, many, 0);
  assert(f3.peripheral.length === 3, `余光最多报 3 个，实际 ${f3.peripheral.length}`);
  const unreported = f3.entities.filter((e) => e.visibility === VISIBILITY.PERIPHERAL && !e.reported);
  assert(unreported.length === 2, `5 个余光目标应有 2 个未上报，实际 ${unreported.length}`);
  assert(f3.attended === null, '余光里的人再多也不该抢注意力');

  // 注意力转移要出事件（转头由事件驱动，不是每帧重算）
  const g4 = createGate({});
  g4.update(SELF, [{ id: 'a', pos: at(0, 1.5).pos }], 0);
  const f4 = g4.update(SELF, [{ id: 'a', pos: at(130, 1.5).pos }], 1);
  assert(f4.attended === null, '人走了注意力应清空');
  const shift = f4.events.find((e) => e.type === 'attention_shift');
  assert(!!shift && shift.from === 'a' && shift.to === null, 'attention_shift 事件应记录 from→to');
}

/* ══════════════════════════════════════════════════════════════
 * G. 记忆
 * ══════════════════════════════════════════════════════════════ */

section('G. G5 记忆 TTL 与衰减');

{
  const g = createGate({});
  g.update(SELF, [{ id: 'p', pos: at(0, 1.5).pos }], 0);

  const f5 = g.update(SELF, [{ id: 'p', pos: at(180, 1.5).pos }], 5);
  assert(f5.memory.length === 1, `5 秒后应还留有记忆，实际 ${f5.memory.length}`);
  assert(f5.memory[0].id === 'p', '记忆条目必须带 id，否则上层不知道记得的是谁');
  assert(near(f5.memory[0].age, 5, 1e-6), `记忆年龄应为 5，实际 ${f5.memory[0].age}`);
  assert(
    near(f5.memory[0].confidence, Math.exp(-5 / 4), 1e-3),
    `记忆置信度应按 exp(−age/τ) 衰减，期望 ${Math.exp(-1.25).toFixed(3)}，实际 ${f5.memory[0].confidence}`,
  );

  const f9 = g.update(SELF, [{ id: 'p', pos: at(180, 1.5).pos }], 9);
  assert(f9.memory.length === 0, `9 秒应超过 TTL 忘掉，实际还剩 ${f9.memory.length}`);

  // 重新看见后记忆清空 —— 记忆是"刚才"，不是"现在"
  const g2 = createGate({});
  g2.update(SELF, [{ id: 'p', pos: at(0, 1.5).pos }], 0);
  g2.update(SELF, [{ id: 'p', pos: at(180, 1.5).pos }], 2);
  const fBack = g2.update(SELF, [{ id: 'p', pos: at(0, 1.5).pos }], 3);
  assert(fBack.memory.length === 0, '重新看见后不应再有记忆条目（否则会重复上报）');
  assert(fBack.entities[0].seen === true, '重新看见后 seen 应为 true');

  // 记忆绝不混进 entities：看不见的人必须仍然 seen=false
  const f6 = g.update(SELF, [{ id: 'p', pos: at(180, 1.5).pos }], 6);
  assert(f6.entities[0].seen === false, '记忆里的人不得被标成 seen，否则她会以为自己还看得到');
}

/* ══════════════════════════════════════════════════════════════
 * H. 听觉 —— 唯一能穿透视野锥的通道
 * ══════════════════════════════════════════════════════════════ */

section('H. 听觉穿透');

{
  const g = createGate({});
  const f = g.update(SELF, [{ id: 'p', pos: at(175, 3).pos, speaking: true }], 0);
  const heard = f.events.filter((e) => e.type === 'heard');
  assert(heard.length === 1, `背后说话应触发 heard 事件，实际 ${heard.length}`);
  assert(f.entities[0].couldHear !== undefined || f.entities[0].heard === true, 'heard 标记应出现在实体上');
  assert(f.entities[0].seen === false, '听到不等于看到：seen 必须仍为 false');
  assert(f.attended === null, '背后说话不得直接夺取视觉注意（要先转头才知道是谁）');

  // 边沿触发：一直说只报一次
  const f2 = g.update(SELF, [{ id: 'p', pos: at(175, 3).pos, speaking: true }], 0.08);
  assert(f2.events.filter((e) => e.type === 'heard').length === 0, '持续说话不应每帧重复 heard');
  const f3 = g.update(SELF, [{ id: 'p', pos: at(175, 3).pos, speaking: false }], 0.16);
  const f4 = g.update(SELF, [{ id: 'p', pos: at(175, 3).pos, speaking: true }], 0.24);
  assert(f4.events.filter((e) => e.type === 'heard').length === 1, '停一下再说应重新触发 heard');
  void f3;

  // 超出听觉范围：10 m 外说话听得到（<12），14 m 听不到
  const g2 = createGate({});
  const far10 = g2.update(SELF, [{ id: 'p', pos: at(170, 10).pos, speaking: true }], 0);
  assert(far10.events.some((e) => e.type === 'heard'), '10 m 外说话应听得到（人耳比眼远）');
  const g3 = createGate({});
  const far14 = g3.update(SELF, [{ id: 'p', pos: at(170, 14).pos, speaking: true }], 0);
  assert(!far14.events.some((e) => e.type === 'heard'), '14 m 超出听觉范围不应触发');

  // 说话提高显著性（同一个位置，说话 vs 不说）
  const quiet = one(at(0, 2.0)).e.salience;
  const talk = one({ ...at(0, 2.0), speaking: true }).e.salience;
  assert(talk > quiet, `说话应提高显著性：${talk} vs ${quiet}`);
}

/* ══════════════════════════════════════════════════════════════
 * I. 事件边沿
 * ══════════════════════════════════════════════════════════════ */

section('I. 事件边沿触发');

{
  const g = createGate({});
  const f1 = g.update(SELF, [{ id: 'p', pos: at(0, 2).pos }], 0);
  assert(f1.events.filter((e) => e.type === 'entered_fov').length === 1, '第一次出现应报 entered_fov');
  const f2 = g.update(SELF, [{ id: 'p', pos: at(0, 2).pos }], 0.08);
  assert(f2.events.filter((e) => e.type === 'entered_fov').length === 0, '一直在视野里不应重复报 entered_fov');

  const f3 = g.update(SELF, [{ id: 'p', pos: at(180, 2).pos }], 0.16);
  assert(f3.events.filter((e) => e.type === 'left_fov').length === 1, '离开视线应报 left_fov');
  const f4 = g.update(SELF, [{ id: 'p', pos: at(180, 2).pos }], 0.24);
  assert(f4.events.filter((e) => e.type === 'left_fov').length === 0, '持续不在视野不应重复报 left_fov');

  // 靠近/走开的滞回：1.5 进、2.0 出，中间来回不该反复报
  const g2 = createGate({});
  let approached = 0;
  for (const d of [3.0, 1.4, 1.7, 1.4, 1.9, 1.4]) {
    const f = g2.update(SELF, [{ id: 'p', pos: at(0, d).pos }], 0);
    approached += f.events.filter((e) => e.type === 'approached').length;
  }
  assert(approached === 1, `在 1.4~1.9 m 间来回不该反复报 approached，实际 ${approached} 次`);
}

/* ══════════════════════════════════════════════════════════════
 * J. 契约：字段、有限数、确定性
 * ══════════════════════════════════════════════════════════════ */

section('J. 输出契约');

{
  const { frame, e } = one(at(12, 2.2));
  for (const k of ['id', 'kind', 'visibility', 'seen', 'attended', 'reported', 'distance', 'angle', 'occludedRatio', 'visibleBones', 'salience', 'confidence', 'heard']) {
    assert(k in e, `实体条目缺少字段 ${k}`);
  }
  assert(typeof e.seen === 'boolean' && typeof e.attended === 'boolean', 'seen/attended 必须是布尔');
  assert(Array.isArray(e.visibleBones), 'visibleBones 必须是数组');
  for (const k of ['t', 'tick', 'self', 'entities', 'attended', 'peripheral', 'memory', 'events', 'stats']) {
    assert(k in frame, `感知帧缺少字段 ${k}`);
  }

  // 200 个随机位置：不允许出现 NaN / Infinity
  let bad = 0;
  const rnd = (s) => {
    const x = Math.sin(s * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  };
  const g = createGate({});
  for (let i = 0; i < 200; i++) {
    const pos = { x: (rnd(i) - 0.5) * 20, y: 0, z: (rnd(i + 99) - 0.5) * 20 };
    const ent = { id: `r${i}`, pos };
    const f = g.update(SELF, [ent], i * 0.08);
    const r = f.entities[0];
    if (![r.distance, r.angle.h, r.angle.v, r.salience, r.confidence, r.occludedRatio].every(Number.isFinite)) bad += 1;
  }
  assert(bad === 0, `随机位置出现 ${bad} 个非有限数`);

  // 同输入同输出（可复现，否则 H3 的对照没意义）
  const run = () => {
    const gg = createGate({});
    return JSON.stringify(gg.update(SELF, [{ id: 'p', pos: at(15, 2).pos }], 1.25).entities[0]);
  };
  assert(run() === run(), '相同输入两次运行结果必须完全一致');

  // 配置可覆盖，DEFAULTS 不被污染
  const custom = createGate({ fovHalfH: 45 });
  assert(custom.cfg.fovHalfH === 45, '配置应可覆盖');
  assert(DEFAULTS.fovHalfH === 90, 'DEFAULTS 不得被实例修改污染');
  const narrow = custom.update(SELF, [at(60, 1.5)], 0).entities[0];
  assert(narrow.seen === false, `视野收到 ±45 后，60° 应看不见，实际 ${narrow.visibility}`);
}

/* ══════════════════════════════════════════════════════════════
 * K. 性能
 * ══════════════════════════════════════════════════════════════ */

section('K. 性能');

{
  const g = createGate({ occluder: () => false });
  const ents = [];
  for (let i = 0; i < 20; i++) {
    ents.push({ id: `e${i}`, pos: { x: Math.sin(i) * 4, y: 0, z: Math.cos(i) * 4 }, vel: { x: 0, y: 0, z: 0.3 } });
  }
  const t0 = process.hrtime.bigint();
  const N = 500;
  for (let i = 0; i < N; i++) g.update(SELF, ents, i * 0.08);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const perTick = ms / N;
  assert(perTick < 1.0, `20 人一帧应 <1ms，实际 ${perTick.toFixed(3)}ms`);
  console.log(`  ${DIM}20 实体 × ${N} 帧：${ms.toFixed(1)}ms，单帧 ${perTick.toFixed(3)}ms${RESET}`);
}

/* ══════════════════════════════════════════════════════════════
 * 结果表
 * ══════════════════════════════════════════════════════════════ */

section('位置 → 结论 对照表');

{
  const cases = [
    { label: '正前方 1.5 m', ent: at(0, 1.5) },
    { label: '左前 31°', ent: at(31, 1.5) },
    { label: '左前 60°', ent: at(60, 1.5) },
    { label: '正左 89°', ent: at(89, 1.5) },
    { label: '正左 91°', ent: at(91, 1.5) },
    { label: '正后方', ent: at(180, 1.5) },
    { label: '正后方 10 m 喊话', ent: { ...at(180, 10), speaking: true } },
  ];
  console.log(`  ${'位置'.padEnd(20)} ${'可见性'.padEnd(12)} seen  attended  salience`);
  for (const c of cases) {
    const { frame } = one(c.ent);
    const e = frame.entities[0];
    const heard = frame.events.some((x) => x.type === 'heard') ? ' +heard' : '';
    console.log(
      `  ${c.label.padEnd(20)} ${(e.visibility + heard).padEnd(12)} ${String(e.seen).padEnd(5)} ${String(e.attended).padEnd(9)} ${e.salience.toFixed(3)}`,
    );
  }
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
  console.log(`${DIM}门控数学成立：看不见就是看不见，边界不抖，记忆与当下分开。${RESET}`);
}
void YELLOW;
