/**
 * S3 工作记忆自检（纯模块，不启浏览器）
 *
 * 分八节：
 *   A 衰减常数 —— 必须**真的**复用 gate.js 的 ttl / tau，不许另起一套
 *   B 最近 3 轮对话
 *   C last_seen —— 谁、多久前、当时在做什么、可见性、把握；看不见不许写动作
 *   D absence / pendingRecall —— 走开回来、余光瞥到、纯背后反证、TTL
 *   E prompt 上下文块 —— 记忆进 system prompt，且带「不许猜」的规矩
 *   F 回想模板 —— 每条都能过校验+编译零 warning、不确定措辞、不念 token
 *   G 触发状态机 —— 上升沿、沉默契约、冷却、TTL、开关不冒幽灵
 *   H 接线 —— brain 注入同一份记忆、日志回读
 *
 * 最重要的一条是 C/D 的**反证**：看不见期间哪怕引擎把 recognition
 * 误传成 ok，记忆里也不许多出动作；纯背后回来只说「走开了」，
 * 不许点名「你刚才在挥手」。少了这条，具身测试在记忆层就假了。
 *
 *   npm run memory:check
 */

import { readFileSync } from 'node:fs';
import { DEFAULTS } from '../src/perceive/gate.js';
import {
  createMemory, confidenceOf, MEMORY, CERTAINTY, ACTION_CN,
} from '../src/brain/memory.js';
import {
  RECALL_KIND, RECALL_TOKENS, recallPlan, recallVocabIssues, describeRecall,
} from '../src/brain/recall.js';
import { createRecallTrigger, RECALL_TRIGGER } from '../src/play/recallTrigger.js';
import { buildSystemPrompt, MEMORY_RULES } from '../src/brain/prompt.js';
import { createBrain } from '../src/brain/index.js';
import { createRecorder } from '../src/log/recorder.js';
import { ROLEPLAY_TOKENS } from '../src/play/roleplay.js';
import { PLAYER_ACTIONS } from '../src/play/gestureInput.js';
import { GESTURE_TOKENS } from '../src/compile/gestures.js';
import { validatePlan } from '../src/plan/validate.js';
import { compilePlan } from '../src/compile/compile.js';

const persona = JSON.parse(
  readFileSync(new URL('../prompts/persona.json', import.meta.url), 'utf8'),
);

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
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

/** 造一帧观测。recognition 形状与 pipeline.observe 一致 */
function obs(t, { seen = true, visibility = 'clear', reason = 'ok', sem = 'wave',
  ambiguous = false, heard = false, distance = 1.6 } = {}) {
  return {
    now: t,
    seen,
    visibility,
    heard,
    distance,
    recognition: reason === null ? null : { reason, sem, ambiguous, by: 'recognizer' },
    lastHit: null,
  };
}

/** 固定时钟的记忆，测试里所有 t 都由 observe/snapshot 显式给 */
const mem = (cfg = {}) => createMemory({ clock: () => 0, ...cfg });

/* ═════════════ A. 衰减常数：复用，不另起一套 ═════════════ */
section('A. 遗忘曲线复用 gate.js 的 ttl / tau');
{
  const m = mem();
  assert(m.config.ttl === DEFAULTS.ttl, `A1 memory.ttl 应等于 gate 的 ${DEFAULTS.ttl}，实际 ${m.config.ttl}`);
  assert(m.config.tau === DEFAULTS.tau, `A2 memory.tau 应等于 gate 的 ${DEFAULTS.tau}，实际 ${m.config.tau}`);
  assert(RECALL_TRIGGER.ttlSec === DEFAULTS.ttl, `A3 trigger.ttlSec 应等于 gate 的 ${DEFAULTS.ttl}`);
  assert(near(confidenceOf(0, DEFAULTS.tau, DEFAULTS.ttl), 1), 'A4 刚发生把握应为 1');
  assert(near(confidenceOf(DEFAULTS.tau, DEFAULTS.tau, DEFAULTS.ttl), Math.exp(-1)), 'A5 一个 tau 后应为 e^-1');
  assert(confidenceOf(DEFAULTS.ttl + 0.01, DEFAULTS.tau, DEFAULTS.ttl) === 0, 'A6 超过 ttl 必须彻底忘掉');
  assert(confidenceOf(-1) === 0 && confidenceOf(NaN) === 0, 'A7 非法 age 兜底');
  assert(confidenceOf(1) > confidenceOf(3) && confidenceOf(3) > confidenceOf(6), 'A8 把握随时间单调下降');
  // 和 gate.js memoryOf() 用的是同一个式子
  assert(near(confidenceOf(3, DEFAULTS.tau, DEFAULTS.ttl), Math.exp(-3 / DEFAULTS.tau)), 'A9 式子须与 gate.memoryOf 一致');
  assert(MEMORY.capacity === 3, 'A10 规划写死最近 3 轮');
}

/* ═════════════ B. 最近 3 轮对话 ═════════════ */
section('B. 最近 3 轮对话');
{
  const m = mem();
  for (let i = 1; i <= 5; i++) {
    m.pushTurn({ playerText: `第${i}句`, herText: `回${i}`, emotion: 'relaxed', at: i });
  }
  assert(m.snapshot(0).turns.length === 3, 'B1 容量必须是 3，多出来的要挤掉');
  assert(m.snapshot(0).turns[0].playerText === '第3句', 'B2 保留的应是最新的 3 条（从旧到新）');
  assert(m.snapshot(0).turns[2].playerText === '第5句', 'B3 最后一条是第 5 句');
  const lines = m.contextLines(0);
  assert(lines.some((l) => l.includes('最近 3 轮对话')), 'B4 上下文块要标明轮数');
  assert(lines.some((l) => l.includes('第3句')) && !lines.some((l) => l.includes('第2句')), 'B5 只进最近 3 轮');
  // 对话是她亲口说过的话，按容量而不是按 8 秒 TTL 过期
  assert(m.contextLines(100).some((l) => l.includes('第5句')), 'B6 对话轮次不该被感知 TTL 抹掉');
  const long = mem();
  long.pushTurn({ playerText: 'x'.repeat(200), herText: 'y'.repeat(200), at: 0 });
  assert(long.snapshot(0).turns[0].playerText.length <= 61, 'B7 长文本要裁剪，别把 prompt 撑爆');
  const r = mem();
  r.pushTurn({ playerText: 'a', herText: 'b', at: 0 });
  r.reset();
  assert(r.snapshot(0).turns.length === 0, 'B8 reset 要清空');
}

/* ═════════════ C. last_seen ═════════════ */
section('C. last_seen：谁 / 多久前 / 在做什么 / 可见性 / 把握');
{
  const m = mem();
  m.observe(obs(0, { visibility: 'clear', sem: 'wave' }));
  m.observe(obs(0.5, { visibility: 'clear', reason: 'none' }));
  m.observe(obs(1.0, { seen: false, visibility: 'out_of_fov', reason: 'gate' }));
  const s = m.snapshot(3.0).lastSeen;
  assert(s?.action === 'wave', `C1 应记住当时在 wave，实际 ${s?.action}`);
  assert(s?.actionCn === '挥手', 'C2 要给中文，不能把 token 念出来');
  assert(s?.certainty === CERTAINTY.OBSERVED, `C3 看得很清应记成 observed，实际 ${s?.certainty}`);
  assert(s?.visibility === 'clear', 'C4 要记住当时的可见性档位');
  assert(near(s?.distance, 1.6), 'C5 要记住距离');
  assert(s?.ageSec > 2, 'C6 要能算出「多久前」');
  assert(s?.confidence > 0 && s?.confidence < 1, 'C7 把握应随时间衰减');
  assert(m.snapshot(4.0).lastSeen.confidence < s.confidence, 'C8 越久把握越低');

  const expired = m.snapshot(DEFAULTS.ttl + 4).lastSeen;
  assert(expired.expired === true, 'C9 超过 ttl 要标记 expired');
  assert(m.contextLines(DEFAULTS.ttl + 4).some((l) => l.includes('记不清')), 'C10 过期后只说记不清，不许硬写细节');

  // 余光 / 半遮挡 / 在猜 → 只能算瞥到
  for (const [tag, extra] of [
    ['peripheral', { visibility: 'peripheral' }],
    ['partial', { visibility: 'partial' }],
    ['ambiguous', { ambiguous: true }],
  ]) {
    const g = mem();
    g.observe(obs(0, { ...extra, sem: 'wave' }));
    g.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
    assert(g.snapshot(2).lastSeen.certainty === CERTAINTY.GLIMPSED,
      `C11 ${tag} 只能算 glimpsed，实际 ${g.snapshot(2).lastSeen.certainty}`);
  }

  // 一段里先瞥到、后看清 → 升级；反过来不降级
  const up = mem();
  up.observe(obs(0, { visibility: 'peripheral', sem: 'wave' }));
  up.observe(obs(0.3, { visibility: 'clear', sem: 'wave' }));
  up.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  assert(up.snapshot(2).lastSeen.certainty === CERTAINTY.OBSERVED, 'C12 看清了要升级');
  const down = mem();
  down.observe(obs(0, { visibility: 'clear', sem: 'wave' }));
  down.observe(obs(0.3, { visibility: 'peripheral', sem: 'wave' }));
  down.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  assert(down.snapshot(2).lastSeen.certainty === CERTAINTY.OBSERVED, 'C13 已看清的不被后来的余光降级');

  /* ── 反证：看不见期间绝不写动作 ── */
  const blind = mem();
  blind.observe(obs(0, { seen: false, visibility: 'out_of_fov', reason: 'ok', sem: 'wave' }));
  blind.observe(obs(1, { seen: false, visibility: 'out_of_fov', reason: 'ok', sem: 'nod' }));
  blind.observe(obs(2, { seen: true, visibility: 'clear', reason: 'none' }));
  assert(blind.snapshot(3).lastSeen?.action === null || !blind.snapshot(3).lastSeen,
    'C14 看不见时哪怕误传 ok，也不许记住任何动作');
  assert(blind.pendingRecall?.sem === null, 'C15 纯背后回来不许点名动作');
  assert(blind.pendingRecall?.kind === RECALL_KIND.RETURNED, 'C16 纯背后回来只说「走开了」');

  // 听觉只写「有动静」，不推断是什么
  const h = mem();
  h.observe(obs(0, { seen: false, visibility: 'out_of_fov', heard: true, reason: null }));
  h.observe(obs(2, { seen: true, visibility: 'clear', reason: 'none' }));
  assert(h.pendingRecall?.heard === true, 'C17 要记住期间听见了动静');
  assert(h.pendingRecall?.sem === null, 'C18 听见动静 ≠ 知道是什么动作');

  // lastHit 兜底：动作播完 recognition 回落成 none 时仍能记住
  const hit = mem();
  hit.observe({
    ...obs(0, { visibility: 'clear', reason: 'none' }),
    lastHit: { sem: 'wave', ageSec: 0.4, ambiguous: false, visibility: 'clear' },
  });
  hit.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  assert(hit.snapshot(2).lastSeen?.action === 'wave', 'C19 低帧率下用 lastHit 兜住刚播完的动作');
  const stale = mem();
  stale.observe({
    ...obs(0, { visibility: 'clear', reason: 'none' }),
    lastHit: { sem: 'wave', ageSec: 9, ambiguous: false },
  });
  stale.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  assert(stale.snapshot(2).lastSeen?.action === null, 'C20 过期的 lastHit 不许污染记忆');

  /* ── 起手误判回归（真浏览器 memory-e2e【2】抓到的）──
   * 识别器 2 帧起手会把 wave 判成 raise_hand，之后改口。
   * 记忆层若把瞬时结论写死，就会记成「好像在举手」；
   * lastHit 作为最终结论必须能覆盖它，但可见性不能跟着升级。 */
  const corrected = mem();
  corrected.observe({
    ...obs(0, { visibility: 'peripheral', reason: 'ok', sem: 'raise_hand' }),
    lastHit: { sem: 'raise_hand', ageSec: 0.1, ambiguous: false, visibility: 'peripheral' },
  });
  corrected.observe({
    ...obs(0.4, { visibility: 'peripheral', reason: 'no-match' }),
    lastHit: { sem: 'wave', ageSec: 0.1, ambiguous: false, visibility: 'peripheral' },
  });
  corrected.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  assert(corrected.snapshot(2).lastSeen?.action === 'wave',
    'C21 lastHit 的最终结论要覆盖起手误判，不能记成举手');
  assert(corrected.snapshot(2).lastSeen?.certainty === CERTAINTY.GLIMPSED,
    'C22 覆盖动作不许顺手把余光升级成看清');
}

/* ═════════════ D. absence / pendingRecall ═════════════ */
section('D. 走开回来 / 余光瞥到 / TTL / 让位');
{
  const m = mem();
  m.observe(obs(0, { visibility: 'clear', reason: 'none' }));
  m.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  assert(m.snapshot(2).absence !== null, 'D1 看不见要开一段 absence');
  m.observe(obs(4, { seen: true, visibility: 'clear', reason: 'none' }));
  const pr = m.pendingRecall;
  assert(pr?.kind === RECALL_KIND.RETURNED, `D2 走开回来应是 returned，实际 ${pr?.kind}`);
  assert(near(pr?.awaySec, 3), `D3 走开时长应是 3s，实际 ${pr?.awaySec}`);
  assert(near(pr?.confidence, Math.exp(-3 / DEFAULTS.tau), 0.002), 'D4 把握按离开时长衰减');
  assert(m.snapshot(4).absence === null, 'D5 回来后 absence 要关掉');

  // 太短的离开不算「走开」（teleport 抖动不该触发感慨）
  const quick = mem();
  quick.observe(obs(0, { reason: 'none' }));
  quick.observe(obs(0.2, { seen: false, visibility: 'out_of_fov' }));
  quick.observe(obs(0.4, { seen: true, reason: 'none' }));
  assert(quick.pendingRecall === null, 'D6 离开不足 minAwaySec 不该结算回想');

  // 余光瞥到过 → 回来才敢用疑问句提那个动作
  const g = mem();
  g.observe(obs(0, { visibility: 'peripheral', sem: 'wave' }));
  g.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  g.observe(obs(3, { seen: true, visibility: 'clear', reason: 'none' }));
  assert(g.pendingRecall?.kind === RECALL_KIND.GLIMPSE, 'D7 瞥到过应走 glimpse');
  assert(g.pendingRecall?.sem === 'wave', 'D8 要带上那个动作');
  assert(g.pendingRecall?.certainty === CERTAINTY.GLIMPSED, 'D9 必须标成没看清');
  assert(g.pendingRecall?.confidence > 0.5, 'D10 离开 2s 把握仍过半');

  // 一次性消费 + TTL + 让位
  assert(g.takeRecall(3)?.kind === RECALL_KIND.GLIMPSE, 'D11 takeRecall 能取到');
  assert(g.takeRecall(3) === null, 'D12 一次重新看见最多提一次');
  const old = mem();
  old.observe(obs(0, { reason: 'none' }));
  old.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  old.observe(obs(4, { seen: true, reason: 'none' }));
  assert(old.takeRecall(4 + DEFAULTS.ttl + 1) === null, 'D13 待回想超过 ttl 就当忘了');
  const yieldMem = mem();
  yieldMem.observe(obs(0, { reason: 'none' }));
  yieldMem.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  yieldMem.observe(obs(4, { seen: true, reason: 'none' }));
  yieldMem.clearRecall();  // 模拟 S2.5 反射抢到话
  assert(yieldMem.pendingRecall === null, 'D14 反射抢到话后回想必须结清');
  assert(yieldMem.takeRecall(4) === null, 'D15 结清后不许下一帧再补一句');

  // contextLines 要写清「此刻没看见你」
  const abs = mem();
  abs.observe(obs(0, { reason: 'none' }));
  abs.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  assert(abs.contextLines(4).some((l) => l.includes('此刻没看见你')), 'D16 上下文块要有 absence');
}

/* ═════════════ E. prompt 上下文块 ═════════════ */
section('E. 记忆进 brain/prompt.js 的上下文块');
{
  const m = mem();
  m.pushTurn({ playerText: '你好', herText: '嗯，你来了。', at: 0 });
  m.observe(obs(0, { visibility: 'peripheral', sem: 'wave' }));
  m.observe(obs(1, { seen: false, visibility: 'out_of_fov' }));
  const lines = m.contextLines(3);
  const sys = buildSystemPrompt(persona, { memory: lines, turnId: 7 });
  assert(sys.includes('## 你记得的事'), 'E1 要有记忆块标题');
  assert(sys.includes('可能不完整，也可能记错'), 'E2 标题要先给模型一个不确定的框架');
  for (const l of lines) assert(sys.includes(l), `E3 每一行都要进 prompt：${l}`);
  assert(sys.includes('玩家「你好」'), 'E4 最近一轮对话要在里面');
  assert(sys.includes('上次看见你'), 'E5 last_seen 要在里面');
  assert(sys.includes('把握'), 'E6 要把把握百分比写进去');
  assert(sys.includes('没看清') || sys.includes('没瞧'), 'E7 余光要标注不确定');
  for (const r of MEMORY_RULES) assert(sys.includes(r), `E8 规矩不能丢：${r}`);
  assert(MEMORY_RULES.some((r) => r.includes('不要猜')), 'E9 必须有「没看见不许猜」');
  assert(MEMORY_RULES.some((r) => r.includes('疑问句')), 'E10 必须有「不确定只能疑问」');
  const bare = buildSystemPrompt(persona, {});
  assert(!bare.includes('## 你记得的事'), 'E11 没记忆时不渲染空块');
  assert(buildSystemPrompt(persona, { recentContext: ['旧接口'] }).includes('## 最近发生的事'),
    'E12 旧 recentContext 接口保持兼容');
  assert(sys.includes('planSpecForPrompt') === false, 'E13 不该把函数名漏进 prompt');
}

/* ═════════════ F. 回想模板 ═════════════ */
section('F. 回想台词 → 合法计划 → 可编译');
{
  assert(recallVocabIssues().length === 0, `F1 词表有问题：${recallVocabIssues().join('; ')}`);
  assert(RECALL_TOKENS.every((s) => GESTURE_TOKENS.includes(s)), 'F2 用到的动作都在编译器词表里');
  assert(Object.keys(ACTION_CN).sort().join() === [...new Set([...PLAYER_ACTIONS.map(a=>a.token), ...ROLEPLAY_TOKENS])].sort().join(), 'F3 中文动作表要覆盖所有玩家动作');
  for (const a of PLAYER_ACTIONS) assert(!!ACTION_CN[a.token], `F4 缺中文名：${a.token}`);

  const cases = [
    { kind: RECALL_KIND.RETURNED, awaySec: 3, confidence: 0.5 },
    { kind: RECALL_KIND.RETURNED, awaySec: 3, confidence: 0.5, sem: 'wave' }, // 契约反证
    { kind: RECALL_KIND.GLIMPSE, sem: 'wave', confidence: 0.8 },
    { kind: RECALL_KIND.GLIMPSE, sem: 'nod', confidence: 0.9 },
    { kind: RECALL_KIND.GLIMPSE, sem: 'wave', confidence: 0.2 }, // 不敢认
    { kind: RECALL_KIND.GLIMPSE, sem: 'unknown_token', confidence: 0.9 },
    { kind: '不认识的类别', sem: null, confidence: 1 },
  ];
  const allText = [];
  for (const d of cases) {
    const tag = `${d.kind}/${d.sem ?? '—'}/${d.confidence}`;
    for (const rnd of [() => 0, () => 0.99]) {
      const { plan, label, text, kind } = recallPlan(d, 0, rnd);
      const v = validatePlan(plan);
      assert(v.ok, `F5 ${tag} 校验不通过：${v.errors.join('; ')}`);
      assert(v.warnings.length === 0, `F6 ${tag} 不该有 warning：${v.warnings.join('; ')}`);
      const c = compilePlan(v.plan);
      assert(c.warnings.length === 0, `F7 ${tag} 编译不该有 warning：${c.warnings.join('; ')}`);
      assert(c.gestures.length > 0, `F8 ${tag} 至少有一个动作`);
      assert(plan.turn_id === 0, `F9 ${tag} 回想不该冒充对话回合`);
      // 回想不许改写注视目标：rig 把 gaze 的目标点同时用作头颈跟踪的
      // desired，一个 'away' 就会把头拨走，进而让「视野跟头走」把玩家
      // 推出检测锥（circle:check 的 270° 稳定复现过）。
      assert(plan.gaze.every((g) => g.target === 'player'),
        `F9b ${tag} 回想不许用 away/down/up 改写注视目标`);
      assert(label && label !== '—', `F10 ${tag} 面板标签不能空`);
      assert(text.length > 0 && text.length <= 200, `F11 ${tag} 台词合法`);
      assert(/[看瞧见]/.test(text), `F12 ${tag} 台词要说明「看没看到」：${text}`);
      assert(!/wave|nod|shrug|thumbs_up|raise_hand|out_of_fov|peripheral/i.test(text),
        `F13 ${tag} 台词不许念内部 token：${text}`);
      allText.push(text);
    }
  }
  assert(allText.every((s) => !/wave|out_of_fov/i.test(s)), 'F14 全部台词都不含内部 token');

  // 「记忆 + 不确定」：点名动作必须带疑问句，且把握低时不点名
  const hi = recallPlan({ kind: RECALL_KIND.GLIMPSE, sem: 'wave', confidence: 0.8 }, 0, () => 0).text;
  assert(hi.includes('挥手'), `F15 把握够才敢点名动作：${hi}`);
  assert(/[？?]|吧|是不是/.test(hi), `F16 点名动作也必须是疑问句：${hi}`);
  assert(/没瞧|没看|不确/.test(hi), `F17 要把不确定来源说出来：${hi}`);
  const lo = recallPlan({ kind: RECALL_KIND.GLIMPSE, sem: 'wave', confidence: 0.2 }, 0, () => 0).text;
  assert(!Object.values(ACTION_CN).some((cn) => lo.includes(cn)), `F18 把握低不许点名动作：${lo}`);
  assert(/[？?]|是不是/.test(lo), `F19 低把握更要问：${lo}`);
  const ret = recallPlan({ kind: RECALL_KIND.RETURNED, sem: 'wave', confidence: 1 }, 0, () => 0).text;
  assert(!Object.values(ACTION_CN).some((cn) => ret.includes(cn)),
    `F20 【契约反证】纯视野外回来，哪怕误传了 sem 也不许提具体动作：${ret}`);
  assert(describeRecall({ kind: RECALL_KIND.RETURNED, awaySec: 3 }).includes('3.0'), 'F21 标签带时长');
}

/* ═════════════ G. 触发状态机 ═════════════ */
section('G. 什么时候说：上升沿 / 沉默 / 冷却 / TTL / 开关');
{
  const trig = createRecallTrigger();
  const rec = { kind: RECALL_KIND.RETURNED, at: 1.0, awaySec: 3 };
  assert(trig.update({ now: 1.0, seen: false, recall: rec }) === null, 'G1 看不见时绝对沉默');
  assert(trig.update({ now: 1.2, seen: true, recall: rec })?.kind === RECALL_KIND.RETURNED, 'G2 上升沿才说');
  assert(trig.update({ now: 1.4, seen: true, recall: rec }) === null, 'G3 一直看着不能念叨第二遍');
  assert(trig.update({ now: 1.6, seen: false, recall: rec }) === null, 'G4 再离开也不说');
  assert(trig.update({ now: 1.8, seen: true, recall: rec }) === null, 'G5 冷却期内不重复');
  assert(trig.update({ now: 4.0, seen: false, recall: rec }) === null, 'G6 冷却后再走开也沉默');
  assert(trig.update({ now: 4.2, seen: true, recall: rec }) !== null, 'G7 冷却过了才再说');

  const ttl = createRecallTrigger();
  assert(ttl.update({ now: 10, seen: false, recall: { at: 1 } }) === null, 'G8 先建立 prevSeen');
  assert(ttl.update({ now: 10.1, seen: true, recall: { at: 1 } }) === null,
    'G9 待回想超过 ttl 就当忘了');
  assert(ttl.update({ now: 10.15, seen: false, recall: { at: 10.1 } }) === null, 'G10a 先离开，制造新上升沿');
  assert(ttl.update({ now: 10.2, seen: true, recall: { at: 10.1 } }) !== null, 'G10 新的回想仍可触发');

  const off = createRecallTrigger();
  assert(off.update({ now: 1, seen: false, recall: rec, enabled: false }) === null, 'G11 关着不产出');
  assert(off.update({ now: 1.2, seen: true, recall: rec, enabled: false }) === null, 'G12 关着仍要推进 prevSeen');
  // 关键：重新打开时没有上升沿 → 不冒幽灵
  assert(off.update({ now: 1.4, seen: true, recall: rec, enabled: true }) === null,
    'G13 开关重新打开不该冒出几秒前的幽灵回想');
  off.reset();
  assert(off.state.prevSeen === false, 'G14 reset 要清边沿');
  assert(off.state.cooldownSec === RECALL_TRIGGER.cooldownSec, 'G15 冷却常数可读');
}

/* ═════════════ H. 接线：brain / 日志 ═════════════ */
section('H. 接线：同一份记忆 / 日志可回读');
{
  const shared = mem();
  const brain = createBrain({ persona, memory: shared, mode: 'mock', onStatus: () => {} });
  assert(brain.memoryStore === shared, 'H1 brain 必须用注入的同一个实例');
  await brain.think('你好');
  assert(shared.snapshot(0).turns.length === 1, 'H2 mock 模式也要记对话轮次（记忆不属于某一种大脑）');
  assert(shared.snapshot(0).turns[0].playerText === '你好', 'H3 记的是玩家原话');
  assert(brain.memory.some((l) => l.includes('你好')), 'H4 brain.memory 返回 prompt 上下文行');
  assert(brain.memoryState.ttl === DEFAULTS.ttl, 'H5 memoryState 能给面板/日志读');
  await brain.think('真的吗');
  await brain.think('谢谢');
  await brain.think('再见');
  assert(shared.snapshot(0).turns.length === 3, 'H6 4 轮后仍只留 3 轮');

  const recorder = createRecorder();
  const snap = shared.snapshot(0);
  recorder.push({ turnId: 1, playerText: '你好', plan: null, validation: { ok: true }, memory: snap });
  const parsed = JSON.parse(recorder.toJSONL().split('\n')[0]);
  assert(parsed.memory?.turns?.length === 3, 'H7 日志里要带工作记忆快照');
  assert(parsed.memory.ttl === DEFAULTS.ttl, 'H8 日志能回答「当时按什么速率忘的」');
}

/* ═════════════ 汇总 ═════════════ */
console.log(`\n${'─'.repeat(60)}`);
if (failures.length) {
  console.log(`${RED}✗ ${failures.length} 项不通过${RESET}：\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
} else {
  console.log(`${GREEN}✓ S3 记忆自检通过：${pass} 项${RESET} ${DIM}（衰减复用 / 3 轮 / last_seen / 沉默反证 / prompt / 回想模板 / 触发 / 接线）${RESET}`);
}
