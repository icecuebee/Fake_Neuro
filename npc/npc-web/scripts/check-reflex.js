/**
 * 感知反射自检（纯模块，不启浏览器）
 *
 * 分三块：
 *   A 模板能不能真的播 —— 每个决策生成的 plan 都要过 validatePlan + compilePlan，
 *     而且**零 warning**。warning 不是小事：通道重叠会让她摆出怪姿势，
 *     而反射每几秒就触发一次，一条 warning 会被放大成常态。
 *   B 触发状态机 —— 边沿去重、连按两次、沉默、后知后觉、不抢答。
 *   C 契约 —— 最重要的一条：看不见的当下不许有任何反应。
 *
 * 为什么 C 单独成节：前面所有「她认不认得」的验收都是正向的，
 * 只有这条是反证。它一旦挂了，整套具身测试就变成「她其实什么都知道」。
 *
 *   npm run react:check
 */

import {
  REFLEX_KIND,
  REFLEX_TOKENS,
  describeReflex,
  reactionPlan,
  reflexVocabIssues,
} from '../src/brain/reflex.js';
import { createReaction, REACTION } from '../src/play/reaction.js';
import { GESTURE_TOKENS } from '../src/compile/gestures.js';
import { PLAYER_ACTIONS } from '../src/play/gestureInput.js';
import { validatePlan } from '../src/plan/validate.js';
import { compilePlan } from '../src/compile/compile.js';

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

/** 造一帧观测 */
function obs(now, { seen = true, visibility = 'clear', reason = 'ok', sem = 'wave',
  ambiguous = false, epoch = 1, token = 'wave', active = true } = {}) {
  return {
    now,
    seen,
    visibility,
    recognition: reason === null ? null : { reason, sem, ambiguous, by: 'recognizer' },
    gesture: epoch === null ? null : { token, epoch, active },
  };
}

/**
 * 模拟「识别器连续若干帧给出同一个 ok」，返回最后一次触发的决策。
 * 反射现在要求结论稳定（REACTION.confirmSec），单帧 ok 不再算数。
 */
function confirmed(r, { t0 = 1.0, epoch = 1, sem = 'wave', ambiguous = false,
  step = 0.1, n = 5, active = true } = {}) {
  let out = null;
  for (let i = 0; i < n; i++) {
    const d = r.update(obs(t0 + i * step, { epoch, reason: 'ok', sem, ambiguous, active }));
    if (d) out = d;
  }
  return out;
}

/* ═════════════ A. 模板：每一条都必须能播 ═════════════ */
section('A. 模板 → 合法计划 → 可编译');
{
  assert(reflexVocabIssues().length === 0, `A1 词表有问题：${reflexVocabIssues().join('; ')}`);
  assert(REFLEX_TOKENS.every((s) => GESTURE_TOKENS.includes(s)), 'A2 反射用到的动作都在编译器词表里');

  // 玩家能按的 5 个动作，每一个都要有回声（否则按了键她没动作）
  for (const a of PLAYER_ACTIONS) {
    const r = reactionPlan({ kind: REFLEX_KIND.RECOGNIZED, sem: a.token }, 0, () => 0);
    assert(r.kind === REFLEX_KIND.RECOGNIZED, `A3 ${a.token} 必须走回声表，实际 ${r.kind}`);
    assert(r.plan.timeline.length > 0, `A4 ${a.token} 的回声必须有动作`);
  }

  const cases = [
    ...PLAYER_ACTIONS.map((a) => ({ kind: REFLEX_KIND.RECOGNIZED, sem: a.token })),
    { kind: REFLEX_KIND.UNSURE, sem: 'thumbs_up' },
    { kind: REFLEX_KIND.VAGUE, sem: 'wave' },
    { kind: REFLEX_KIND.MISSED_LATE, sem: 'wave' },
  ];

  for (const d of cases) {
    const tag = `${d.kind}/${d.sem}`;
    for (const rnd of [() => 0, () => 0.99]) {
      const { plan, label, text } = reactionPlan(d, 0, rnd);
      const v = validatePlan(plan);
      assert(v.ok, `A5 ${tag} 校验不通过：${v.errors.join('; ')}`);
      assert(v.warnings.length === 0, `A6 ${tag} 不该有 warning：${v.warnings.join('; ')}`);
      const c = compilePlan(v.plan);
      assert(c.warnings.length === 0, `A7 ${tag} 编译不该有 warning：${c.warnings.join('; ')}`);
      assert(c.gestures.length > 0, `A8 ${tag} 编译后至少有一个动作`);
      assert(c.durationMs > 0, `A9 ${tag} 时长必须 >0`);
      assert(typeof text === 'string' && text.length > 0 && text.length <= 200, `A10 ${tag} 台词合法`);
      assert(plan.turn_id === 0, `A11 ${tag} 反射不该冒充对话回合（turn_id 应为 0）`);
      assert(label && label !== '—', `A12 ${tag} 面板标签不能是空`);
      assert(plan.timeline.every((e) => GESTURE_TOKENS.includes(e.sem)), `A13 ${tag} timeline 用了非法 token`);
    }
  }

  // 台词必须真的回答「看没看到」—— 用户这次的需求就是这一句。
  // 每一条都含 看 / 瞧 / 见 之一，且不许把内部 token 念出来。
  const allLines = [];
  for (const a of PLAYER_ACTIONS) allLines.push(...[0, 0.99].map((v) => reactionPlan({ kind: REFLEX_KIND.RECOGNIZED, sem: a.token }, 0, () => v).text));
  for (const k of [REFLEX_KIND.UNSURE, REFLEX_KIND.VAGUE, REFLEX_KIND.MISSED_LATE]) {
    allLines.push(...[0, 0.99].map((v) => reactionPlan({ kind: k, sem: 'wave' }, 0, () => v).text));
  }
  assert(allLines.every((s) => /[看瞧见]/.test(s)), `A14 每条台词都要回答"看没看到"：${allLines.filter((s) => !/[看瞧见]/.test(s)).join(' / ')}`);
  assert(
    allLines.every((s) => !/wave|nod|shrug|thumbs_up|raise_hand|out_of_fov|peripheral/i.test(s)),
    'A15 台词里不许出现内部 token —— 那是给开发者看的，不是给人听的',
  );
  assert(new Set(allLines).size >= 10, `A16 台词要有变化，实际只有 ${new Set(allLines).size} 种`);

  // 换真输入之后可能认出词表外的动作：不能崩，退回「没看懂」
  const unknown = reactionPlan({ kind: REFLEX_KIND.RECOGNIZED, sem: 'dab' }, 0, () => 0);
  assert(unknown.kind === REFLEX_KIND.VAGUE, 'A17 认出未知动作应退回 vague，不是崩掉');
  assert(validatePlan(unknown.plan).ok, 'A18 退回的计划仍要合法');

  // 纯函数：不修改入参
  const d = { kind: REFLEX_KIND.RECOGNIZED, sem: 'wave', epoch: 7 };
  const snapshot = JSON.stringify(d);
  reactionPlan(d);
  assert(JSON.stringify(d) === snapshot, 'A19 reactionPlan 不能改传入的决策对象');

  // 看着玩家：认出时必须回看；后知后觉要先往别处找再转回来
  const rec = reactionPlan({ kind: REFLEX_KIND.RECOGNIZED, sem: 'wave' }, 0, () => 0).plan;
  assert(rec.gaze[0].target === 'player', 'A20 认出时视线要回到玩家身上');
  const late = reactionPlan({ kind: REFLEX_KIND.MISSED_LATE, sem: 'wave' }, 0, () => 0).plan;
  assert(late.gaze[0].target === 'away' && late.gaze[1].target === 'player',
    'A21 后知后觉的视线要「先往别处找、再转回来」');
}

/* ═════════════ B. 状态机：什么时候该开口 ═════════════ */
section('B. 触发边沿与去重');
{
  const r = createReaction();

  // 站着不动、看得见：不该打扰
  assert(r.update(obs(0, { epoch: null, reason: 'static', sem: 'none' })) === null, 'B1 没起播就不该有反应');
  assert(r.update(obs(0.1, { epoch: null, reason: 'static', sem: 'none' })) === null, 'B2 连续静止仍然不反应');

  // 单帧 ok 只是「起手」，不许演（见 D 节的实测序列）
  const first = r.update(obs(0.9, { epoch: 1, reason: 'ok', sem: 'wave' }));
  assert(first === null, 'B3 单帧 ok 不该触发 —— 识别器在起手阶段会改口');
  assert(r.state.candidate?.sem === 'wave', 'B4 但要先把结论记进确认队列');

  // 稳定之后才认出
  const d1 = confirmed(r, { t0: 1.0, epoch: 1, sem: 'wave' });
  assert(d1?.kind === REFLEX_KIND.RECOGNIZED && d1.sem === 'wave', `B5 稳定后 → recognized，实际 ${JSON.stringify(d1)}`);
  assert(d1.visibility === 'clear', 'B6 决策要把可见性带出去给面板');

  // 同一次起播后面连续十几帧都是 ok：只能回一次
  let dup = 0;
  for (let i = 1; i <= 20; i++) {
    if (r.update(obs(2.0 + i / 60, { epoch: 1, reason: 'ok', sem: 'wave' }))) dup += 1;
  }
  assert(dup === 0, `B7 同 epoch 不能重复触发，实际又触发了 ${dup} 次`);

  // 连按第二次：新 epoch，应该再回一次
  const d2 = confirmed(r, { t0: 3.0, epoch: 2, sem: 'nod' });
  assert(d2?.kind === REFLEX_KIND.RECOGNIZED && d2.sem === 'nod', 'B8 连按两次要回两次（epoch 换边）');

  // 在猜
  const d3 = confirmed(r, { t0: 5.0, epoch: 3, sem: 'thumbs_up', ambiguous: true });
  assert(d3?.kind === REFLEX_KIND.UNSURE, `B9 ambiguous → unsure，实际 ${d3?.kind}`);

  // 起播时看不见：沉默，但记账
  const r2 = createReaction();
  assert(r2.update(obs(0, { seen: false, visibility: 'out_of_fov', epoch: 1, reason: 'out_of_fov', sem: null })) === null,
    'B10 看不见的当下必须沉默');
  assert(r2.state.pendingMiss?.sem === 'wave', 'B11 但要记住「刚才有一次没被看见的动作」');
  let silent = 0;
  for (let i = 1; i <= 30; i++) {
    if (r2.update(obs(i / 10, { seen: false, visibility: 'out_of_fov', epoch: 1, reason: 'out_of_fov', sem: null, active: false }))) silent += 1;
  }
  assert(silent === 0, `B12 一直看不见就一直沉默，实际冒出 ${silent} 次反应`);

  // 重新看见：补一句
  const d4 = r2.update(obs(3.2, { seen: true, visibility: 'clear', epoch: 1, reason: 'static', sem: 'none', active: false }));
  assert(d4?.kind === REFLEX_KIND.MISSED_LATE, `B13 seen 上升沿 → 后知后觉，实际 ${d4?.kind}`);
  assert(r2.state.pendingMiss === null, 'B14 补完话那笔账要结清');

  // 一转头就认出了动作：不该再啰嗦「刚才没瞧见」
  const r3 = createReaction();
  r3.update(obs(0, { seen: false, visibility: 'out_of_fov', epoch: 1, reason: 'out_of_fov', sem: null }));
  const d5 = confirmed(r3, { t0: 2.0, epoch: 2, sem: 'wave' });
  assert(d5?.kind === REFLEX_KIND.RECOGNIZED, `B15 认出优先于补话，实际 ${d5?.kind}`);

  // 过期就不提了
  const r4 = createReaction();
  r4.update(obs(0, { seen: false, visibility: 'out_of_fov', epoch: 1, reason: 'out_of_fov', sem: null }));
  const d6 = r4.update(obs(REACTION.missTtlSec + 1, { seen: true, visibility: 'clear', epoch: 1, reason: 'static', sem: 'none', active: false }));
  assert(d6?.kind !== REFLEX_KIND.MISSED_LATE, 'B16 过了 TTL 不该再翻旧账');

  // 动作还在播时不许抢答「没看懂」
  const r5 = createReaction();
  let early = 0;
  for (let i = 0; i < 20; i++) {
    if (r5.update(obs(i / 10, { epoch: 1, reason: 'no-match', sem: 'unknown', active: true }))) early += 1;
  }
  assert(early === 0, `B17 active=true 时不抢答，实际 ${early} 次`);

  // 播完 + settle → 没看懂
  let vague = null;
  for (let i = 20; i < 40; i++) {
    const d = r5.update(obs(i / 10, { epoch: 1, reason: 'no-match', sem: 'unknown', active: false }));
    if (d) vague = d;
  }
  assert(vague?.kind === REFLEX_KIND.VAGUE, `B18 播完且一直 no-match → vague，实际 ${vague?.kind}`);
  assert(r5.update(obs(5.0, { epoch: 1, reason: 'no-match', sem: 'unknown', active: false })) === null,
    'B19 vague 同 epoch 只给一次');

  // 认出过之后，动作播完不再补 vague
  const r6 = createReaction();
  confirmed(r6, { t0: 1.0, epoch: 1, sem: 'wave' });
  assert(r6.update(obs(2.0, { epoch: 1, reason: 'no-match', sem: 'unknown', active: false })) === null,
    'B20 已经回声了就别再说「没看懂」');

  // 一次起播没看见，之后在正面又做了新动作：新账优先
  const r7 = createReaction();
  r7.update(obs(0, { seen: false, visibility: 'out_of_fov', epoch: 1, reason: 'out_of_fov', sem: null }));
  r7.update(obs(1.0, { seen: true, visibility: 'clear', epoch: 1, reason: 'static', sem: 'none', active: false }));
  const d7 = confirmed(r7, { t0: 2.0, epoch: 2, sem: 'shrug' });
  assert(d7?.kind === REFLEX_KIND.RECOGNIZED, `B21 新动作该正常回声，实际 ${d7?.kind}`);
  assert(r7.state.pendingMiss === null, 'B22 认出后旧账要清掉，不能事后又补一句');

  // 冷却：补话类不能连着来
  const r8 = createReaction();
  r8.update(obs(0, { seen: false, visibility: 'out_of_fov', epoch: 1, reason: 'out_of_fov', sem: null }));
  const c1 = r8.update(obs(2.0, { seen: true, visibility: 'clear', epoch: 1, reason: 'static', sem: 'none', active: false }));
  assert(c1?.kind === REFLEX_KIND.MISSED_LATE, 'B23 第一次补话成功');
  r8.update(obs(2.1, { seen: false, visibility: 'out_of_fov', epoch: 2, reason: 'out_of_fov', sem: null }));
  const c2 = r8.update(obs(2.2, { seen: true, visibility: 'clear', epoch: 2, reason: 'static', sem: 'none', active: false }));
  assert(c2 === null, `B24 冷却内不重复补话，实际 ${c2?.kind}`);

  // reset
  r8.reset();
  assert(r8.state.pendingMiss === null && r8.state.lastEpoch === null, 'B25 reset 清干净');
  assert(r8.state.candidate === null, 'B26 reset 也要清掉确认队列');
  assert(r8.update(obs(0, { epoch: null, reason: 'static', sem: 'none' })) === null, 'B24 reset 后回到初始状态');
}

/* ═════════════ D. 稳定确认：识别器改口时不许抢答 ═════════════ */
section('D. 稳定确认（真浏览器实测序列回归）');
{
  // 数据来自 tmp/react-diag：软渲染下按 1 挥手，识别器先把起手姿势
  // 认成 raise_hand（conf 0.998），中间抖两帧 no-match，0.685s 才改口 wave。
  // 这个序列一旦挂了，她就会当着人的面回一个错动作，还锁死整次起播。
  const r = createReaction();
  const seq = [
    [0.118, 'pending', null],
    [0.362, 'ok', 'raise_hand'],
    [0.464, 'no-match', 'unknown'],
    [0.478, 'no-match', 'unknown'],
    [0.685, 'ok', 'wave'],
    [0.716, 'ok', 'wave'],
    [0.972, 'ok', 'wave'],
    [0.977, 'ok', 'wave'],
    [1.084, 'ok', 'wave'],
  ];
  const fired = [];
  for (const [t, reason, sem] of seq) {
    const d = r.update(obs(t, { epoch: 1, reason, sem, token: 'wave', active: true }));
    if (d) fired.push({ t, ...d });
  }
  assert(fired.length === 1, `D1 整段只该回一次，实际 ${fired.length} 次`);
  assert(fired[0]?.sem === 'wave', `D2 必须回声最终稳定的 wave，实际 ${fired[0]?.sem}（抢答成起手误判了）`);
  assert(fired[0]?.kind === REFLEX_KIND.RECOGNIZED, 'D3 且是 recognized');
  assert((fired[0]?.t ?? 0) >= 0.685, 'D4 不该早于识别器改口的时刻');

  // 短动作（nod 只有 0.55s，低帧率下凑不满 confirmSec）：
  // 动作播完就是最终结论，必须能兜底触发，不能永远沉默。
  const r2 = createReaction();
  const shortAct = r2.update(obs(0.1, { epoch: 2, reason: 'ok', sem: 'nod', active: false }));
  assert(shortAct?.sem === 'nod', `D5 短动作播完要能回声，实际 ${JSON.stringify(shortAct)}`);

  // 中途 no-match 抖动不重置确认队列（否则识别器一抖就永远确认不了）
  const r3 = createReaction();
  r3.update(obs(1.0, { epoch: 3, reason: 'ok', sem: 'wave' }));
  r3.update(obs(1.1, { epoch: 3, reason: 'no-match', sem: 'unknown' }));
  assert(r3.state.candidate?.sem === 'wave', 'D6 中途抖动不该把结论抹掉');

  // 但也不能拿一个陈旧印象去回应
  const r4 = createReaction();
  r4.update(obs(1.0, { epoch: 4, reason: 'ok', sem: 'wave' }));
  r4.update(obs(1.0 + REACTION.confirmStaleSec + 0.1, { epoch: 4, reason: 'static', sem: 'none', active: true }));
  assert(r4.state.candidate === null, 'D7 太久没再见到该结论就作废');

  // 2026-11-25 第二次踩：场上多一具等身人形后软渲染掉到 ~2fps，
  // 帧间隔 0.33s。起手误判 raise_hand 连出 2 帧，时间差 0.33s 就已经
  // 跨过 confirmSec(0.22) —— 纯时间门槛会抢答成错动作并锁死 epoch，
  // 后面改口成 wave 再也说不出口（avatar:e2e 当场抓到）。
  const r5 = createReaction();
  const lowFps = [
    [0.00, 'ok', 'raise_hand'],
    [0.33, 'ok', 'raise_hand'],
    [0.66, 'ok', 'wave'],
    [0.99, 'ok', 'wave'],
    [1.32, 'ok', 'wave'],
    [1.65, 'ok', 'wave'],
  ];
  const firedLow = [];
  for (const [t, reason, sem] of lowFps) {
    const d = r5.update(obs(t, { epoch: 9, reason, sem, token: 'wave', active: true }));
    if (d) firedLow.push({ t, ...d });
  }
  assert(firedLow.length === 1, `D8 低帧率整段只该回一次，实际 ${firedLow.length} 次`);
  assert(firedLow[0]?.sem === 'wave', `D9 低帧率也必须回声 wave，实际 ${firedLow[0]?.sem}（2 帧起手误判抢答了）`);
  assert((firedLow[0]?.t ?? 0) >= 1.32, 'D10 至少要等 wave 攒够 3 帧才开口');
}

/* ═════════════ C. 契约与异常输入 ═════════════ */
section('C. 契约：看不见 = 什么都没有');
{
  // 把所有「看不见」的档位 + 所有识别理由码扫一遍，一次反应都不许有
  const r = createReaction();
  let leaks = 0;
  const unseen = ['occluded', 'out_of_fov', 'too_far', 'too_close'];
  const reasons = ['ok', 'no-match', 'pending', 'static', 'empty', 'no-entity'];
  for (const vis of unseen) {
    for (const reason of reasons) {
      for (let i = 0; i < 8; i++) {
        const d = r.update(obs(10 + i / 10, {
          seen: false, visibility: vis, epoch: 1, reason, sem: reason === 'ok' ? 'wave' : null, active: i < 4,
        }));
        if (d) leaks += 1;
      }
    }
  }
  assert(leaks === 0, `C1 看不见时漏出了 ${leaks} 次反应 —— 她不该知道视野外发生了什么`);

  // 没有起播事件，就算门控/识别器怎么变也不该开口
  const r2 = createReaction();
  let idle = 0;
  for (let i = 0; i < 60; i++) {
    if (r2.update(obs(i / 10, { epoch: null, reason: i % 2 ? 'ok' : 'static', sem: i % 2 ? 'wave' : 'none' }))) idle += 1;
  }
  assert(idle === 0, `C2 玩家没做动作就不该被搭话，实际 ${idle} 次`);

  // 异常输入不崩
  const r3 = createReaction();
  const weird = [
    { now: NaN, seen: true, visibility: null, recognition: null, gesture: null },
    { now: -1, seen: undefined, visibility: undefined, recognition: {}, gesture: {} },
    { now: 1, seen: true, visibility: 'clear', recognition: { reason: 'ok', sem: null }, gesture: { epoch: NaN } },
    { now: 1, seen: true, visibility: 'clear', recognition: null, gesture: { token: 'wave', epoch: 1, active: true } },
  ];
  for (const w of weird) {
    let threw = false;
    try { r3.update(w); } catch { threw = true; }
    assert(!threw, `C3 异常输入不能崩：${JSON.stringify(w)}`);
  }

  assert(describeReflex(null) === '—', 'C4 空决策的标签是 —');
  assert(describeReflex({ kind: 'wat' }) === '—', 'C5 未知 kind 不瞎写标签');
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
console.log(`${DIM}  反射层：说了什么 / 什么时候说 / 看不见就沉默${RESET}`);
