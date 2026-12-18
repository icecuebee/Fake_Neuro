/**
 * 感知层离线自检（不启动浏览器、不加载 VRM）
 *
 * 跑：npm run perceive:check
 *
 * 五块内容：
 *   A. 自识别 —— 21 个 token 在 3 档幅度 × 3 个种子下，必须都认回自己。
 *      这一节同时在测「amp 语义修复」：wave+small 如果被认成 raise_hand，
 *      说明姿势真的被压塌了，跟上一轮 H3 的 bug 是同一件事。
 *   B. 拒绝规则 —— empty / partial / no-match / none 四种情况各就各位。
 *      这是本轮的重点：没有拒绝规则，玩家挠鼻子会被读成摊手。
 *   C. 受限候选 —— 台词能「筛」候选，但不能「造」出候选外答案。
 *   D. 混淆矩阵 —— 21×21 模板间距 + 实测识别，写出报告。
 *   E. 阈值标定 —— 正确识别的最大 d 与随机姿势的最小 d 之间必须有空档，
 *      没有空档就说明阈值是拍的，脚本会报警。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GESTURES, GESTURE_TOKENS, resolveAmp } from '../src/compile/gestures.js';
import { compilePlan } from '../src/compile/compile.js';
import { featuresOf, distance } from '../src/perceive/pose.js';
import {
  recognize,
  templateOf,
  activityOf,
  toObservation,
  narrowCandidates,
  THRESHOLDS,
  UNKNOWN,
} from '../src/perceive/recognize.js';

const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

let failures = 0;
let checks = 0;

function assert(cond, msg, detail = '') {
  checks++;
  if (cond) return;
  failures++;
  console.log(`  ${RED}✗${RESET} ${msg}${detail ? `\n      ${DIM}${detail}${RESET}` : ''}`);
}

function section(name) {
  console.log(`\n${YELLOW}${name}${RESET}`);
}

/** 编译单个动作，返回它的特征。seed 可变，用来模拟「每次播放都不一样」 */
function observeOne(token, amp = 'medium', seed = 7) {
  const def = GESTURES[token];
  const plan = {
    turn_id: 1,
    intent: 'observe',
    self_check: { want_to_convey: ['observe'] },
    utterance: { text: '' },
    timeline: [{ t0: 0.4, dur: def.dur, ch: def.ch, sem: token, amp: resolveAmp(amp) }],
  };
  return featuresOf(compilePlan(plan, { seed }));
}

/** 只保留某些骨的通道 —— 模拟「只看得见上半身 / 只有手」 */
function keepBones(features, prefixList) {
  const out = new Map();
  for (const [key, r] of features) {
    const bone = key.slice(0, key.indexOf('|'));
    if (prefixList.some((p) => bone.startsWith(p))) out.set(key, r);
  }
  return out;
}

function dropBones(features, prefixList) {
  const out = new Map();
  for (const [key, r] of features) {
    const bone = key.slice(0, key.indexOf('|'));
    if (!prefixList.some((p) => bone.startsWith(p))) out.set(key, r);
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════
 * A. 自识别
 * ══════════════════════════════════════════════════════════════ */

function checkSelfRecognition() {
  section('A. 自识别（3 档幅度 × 3 个种子）');

  const bad = [];
  let maxD = 0;
  let maxDWorst = '';
  let minConf = 1;

  for (const token of GESTURE_TOKENS) {
    for (const amp of ['small', 'medium', 'large']) {
      for (const seed of [7, 23, 91]) {
        const obs = observeOne(token, amp, seed);
        const r = recognize(obs, { subjectSeen: true });
        if (r.d > maxD) {
          maxD = r.d;
          maxDWorst = `${token}/${amp}`;
        }
        minConf = Math.min(minConf, r.conf);
        if (r.sem !== token) {
          bad.push({ token, amp, seed, got: r.sem, d: r.d, runnerUp: r.runnerUp });
        }
      }
    }
  }

  assert(
    bad.length === 0,
    `${GESTURE_TOKENS.length} 个 token × 9 种观测里，有 ${bad.length} 个认错`,
    bad.slice(0, 6).map((b) => `${b.token}/${b.amp} → ${b.got}（${b.runnerUp} 紧随，d=${b.d}）`).join('\n      '),
  );

  console.log(
    `  ${DIM}最大 d=${maxD.toFixed(4)}（${maxDWorst}）/ 最低 conf=${minConf.toFixed(2)}${RESET}`,
  );
  return { maxD: maxD };
}

/* ══════════════════════════════════════════════════════════════
 * B. 拒绝规则
 * ══════════════════════════════════════════════════════════════ */

function checkRejection() {
  section('B. 拒绝规则（unknown / none）');

  /* ── B1. 没看到人 → empty ── */
  const r1 = recognize(new Map(), { subjectSeen: false });
  assert(r1.sem === UNKNOWN && r1.reason === 'empty', `视野外应返回 unknown/empty，实际 ${r1.sem}/${r1.reason}`);

  /* ── B2. 看到人但没动 → none，不能是 unknown ── */
  const r2 = recognize(new Map(), { subjectSeen: true, candidates: ['shrug', 'nod', 'none'] });
  assert(
    r2.sem === 'none',
    `人在场但静止时应返回 none，实际 ${r2.sem}/${r2.reason} —— empty 与 none 混了，NPC 会以为「她没动」=「我没看见」`,
  );

  /* ── B3. 只看到头、候选全是手臂动作 → partial（样本不足，不许硬判）── */
  const full = observeOne('wave', 'medium', 7);
  const headOnly = keepBones(full, ['head', 'neck']);
  const r3 = recognize(headOnly, { subjectSeen: true, candidates: ['wave', 'raise_hand', 'thumbs_up'] });
  assert(
    r3.sem === UNKNOWN && r3.reason === 'partial',
    `只看到头却去认手臂动作，应返回 partial，实际 ${r3.sem}/${r3.reason}`,
  );

  /* ── B4. 词表之外的动作 → no-match ── */
  // 造一个「挠鼻子」：手抬到脸前、手腕往里折、头低一点 —— 词表里没有这个组合
  const hold = (v) => new Array(7).fill(v);
  const scratchNose = new Map([
    ['rightUpperArm|aim.elev', hold(60)],
    ['rightUpperArm|aim.azim', hold(24)],
    ['rightLowerArm|bend', hold(100)],
    ['rightHand|bend', hold(20)],
    ['head|right', hold(5)],
  ]);
  const r4 = recognize(scratchNose, { subjectSeen: true });
  assert(
    r4.sem === UNKNOWN && r4.reason === 'no-match',
    `挠鼻子应被拒（no-match），实际 ${r4.sem}/${r4.reason}（最近 ${r4.ranked?.[0]?.token} d=${r4.d}）`,
  );

  /* ── B5. 随机姿势全灭：200 个乱动，一个都不许被判成合法动作 ── */
  let leaked = [];
  let minRandomD = Infinity;
  const keys = [...templateOf('wave').keys()];
  let s = 12345;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  for (let i = 0; i < 200; i++) {
    const f = new Map();
    for (const k of keys) {
      const amp = (rand() - 0.5) * 120;
      const phase = rand() * Math.PI * 2;
      f.set(k, Array.from({ length: 7 }, (_, j) => amp * Math.sin(phase + (j / 6) * Math.PI)));
    }
    const r = recognize(f, { subjectSeen: true });
    if (r.d < minRandomD) minRandomD = r.d;
    if (r.sem !== UNKNOWN) leaked.push(`${r.sem} d=${r.d}`);
  }
  assert(leaked.length === 0, `200 个随机姿势里有 ${leaked.length} 个被误判成合法动作`, leaked.slice(0, 5).join(', '));
  console.log(`  ${DIM}随机姿势最小 d=${minRandomD.toFixed(4)}（应 > dMax=${THRESHOLDS.dMax}）${RESET}`);

  /* ── B6. 左右镜像必须分得开：这是单通道模板最容易塌的地方 ── */
  const left = observeOne('tilt_left', 'medium', 7);
  const r6 = recognize(left, { subjectSeen: true, candidates: ['tilt_left', 'tilt_right'] });
  assert(r6.sem === 'tilt_left', `tilt_left 应认成自己，实际 ${r6.sem}`);
  assert(!r6.ambiguous, `偏左 / 偏右不该 ambiguous（margin=${r6.margin}）—— 镜像分不开，识别器就是个摆设`);
  console.log(`  ${DIM}tilt_left vs tilt_right：d=${r6.d} margin=${r6.margin}${RESET}`);

  /* ── B6b. 呼吸级别的轻微起伏 → none，不能硬判成动作 ── */
  const breath = new Map([['chest|right', [0, 0.4, 0.9, 1.4, 0.9, 0.4, 0]]]);
  const r6b = recognize(breath, { subjectSeen: true });
  assert(
    r6b.sem === 'none',
    `1.4° 的呼吸起伏应判成 none，实际 ${r6b.sem}（d=${r6b.d}）—— 否则 NPC 会把喘气读成动作`,
  );

  /* ── B7. 产出物格式 ── */
  const obs = toObservation(r4, { t: 3.2, who: 'npc_b' });
  assert(obs.source === 'unknown' && obs.sem === UNKNOWN, 'toObservation 应把 unknown 标成 source=unknown');
  assert(obs.who === 'npc_b' && obs.t === 3.2 && typeof obs.conf === 'number', 'toObservation 字段不齐');
  return { minRandomD };
}

/* ══════════════════════════════════════════════════════════════
 * C. 受限候选
 * ══════════════════════════════════════════════════════════════ */

function checkNarrowedCandidates() {
  section('C. 受限候选（台词筛候选，只能筛不能造）');

  const obs = observeOne('wave', 'medium', 41);

  /* ── C1. 候选里没有正确答案 → 不许凭空造出来 ── */
  const r1 = recognize(obs, { subjectSeen: true, candidates: ['shrug', 'nod', 'palm_up'] });
  assert(
    r1.sem !== 'wave',
    `候选集里没有 wave 却返回了 wave —— 说明候选筛选是假的`,
  );

  /* ── C2. 候选收窄之后，正确率不降 ── */
  const full = recognize(obs, { subjectSeen: true });
  const narrow = recognize(obs, { subjectSeen: true, candidates: ['wave', 'wave_left', 'raise_hand', 'palm_up'] });
  assert(narrow.sem === 'wave', `收窄到 4 个候选取后反而认错：${narrow.sem}`);
  assert(
    narrow.conf >= full.conf,
    `收窄候选后 conf 应上升（${full.conf} → ${narrow.conf}）`,
  );

  /* ── C3. 台词 → 候选表 ── */
  const cDontKnow = narrowCandidates('我也不知道啊');
  assert(cDontKnow.includes('shrug'), `「不知道」的候选里应有 shrug，实际 [${cDontKnow}]`);
  assert(cDontKnow.includes('none'), '候选里必须有 none —— 多数时候人说话是不动手的');
  const cNone = narrowCandidates('今天天气不错');
  assert(cNone === GESTURE_TOKENS, '匹配不上任何规则时应回退到全词表，不能凭空缩窄');

  // 「筛」的实际收益：把 wave 的观测丢进「不知道」的候选集，看 conf 掉多少
  const confused = recognize(obs, { subjectSeen: true, candidates: cDontKnow });
  console.log(
    `  ${DIM}wave 的观测丢进「不知道」候选集 → ${confused.sem}（conf ${confused.conf}）；`
    + `全词表 conf ${full.conf} → 4 候选 conf ${narrow.conf}${RESET}`,
  );

  return { fullConf: full.conf, narrowConf: narrow.conf };
}

/* ══════════════════════════════════════════════════════════════
 * D. 混淆矩阵
 * ══════════════════════════════════════════════════════════════ */

function checkConfusion() {
  section('D. 混淆矩阵与模板间距');

  // 模板之间的距离：这是「理论上能不能分开」，与种子、噪声无关
  const pairs = [];
  for (let i = 0; i < GESTURE_TOKENS.length; i++) {
    for (let j = i + 1; j < GESTURE_TOKENS.length; j++) {
      const a = GESTURE_TOKENS[i];
      const b = GESTURE_TOKENS[j];
      const { d } = distance(templateOf(a), templateOf(b));
      pairs.push({ a, b, d });
    }
  }
  pairs.sort((x, y) => x.d - y.d);

  // 实测：每个 token 用新种子播一次，看认成什么
  const confuse = new Map();
  let wrong = 0;
  for (const token of GESTURE_TOKENS) {
    const r = recognize(observeOne(token, 'medium', 777), { subjectSeen: true });
    if (r.sem !== token) {
      wrong++;
      confuse.set(`${token} → ${r.sem}`, (confuse.get(`${token} → ${r.sem}`) ?? 0) + 1);
    }
  }
  assert(wrong === 0, `实测有 ${wrong} 个 token 认错`, [...confuse.keys()].join(', '));

  const top = pairs.slice(0, 8);
  console.log(`  ${DIM}最相近的模板对（< ${THRESHOLDS.dMax} 即理论上可能混）：${RESET}`);
  for (const p of top) {
    const flag = p.d < THRESHOLDS.dMax ? `${YELLOW}⚠${RESET}` : ' ';
    console.log(`  ${flag} ${p.a.padEnd(14)} ${p.b.padEnd(14)} d=${p.d.toFixed(4)}`);
  }

  /* ── 结构 sanity：模板非空、自距为零、距离对称 ── */
  for (const t of GESTURE_TOKENS) {
    const tpl = templateOf(t);
    assert(tpl.size > 0, `${t} 的模板是空的 —— 这个 token 几乎不动，等于没定义`);
    assert(distance(tpl, tpl).d < 1e-9, `${t} 与自己的距离应为 0`);
  }
  for (const [a, b] of [['wave', 'raise_hand'], ['nod', 'look_down'], ['tilt_left', 'tilt_right']]) {
    const ab = distance(templateOf(a), templateOf(b)).d;
    const ba = distance(templateOf(b), templateOf(a)).d;
    assert(Math.abs(ab - ba) < 1e-9, `距离必须对称：${a}→${b}=${ab}，${b}→${a}=${ba}`);
  }

  /* ── 把已知缺陷写成契约：hand_chest 与 thumbs_up 必须被标 ambiguous ──
   * thumbs_up 的定义里没有任何拇指骨动作，它只是「手抬到胸前」，
   * 和 hand_chest 的姿势差只有 0.029。这一对在画面上本来就没有区别，
   * 所以正确行为是「承认在猜」，而不是假装分得清。
   * 如果哪天有人给 thumbs_up 补上拇指动作，这条断言会失败 —— 那时候该改的是断言。 */
  const chest = recognize(observeOne('hand_chest', 'medium', 7), { subjectSeen: true });
  assert(
    chest.ambiguous,
    `hand_chest / thumbs_up 应被标 ambiguous（margin=${chest.margin}），`
    + `若不再 ambiguous 说明 thumbs_up 补上了拇指动作，请同步更新这条断言`,
  );

  writeReport(top, pairs);
  return { closest: top[0] };
}

function writeReport(top, pairs) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../research/perceive');
  fs.mkdirSync(dir, { recursive: true });

  // 不写时间戳：这份报告是可复现产物，带时间会让每次跑完工作区都变脏
  const w = (n) => n.toFixed(3).padStart(5);

  let md = `# 动作词表的感知混淆矩阵\n\n`;
  md += `> 由 \`npm run perceive:check\` 生成（可复现，无时间戳）。\n`;
  md += `> 数字是**模板之间的距离** \`1 − 余弦\`：0 = 形状完全一样，1 = 正交（毫不相干），2 = 反向。\n`;
  md += `> 阈值 dMax = ${THRESHOLDS.dMax}。低于它的组合**看完整段动作也分不开**，只能靠语境补。\n`;
  md += `> 大量正好 1.000 的对是「用的骨骼完全不重叠」，正交即无关，正常。\n\n`;

  md += `## 最相近的 8 对\n\n| A | B | 距离 | 判断 |\n|---|---|---|---|\n`;
  for (const p of top) {
    md += `| ${p.a} | ${p.b} | ${p.d.toFixed(4)} | ${p.d < THRESHOLDS.dMax ? '易混' : '可分'} |\n`;
  }

  md += `\n## 完整矩阵\n\n\`\`\`\n${' '.repeat(16)}`;
  for (const t of GESTURE_TOKENS) md += t.slice(0, 5).padStart(6);
  md += '\n';
  for (const a of GESTURE_TOKENS) {
    md += a.slice(0, 14).padEnd(16);
    for (const b of GESTURE_TOKENS) {
      if (a === b) {
        md += '     ·';
        continue;
      }
      const { d } = distance(templateOf(a), templateOf(b));
      md += w(d).padStart(6);
    }
    md += '\n';
  }
  md += '```\n\n';
  md += `## 怎么用这张表\n\n`;
  md += `- **≥ ${THRESHOLDS.dMax}**：可分，识别器能独立判断\n`;
  md += `- **< ${THRESHOLDS.dMax}**：不可分。要么把这两个动作的姿势改远，要么承认它俩必须靠语境区分\n`;
  md += `- 这张表就是上一轮 H3/T1 想测的东西的**几何版**：不用找人看图，先把「理论上可分性」算出来\n`;
  md += `- 目前唯一低于阈值的组合是 \`hand_chest\` / \`thumbs_up\`。原因是 \`thumbs_up\` 的定义里\n`;
  md += `  **没有任何拇指骨动作**，它只是「手抬到胸前」，和 \`hand_chest\` 是同一个剪影。\n`;
  md += `  这不是识别器的问题，是词表的问题 —— 画面上就没有区别，观众同样分不出。\n`;

  const file = path.join(dir, '混淆矩阵.md');
  fs.writeFileSync(file, md, 'utf8');
  console.log(`  ${DIM}报告已写入 ${file}${RESET}`);
}

/* ══════════════════════════════════════════════════════════════
 * E. 阈值标定
 * ══════════════════════════════════════════════════════════════ */

function checkCalibration(maxCorrectD, minRandomD) {
  section('E. 阈值标定');

  console.log(`  ${DIM}正确识别最大 d = ${maxCorrectD.toFixed(4)}`);
  console.log(`  随机姿势最小 d = ${minRandomD.toFixed(4)}`);
  console.log(`  当前 dMax      = ${THRESHOLDS.dMax}${RESET}`);

  assert(
    THRESHOLDS.dMax > maxCorrectD,
    `dMax(${THRESHOLDS.dMax}) 必须大于正确识别的最大 d(${maxCorrectD.toFixed(4)})，否则会误杀正常动作`,
  );
  assert(
    THRESHOLDS.dMax < minRandomD,
    `dMax(${THRESHOLDS.dMax}) 必须小于随机姿势的最小 d(${minRandomD.toFixed(4)})，否则乱动会被认成动作`,
  );
  const gap = minRandomD - maxCorrectD;
  console.log(
    `  ${DIM}空档宽度 ${gap.toFixed(4)}。空档越宽阈值越好设；`
    + `若接近 0，说明这个词表在「像与不像」上没有留出余地${RESET}`,
  );
  assert(gap > 0.02, `空档只有 ${gap.toFixed(4)}，阈值几乎无处可放`);
}

/* ══════════════════════════════════════════════════════════════
 * 主
 * ══════════════════════════════════════════════════════════════ */

function main() {
  console.log('感知层自检 · 识别器与拒绝规则\n' + '='.repeat(46));

  const self = checkSelfRecognition();
  const rej = checkRejection();
  checkNarrowedCandidates();
  const conf = checkConfusion();
  checkCalibration(self.maxD, rej.minRandomD);

  const passed = failures === 0;
  console.log(
    `\n${'='.repeat(46)}\n`
    + (passed ? `${GREEN}全部通过${RESET}` : `${RED}${failures} 项未通过${RESET}`)
    + ` ${DIM}（${checks} 项断言）`
    + `\n最相近模板对：${conf.closest.a} / ${conf.closest.b}（d=${conf.closest.d.toFixed(4)}）${RESET}`,
  );
  process.exit(passed ? 0 : 1);
}

main();
