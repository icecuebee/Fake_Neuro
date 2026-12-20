/**
 * 感知管线自检（S2）
 *
 * 这一层的全部价值是**把两种"没反应"分开**：
 *
 *   看不见      → sem=null，by='gate'，reason='out_of_fov'
 *   看见但没认   → sem=null，by='recognizer'，reason='no-match'
 *   看见但没动   → sem='none'，by='recognizer'
 *
 * 这三行在日志里必须长得不一样。混成一种，事后就没法回答
 * "她当时到底是没看，还是没看懂"——而那正是具身测试要问的问题。
 *
 *   node scripts/check-pipeline.js
 */

import { createPipeline, BY, GATE_REFUSAL } from '../src/perceive/pipeline.js';
import { compilePlan, sampleCompiled } from '../src/compile/compile.js';
import { GESTURES, resolveAmp } from '../src/compile/gestures.js';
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
function section(title) {
  console.log(`\n${title}`);
}

/**
 * gate 三组探针全通时给出的骨名（同 gate.js 的 PROBES）。
 * 必须是 **VRM 规范骨名** —— 这里写 'shoulders' 的话，
 * 和真实骨骼 rightShoulder 对不上，耸肩会被误判成"看不见肩"。
 * `check-gate` 的 F 节拿词表反查这件事。
 */
const ALL_BONES = [
  'head', 'neck',
  'spine', 'chest', 'leftShoulder', 'rightShoulder', 'hips',
  'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand',
];

/** 造一帧 gate 输出。只保留管线关心的字段 */
function gateFrame({
  seen = true,
  visibility = VISIBILITY.CLEAR,
  visibleBones = ALL_BONES,
  t = 0,
  id = 'player_1',
  withEntity = true,
} = {}) {
  return {
    t,
    entities: withEntity
      ? [{ id, visibility, seen, distance: 1.4, occludedRatio: seen ? 0 : 1, visibleBones }]
      : [],
  };
}

/** 生成某个 token 的骨骼帧序列（和玩家动作源同一条路径） */
function framesOf(token, { fps = 30, seed = 7 } = {}) {
  const def = GESTURES[token];
  const plan = {
    turn_id: 1,
    intent: 'observe',
    self_check: { want_to_convey: ['observe'] },
    utterance: { text: '' },
    timeline: [{ t0: 0, dur: def.dur, ch: def.ch, sem: token, amp: resolveAmp('medium') }],
  };
  const compiled = compilePlan(plan, { seed });
  const n = Math.max(2, Math.round(def.dur * fps));
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * def.dur;
    out.push({ t, bones: sampleCompiled(compiled, t * 1000).bones });
  }
  return { frames: out, dur: def.dur };
}

/** 把一串帧推给管线，返回最后一帧的时刻 */
function feed(pipe, frames, t0 = 0, epoch) {
  let t = t0;
  for (const f of frames) {
    t = t0 + f.t;
    pipe.push(f.bones, t, epoch);
  }
  return t;
}

/* ── A. 门控拒绝：看不见就不识别 ── */
section('A. 看不见 → 不识别（S2 的全部意义）');
{
  for (const vis of [VISIBILITY.OUT, VISIBILITY.OCCLUDED, VISIBILITY.FAR, VISIBILITY.CLOSE]) {
    const pipe = createPipeline();
    const { frames, dur } = framesOf('wave');
    const lastT = feed(pipe, frames);

    // 同样的帧、同样的时刻，只有门控说"看不见"
    const r = pipe.observe({ gateFrame: gateFrame({ seen: false, visibility: vis, t: lastT }) });
    assert(r.sem === null, `A1 ${vis}：应返回 null（不是 no-match），实际 ${r.sem}`);
    assert(r.by === BY.GATE, `A2 ${vis}：应由门控拒绝，实际 by=${r.by}`);
    assert(r.reason === vis, `A3 ${vis}：理由码应原样透传档位，实际 ${r.reason}`);
    assert(r.frames === 0, `A4 ${vis}：拒绝时不该报"用了几帧"，实际 ${r.frames}`);
    assert(dur > 0, 'A5 用例本身有效（动作有时长）');
  }
}

/* ── B. 看得见 → 认出来 ── */
section('B. 看得见就真的识别');
{
  for (const token of ['wave', 'nod', 'thumbs_up', 'raise_hand', 'shrug']) {
    const pipe = createPipeline();
    const { frames } = framesOf(token);
    const lastT = feed(pipe, frames);
    const r = pipe.observe({ gateFrame: gateFrame({ t: lastT }) });
    assert(r.sem === token, `B1 ${token}：应认出，实际 ${r.sem}（d=${r.d?.toFixed?.(3)}）`);
    assert(r.by === BY.RECOGNIZER, `B2 ${token}：应由识别器给出，实际 ${r.by}`);
    assert(r.frames > 0, `B3 ${token}：应报告用了多少帧`);
  }
}

/* ── C. 看见但没动：none，不是 null ── */
section('C. 看见但没动 = none（真实观测），不是 null（没看见）');
{
  const pipe = createPipeline();
  const r = pipe.observe({ gateFrame: gateFrame({ t: 0 }) });
  assert(r.sem === 'none', `C1 空缓冲 + seen=true → 'none'，实际 ${r.sem}`);
  assert(r.by === BY.RECOGNIZER, 'C2 none 由识别器给（它是观测结论，不是门控结论）');
  assert(r.sem !== null, 'C3 none 和 null 必须是两个值 —— 混起来就分不清"没看见"和"没动"');

  // 同样的空缓冲，门控说看不见 → 必须是 null，不是 none
  const r2 = pipe.observe({ gateFrame: gateFrame({ seen: false, visibility: VISIBILITY.OUT, t: 0 }) });
  assert(r2.sem === null, 'C4 同样没动作，但门控说看不见 → null 而不是 none');
}

/* ── D. holdSec：动作结束后要"忘掉" ── */
section('D. 动作结束后不能一直"看到"它');
{
  const pipe = createPipeline();
  const { frames, dur } = framesOf('wave');
  const lastT = feed(pipe, frames);

  const fresh = pipe.observe({ gateFrame: gateFrame({ t: lastT + 0.2 }) });
  assert(fresh.sem === 'wave', `D1 刚结束 0.2s 内还应认得出，实际 ${fresh.sem}`);

  const stale = pipe.observe({ gateFrame: gateFrame({ t: lastT + 0.8 }) });
  assert(stale.sem === 'none', `D2 结束 0.8s 后应回到 none，实际 ${stale.sem} —— 否则她会一直"看到"三秒前那个挥手`);
  assert(dur > 0.5, 'D3 用例本身有效');
}

/* ── E. 窗口：只留最近的一段 ── */
section('E. 滚动窗口');
{
  const pipe = createPipeline();
  const { frames } = framesOf('wave');
  const lastT = feed(pipe, frames);
  assert(pipe.frames > 0, 'E1 推完帧之后缓冲非空');

  // 推一串"很久以后"的帧，旧帧必须被窗口挤出去
  const far = lastT + 10;
  pipe.push({ head: [{ axis: 'up', deg: 5, w: 1 }] }, far);
  assert(pipe.frames === 1, `E2 隔了 10s 之后旧帧应全部挤出窗口，实际还剩 ${pipe.frames} 帧`);
}

/* ── F. visibleBones：只看见头就不能认出肩 ── */
section('F. 看得见哪些部位，决定能认出什么');
{
  // nod 只动 head，所以"只看见头"时仍然认得出
  const p1 = createPipeline();
  const nod = framesOf('nod');
  const t1 = feed(p1, nod.frames);
  const r1 = p1.observe({ gateFrame: gateFrame({ visibleBones: ['head'], t: t1 }) });
  assert(r1.sem === 'nod', `F1 只看见头时，nod 仍应认得出，实际 ${r1.sem}`);

  // shrug 只动 shoulders，"只看见头"时肩部通道是幻觉，必须丢掉
  const p2 = createPipeline();
  const shrug = framesOf('shrug');
  const t2 = feed(p2, shrug.frames);
  const r2 = p2.observe({ gateFrame: gateFrame({ visibleBones: ['head'], t: t2 }) });
  assert(r2.sem !== 'shrug', `F2 只看见头时绝不能认出耸肩（肩根本没看见），实际 ${r2.sem}`);
  assert(
    r2.hiddenBones.length > 0,
    `F3 应报告哪些骨因为看不见被丢掉，实际 ${JSON.stringify(r2.hiddenBones)}`,
  );

  // 全部可见时，同一串帧要认得出
  const p3 = createPipeline();
  const t3 = feed(p3, shrug.frames);
  const r3 = p3.observe({ gateFrame: gateFrame({ visibleBones: ALL_BONES, t: t3 }) });
  assert(r3.sem === 'shrug', `F4 全可见时应认出 shrug，实际 ${r3.sem}`);
  assert(r3.hiddenBones.length === 0, 'F5 全可见时不该丢任何骨');
}

/* ── G. 时钟与异常 ── */
section('G. 时钟倒退与异常输入');
{
  const pipe = createPipeline();
  const a = framesOf('wave');
  const tA = feed(pipe, a.frames, 100);
  assert(pipe.frames > 0, 'G1 正常推入');

  // 时钟倒退（重放 / 重置）：不能拿两个时间轴相减，必须清空
  const b = framesOf('nod');
  feed(pipe, b.frames, 0);
  assert(pipe.frames <= b.frames.length, `G2 时钟倒退后应清掉旧帧，实际 ${pipe.frames} 帧（新动作 ${b.frames.length} 帧）`);

  assert(Number.isFinite(tA), 'G3 用例时间戳有效');

  const empty = createPipeline();
  const r = empty.observe({});
  assert(r.sem === null && r.by === BY.GATE, 'G4 没有 gateFrame → no-entity，由门控侧拒绝');

  const r2 = empty.observe({ gateFrame: gateFrame({ withEntity: false }) });
  assert(r2.reason === GATE_REFUSAL.NO_ENTITY, `G5 实体不在列表里 → no-entity，实际 ${r2.reason}`);

  assert(empty.push(null, 0) === false, 'G6 push(null) 返回 false，不进缓冲');
  assert(empty.frames === 0, 'G7 空帧不进缓冲');
}

/* ── H. 低帧率（软渲染 8 fps）── */
section('H. 低帧率下仍然认得出');
{
  for (const fps of [8, 15]) {
    const pipe = createPipeline();
    const { frames } = framesOf('wave', { fps });
    const lastT = feed(pipe, frames);
    const r = pipe.observe({ gateFrame: gateFrame({ t: lastT }) });
    assert(r.sem === 'wave', `H1 ${fps}fps：wave 仍应认得出，实际 ${r.sem}（d=${r.d?.toFixed?.(3)}）`);
  }
}

/* ── I. 换动作 / 帧不够 ── */
section('I. 连按两个动作不能串味；1 帧不下结论');
{
  const wave = framesOf('wave');
  const nod = framesOf('nod');

  // 同一个 epoch 连续喂两段 → 窗口里是"半挥手半点头"，认不出第二个
  const mixed = createPipeline();
  feed(mixed, wave.frames, 0, 1);
  const tMix = feed(mixed, nod.frames, wave.dur + 0.02, 1);
  const rMix = mixed.observe({ gateFrame: gateFrame({ t: tMix }) });
  assert(mixed.frames > nod.frames.length, `I1 同 epoch 下两段帧应叠在窗口里，实际 ${mixed.frames} 帧`);

  // epoch 变了 → 清窗，第二个动作从第 0 帧开始
  const clean = createPipeline();
  feed(clean, wave.frames, 0, 1);
  const tClean = feed(clean, nod.frames, wave.dur + 0.02, 2);
  const rClean = clean.observe({ gateFrame: gateFrame({ t: tClean }) });
  assert(clean.frames <= nod.frames.length, `I2 换 epoch 应清掉上一个动作的帧，实际 ${clean.frames} 帧`);
  assert(rClean.sem === 'nod', `I3 清窗后第二个动作应认得出，实际 ${rClean.sem}（混窗时是 ${rMix.sem}）`);

  // 1 帧：形状是一条平线，不该给结论
  const one = createPipeline();
  one.push(wave.frames[0].bones, 0, 1);
  const r1 = one.observe({ gateFrame: gateFrame({ t: 0 }) });
  assert(r1.sem === null, `I4 只有 1 帧时不该给结论，实际 ${r1.sem}`);
  assert(r1.reason === 'pending', `I5 理由码应是 pending（"还在看"），实际 ${r1.reason}`);

  // 不管 epoch：真输入（MediaPipe）没有"起播"这个概念，不传也不能坏
  const raw = createPipeline();
  const tRaw = feed(raw, wave.frames);
  assert(raw.observe({ gateFrame: gateFrame({ t: tRaw }) }).sem === 'wave', 'I6 不传 epoch 时行为不变（真输入路径）');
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
console.log(`${DIM}  看不见 → null（门控）／看见没动 → none（识别器）／看见没认出 → no-match（识别器）${RESET}`);
