/**
 * S3.5 自检：动作的理解范围跟着断句走，且动作与对白属于同一轮
 *
 * 纯模块断言，不开浏览器。分六组：
 *   A 断句窗口边界（preOnset / 上限 / 无 begin / 时间倒退）
 *   B 帧历史与区间重算（跨动作、跨时长、分段、门控否决）
 *   C 中文观测措辞（三档、不念 token、看不见就不产生）
 *   D prompt 与两种大脑（同一条 user 消息、mock 也能演、计划合法）
 *   E 契约与回归（实时管线一行没改、LLM 只拿离散结论、日志可查）
 *   F 台词收窄候选（只能筛不能造）
 *
 *   npm run fusion:check
 */

import fs from 'node:fs';
import { createPipeline, PIPELINE, BY, GATE_REFUSAL } from '../src/perceive/pipeline.js';
import { createTurnWindow, windowOf, TURN_WINDOW } from '../src/perceive/turnWindow.js';
import { narrowCandidates } from '../src/perceive/recognize.js';
import { VISIBILITY } from '../src/perceive/gate.js';
import { compilePlan, sampleCompiled } from '../src/compile/compile.js';
import { GESTURES, resolveAmp } from '../src/compile/gestures.js';
import { MEMORY, CERTAINTY } from '../src/brain/memory.js';
import {
  gestureLine, describeGesture, GESTURE_RULES,
  allGestureLines, gestureVocabIssues,
} from '../src/brain/gestureContext.js';
import { buildSystemPrompt, buildUserMessage, FEW_SHOT } from '../src/brain/prompt.js';
import * as mockBrain from '../src/brain/mock.js';
import { validatePlan } from '../src/plan/validate.js';
import { createRecorder } from '../src/log/recorder.js';

const persona = JSON.parse(
  fs.readFileSync(new URL('../prompts/persona.json', import.meta.url), 'utf8'),
);

let pass = 0;
const failures = [];
const assert = (cond, msg) => (cond ? pass += 1 : failures.push(msg));
const section = (t) => console.log(`\n${t}`);
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

/* ── 复刻 check-pipeline.js 的帧构造，保证两边喂的是同一种输入 ── */
const ALL_BONES = [
  'head', 'neck', 'spine', 'chest', 'leftShoulder', 'rightShoulder', 'hips',
  'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand',
];

function gateFrame({ seen = true, visibility = VISIBILITY.CLEAR, visibleBones = ALL_BONES, t = 0, withEntity = true } = {}) {
  return {
    t,
    entities: withEntity
      ? [{ id: 'player_1', visibility, seen, distance: 1.4, occludedRatio: seen ? 0 : 1, visibleBones }]
      : [],
  };
}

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
  return out;
}

function feed(pipe, frames, t0, epoch, vis = { seen: true, visibility: VISIBILITY.CLEAR, visibleBones: ALL_BONES }) {
  for (const f of frames) pipe.push(f.bones, t0 + f.t, epoch, vis);
  return t0 + frames[frames.length - 1].t;
}

/** 一份「正面、看清、wave、把握高」的离散结论 */
const G = {
  reason: 'ok', sem: 'wave', conf: 0.86, ambiguous: false,
  visibility: VISIBILITY.CLEAR, seen: true, seenRatio: 1, frames: 45,
  certainty: CERTAINTY.OBSERVED, segments: [{ epoch: 1, frames: 45, sem: 'wave', reason: 'ok' }],
  candidates: ['wave', 'wave_left', 'nod', 'none'],
  window: { since: 9.8, until: 16.3, captureUntil: 16, spanSec: 6.5, clamped: false },
};
const GV = {
  ...G, conf: 0.4, ambiguous: true, visibility: VISIBILITY.PERIPHERAL,
  certainty: CERTAINTY.GLIMPSED, seenRatio: 0.45,
};

/* ══════════════════════════════════════════════════════════════
 * A. 断句窗口边界
 * ══════════════════════════════════════════════════════════════ */
section('A. 断句窗口：起点跟输入，终点跟提交');
{
  const w = windowOf(10, 14);
  assert(!!w, 'A1 有起止就有窗口');
  assert(near(w.since, 9.8), `A2 preOnset 把起点往前伸 0.2s，实际 ${w.since}`);
  assert(near(w.until, 14.3), `A3 postHold 把上界往后延 0.3s，实际 ${w.until}`);
  assert(near(w.captureUntil, 14), 'A4 当前实现取帧只到提交时刻');
  assert(near(w.spanSec, 4.5), `A5 跨度 = until - since，实际 ${w.spanSec}`);
  assert(w.clamped === false, 'A6 4 秒的回合不该被夹');
  assert(w.startedAt === 10 && w.endedAt === 14, 'A7 原始起止原样留档');

  const long = windowOf(0, 20);
  assert(near(long.since, 12), `A8 长回合夹到 maxWindowSec=8，实际 since=${long.since}`);
  assert(long.clamped === true, 'A9 夹取必须显式标记，日志要能看出来');
  // 注意：8 秒整 + preOnset 0.2 已经超过上限，会被夹；7 秒才是不夹的边界
  assert(windowOf(0, 7).clamped === false, 'A10 7 秒的回合不被夹');
  assert(near(windowOf(0, 7).since, -0.2), 'A11 没夹时完整保留 preOnset');
  assert(windowOf(0, 8).clamped === true, 'A10b 8 秒整含 preOnset 超上限，必须夹');

  assert(windowOf(null, 14) === null, 'A12 没有 begin 就没有窗口（程序化 send 不融合）');
  assert(windowOf(undefined, 14) === null, 'A13 undefined 同样返回 null');
  assert(windowOf(20, 10) === null, 'A14 时间倒退不结算，不拿两个时间轴相减');
  assert(windowOf(NaN, 14) === null, 'A15 非有限数返回 null');
  assert(windowOf(10, Infinity) === null, 'A16 终点非有限数返回 null');

  const tw = createTurnWindow();
  assert(tw.state.active === false, 'A17 初始不在输入');
  assert(near(tw.begin(3), 3), 'A18 begin 记下起点');
  assert(near(tw.begin(5), 3), 'A19 一次输入过程里重复 begin 不重置');
  assert(tw.state.active === true, 'A20 state 反映在输入中');
  const we = tw.end(7);
  assert(we && near(we.since, 2.8), 'A21 end 用第一次 begin 算窗口');
  assert(tw.state.active === false, 'A22 end 总是清掉起点，下一轮不串味');
  assert(tw.end(9) === null, 'A23 没 begin 的 end 返回 null');
  tw.begin(11); tw.cancel();
  assert(tw.end(13) === null, 'A24 cancel 放弃本轮');
  tw.begin(15); tw.reset();
  assert(tw.end(17) === null, 'A25 reset 同 cancel');

  const custom = windowOf(10, 14, { preOnsetSec: 0.5, maxWindowSec: 2 });
  assert(near(custom.since, 12), 'A26 cfg 覆盖 preOnset / maxWindowSec 生效');
  assert(custom.clamped === true, 'A27 自定义上限的夹取标记');

  assert(TURN_WINDOW.maxHistorySec > TURN_WINDOW.maxWindowSec,
    'A28 帧历史必须比最长窗口长，否则窗口尾部没帧可取');
  assert(TURN_WINDOW.uncertainBelow === MEMORY.uncertainBelow,
    'A29 把握阈值和 S3 记忆同源，不另写第二份');
  assert(TURN_WINDOW.preOnsetSec > 0 && TURN_WINDOW.postHoldSec > 0,
    'A30 起手/收手余量都是正数');
}

/* ══════════════════════════════════════════════════════════════
 * B. 帧历史与区间重算
 * ══════════════════════════════════════════════════════════════ */
section('B. 区间重算：跨动作、跨时长，实时窗口一行没改');
{
  const wave = framesOf('wave');
  const pipe = createPipeline();
  const endT = feed(pipe, wave, 10, 1);
  assert(pipe.history === wave.length, `B1 全部帧进 history，实际 ${pipe.history}`);
  // 单个 wave 只有 1.5s，本来就完整落在 1.8s 实时窗里；裁切要另造长序列验
  assert(pipe.frames === wave.length, 'B2 1.5s 动作完整落在实时窗里（这是 1.8s 的来由）');
  const nodFrames = framesOf('nod');
  const pCut = createPipeline();
  feed(pCut, nodFrames, 0, 1);
  pCut.push(nodFrames[0].bones, 4, 1);
  assert(pCut.frames === 1, `B2b 实时 buf 按 1.8s 裁掉旧帧，实际 ${pCut.frames}`);
  assert(pCut.history === nodFrames.length + 1,
    `B2c history 跨 4 秒仍保留旧帧，实际 ${pCut.history}`);

  const q = {
    since: 9.8, until: 16.3, now: 16,
    gateFrame: gateFrame({ t: 16 }), candidates: narrowCandidates('再见啦'),
    win: windowOf(10, 16),
  };
  const r = pipe.observeWindow(q);
  assert(r.reason === 'ok', `B3 打字期间的动作在提交时仍认得出，实际 ${r.reason}`);
  assert(r.sem === 'wave', `B4 认出的是 wave，实际 ${r.sem}`);
  assert(r.frames === wave.length, `B5 取到整段窗口的帧，实际 ${r.frames}`);
  assert(r.segments.length === 1, 'B6 单个动作 = 一段');
  assert(r.certainty === CERTAINTY.OBSERVED, 'B7 正面 + 全看见 + 高把握 = 看清');
  assert(r.seenRatio === 1, 'B8 全帧可见时 seenRatio=1');
  assert(r.window.clamped === false, 'B9 窗口原样带进结论');
  assert(r.window.frames === wave.length, 'B10 结论里记下取了几帧');
  assert(near(r.window.since, q.since) && near(r.window.until, q.until), 'B11 窗口边界可查');
  assert(r.candidates === q.candidates, 'B12 候选集原样留档');
  assert(!('bones' in r) && !('features' in r), 'B13 输出不含骨骼帧/特征（LLM 只拿离散结论）');
  assert(r.by === BY.RECOGNIZER, 'B14 认出由识别器给');
  assert(r.gate?.seen === true, 'B15 门控快照带在结论里');
  assert(near(endT, 11.5, 0.01), 'B16 wave 时长 1.5s，帧时间戳连续');

  /* 固定 1.8s 实时窗口确实取不到这段 —— 这正是要修的错配 */
  const realtime = pipe.observe({ gateFrame: gateFrame({ t: 16 }), now: 16 });
  assert(realtime.reason !== 'ok' || realtime.sem !== 'wave',
    'B17 同一时刻的实时 1.8s 窗口已经不认得出（对照：错配真实存在）');

  /* 门控否决：看不见的当下，窗口里曾经看见的帧也不许拿来猜 */
  const behind = pipe.observeWindow({ ...q, gateFrame: gateFrame({ seen: false, visibility: VISIBILITY.OUT }) });
  assert(behind.by === BY.GATE, 'B18 看不见由门控拒绝');
  assert(behind.sem === null, 'B19 背后说话时动作结论必须是 null');
  assert(behind.reason === VISIBILITY.OUT, 'B20 理由码用门控档位，不是 no-match');
  assert(behind.segments.length === 0, 'B21 被否决时不跑识别器');

  const nobody = pipe.observeWindow({ ...q, gateFrame: gateFrame({ withEntity: false }) });
  assert(nobody.reason === GATE_REFUSAL.NO_ENTITY, 'B22 没有实体 = 没看');

  const emptyWin = pipe.observeWindow({ ...q, since: 30, until: 32, now: 32, win: undefined });
  assert(emptyWin.reason === 'empty', 'B23 窗口里没帧 = empty，不硬凑一个动作');
  assert(emptyWin.frames === 0, 'B24 空窗口帧数为 0');

  /* 一句话里连做两个动作：history 跨 epoch 保留，但按 epoch 分段 */
  const shrug = framesOf('shrug');
  const p2 = createPipeline();
  feed(p2, wave, 10, 1);
  feed(p2, shrug, 12, 2);
  assert(p2.history === wave.length + shrug.length,
    `B25 epoch 换了也不清 history，实际 ${p2.history}`);
  assert(p2.frames <= shrug.length, 'B26 但实时 buf 被 epoch 清掉了（S2 行为不变）');
  const two = p2.observeWindow({ since: 9.8, until: 14.3, now: 14, gateFrame: gateFrame({ t: 14 }) });
  assert(two.segments.length === 2, `B27 两个动作 = 两段，实际 ${two.segments.length}`);
  assert(two.segments[0].epoch === 1 && two.segments[1].epoch === 2, 'B28 段按 epoch 顺序');
  assert(two.reason === 'ok', 'B29 多动作窗口仍能给出一个结论');
  assert(two.segments.every((s) => s.frames >= 2), 'B30 每段都够帧，没把短动作压成 1 帧');
  assert(two.window.segments === 2, 'B31 段数记进日志');

  /* history 按时间裁，不会无限长 */
  const p3 = createPipeline();
  p3.push(framesOf('nod')[0].bones, 0, 1);
  p3.push(framesOf('nod')[1].bones, 20, 1);
  assert(p3.history === 1, `B32 history 按 maxHistorySec 裁，实际 ${p3.history}`);

  /* push 的旧签名（不传 vis）仍可用 */
  const p4 = createPipeline();
  p4.push(framesOf('nod')[0].bones, 0);
  assert(p4.history === 1, 'B33 不传 vis / epoch 的旧调用不变');
  const noVis = p4.observeWindow({ since: -1, until: 1, now: 1, gateFrame: gateFrame() });
  assert(noVis.reason !== undefined, 'B34 缺 vis 时仍能结算（门控 veto 兜底）');

  /* seenRatio 低 → 降级成没看清 */
  const p5 = createPipeline();
  const wf = framesOf('wave');
  for (let i = 0; i < wf.length; i++) {
    p5.push(wf[i].bones, 10 + wf[i].t, 1, {
      seen: i % 3 === 0, visibility: VISIBILITY.CLEAR, visibleBones: ALL_BONES,
    });
  }
  const partialSeen = p5.observeWindow({ since: 9.8, until: 16.3, now: 16, gateFrame: gateFrame({ t: 16 }) });
  assert(partialSeen.seenRatio < 0.5, `B35 seenRatio 真的算了，实际 ${partialSeen.seenRatio}`);
  assert(partialSeen.certainty === CERTAINTY.GLIMPSED, 'B36 看得少就按没看清处理');

  assert(PIPELINE.windowSec === 1.8, 'B37 实时窗口常量仍是 1.8s（旧断言的地基）');
  assert(PIPELINE.holdSec === 0.35 && PIPELINE.minFrames === 2, 'B38 其余实时常量未改');
  assert(PIPELINE.maxHistorySec === TURN_WINDOW.maxHistorySec, 'B39 历史长度从 turnWindow 单一配置点来');
}

/* ══════════════════════════════════════════════════════════════
 * C. 中文观测措辞
 * ══════════════════════════════════════════════════════════════ */
section('C. 措辞：三档、不念 token、看不见就不产生');
{
  const clear = gestureLine(G);
  assert(clear && /挥手/.test(clear), 'C1 看清时点名中文动作');
  assert(/把握 \d+%/.test(clear), 'C2 把握百分比写进观测');
  assert(!/wave|out_of_fov|peripheral|observed/i.test(clear), 'C3 不念内部 token');

  const vague = gestureLine(GV);
  assert(vague && /没瞧清|不敢认|好像/.test(vague), 'C4 没看清时用含糊措辞');
  assert(!/你看见他在挥手/.test(vague), 'C5 没看清不能当成肯定');

  const low = gestureLine({ ...GV, conf: 0.3 });
  assert(low && !/挥手/.test(low), 'C6 把握太低时连动作名都不敢点');
  assert(/动了一下|比划/.test(low), 'C7 只说「动了一下」');

  const unknown = gestureLine({ ...G, sem: 'scratch_head' });
  assert(unknown && !/scratch_head/.test(unknown), 'C8 词表里没中文名的 token 不念出来');
  assert(unknown && /做了个动作/.test(unknown), 'C9 退化成「做了个动作」');

  assert(gestureLine(null) === null, 'C10 没有结论 → 不产生这一段');
  assert(gestureLine({ ...G, reason: 'no-match' }) === null, 'C11 没认出 → 不产生');
  assert(gestureLine({ ...G, reason: 'not-seen' }) === null, 'C12 看不见 → 不产生');
  assert(gestureLine({ ...G, sem: 'none' }) === null, 'C13 站着没动 → 不产生');
  assert(gestureLine({ ...G, sem: null }) === null, 'C14 sem=null → 不产生');

  const all = allGestureLines();
  assert(all.length > 20, `C15 覆盖所有档位的措辞组合，实际 ${all.length} 种`);
  assert(gestureVocabIssues(all).length === 0, 'C16 所有措辞都不含内部 token');
  assert(gestureVocabIssues().length === 0, 'C17 默认自检也通过');

  assert(GESTURE_RULES.length >= 5, 'C18 system prompt 至少 5 条规矩');
  assert(GESTURE_RULES.some((r) => /没看见|不许提/.test(r)), 'C19 含「没看见不许提动作」');
  assert(GESTURE_RULES.some((r) => /疑问句|含糊|肯定/.test(r)), 'C20 含不确定措辞规矩');
  assert(GESTURE_RULES.some((r) => /离散决策/.test(r)), 'C21 含「只输出离散决策」');

  assert(/挥手/.test(describeGesture(G)), 'C22 describeGesture 用中文');
  assert(/没看清/.test(describeGesture(GV)), 'C23 describeGesture 标认知档');
  assert(/未进上下文/.test(describeGesture({ reason: 'no-match' })), 'C24 拒绝时标签说明没进上下文');
  assert(describeGesture(null) === '—', 'C25 无结论的标签');
}

/* ══════════════════════════════════════════════════════════════
 * D. prompt 与两种大脑
 * ══════════════════════════════════════════════════════════════ */
section('D. 台词和动作在同一条 user 消息里；mock 也要演得出来');
{
  const oldMsg = buildUserMessage('你好', 1);
  assert(oldMsg === 'turn_id 用 1。玩家说：「你好」', 'D1 不传 gesture 时 user 消息逐字不变');
  const newMsg = buildUserMessage('再见啦', 2, G);
  assert(newMsg.includes('再见啦') && newMsg.includes('挥手'), 'D2 台词和动作在同一条消息里');
  assert(newMsg.includes('\n\n'), 'D3 两段用空行分隔，不是混成一句');
  assert(buildUserMessage('你好', 3, { ...G, reason: 'no-match' }) === 'turn_id 用 3。玩家说：「你好」',
    'D4 结论没进 prompt 时消息逐字不变');

  const oldSys = buildSystemPrompt(persona, { turnId: 1 });
  assert(!oldSys.includes('## 这一轮你同时看见的'), 'D5 无 gesture 的 system prompt 逐字不变');
  const newSys = buildSystemPrompt(persona, { turnId: 2, gesture: G });
  assert(newSys.includes('## 这一轮你同时看见的'), 'D6 有 gesture 时插入那一节');
  for (const r of GESTURE_RULES) assert(newSys.includes(r), `D7 规矩进 system prompt：${r.slice(0, 12)}…`);
  assert(!buildSystemPrompt(persona, { turnId: 3, gesture: { ...G, reason: 'no-match' } })
    .includes('## 这一轮你同时看见的'), 'D8 没认出时不插那一节');
  assert(validatePlan(FEW_SHOT[0].plan).ok, 'D9 few-shot 仍过校验（prompt 改动没碰词表）');
  assert(validatePlan(FEW_SHOT[1].plan).ok, 'D10 第二个 few-shot 也过校验');

  const plain = await mockBrain.think('你好', 1);
  const fused = await mockBrain.think('你好', 2, G);
  assert(fused.plan.intent !== plain.plan.intent, 'D11 mock 融合真的换了意图');
  assert(/同一轮|动作|一起回应/.test(fused.plan.intent), 'D12 意图说明是「同一轮」');
  assert(!/看见|瞧见|比划|挥手|摆/.test(fused.plan.utterance.text) && fused.plan.timeline.some(e => e.sem === 'wave'),
    `D13 以回挥回应，不播报动作，实际「${fused.plan.utterance.text}」`);
  assert(fused.plan.gaze.every((g) => g.target === 'player'),
    'D14 gaze 全程 player（防 S3 的头颈劫持回归）');
  const vf = validatePlan(fused.plan);
  assert(vf.ok, `D15 融合计划合法：${vf.errors.join(';')}`);
  assert(vf.warnings.length === 0, `D16 融合计划无 warning：${vf.warnings.join(';')}`);
  const cf = compilePlan(fused.plan);
  assert(cf.warnings.length === 0, 'D17 编译也无 warning');
  assert(fused.plan.timeline.length >= 2, 'D18 身体给了回声动作，不只改台词');

  const vaguePlan = await mockBrain.think('你好', 3, GV);
  assert(/[？?]|没瞧清|不确定|不敢认/.test(vaguePlan.plan.utterance.text),
    `D19 没看清时是疑问/含糊，实际「${vaguePlan.plan.utterance.text}」`);
  assert(!/我看见你/.test(vaguePlan.plan.utterance.text), 'D20 没看清不能说「我看见你」');
  assert(validatePlan(vaguePlan.plan).ok, 'D21 疑问句版本也合法');
  assert(vaguePlan.plan.gaze.every((g) => g.target === 'player'), 'D22 疑问句版本 gaze 也朝玩家');

  const bye = await mockBrain.think('再见啦', 4, G);
  assert(bye.plan.timeline.some((e) => e.ch === 'arm_r' && e.sem === 'wave'),
    'D23 说再见时挥手 → 她回挥手（动作 × 台词联合）');
  assert(/摆|举|手|拜拜|走啦/.test(bye.plan.utterance.text),
    `D24 台词表达道别，实际「${bye.plan.utterance.text}」`);
  assert(validatePlan(bye.plan).ok, 'D25 道别版本计划合法');

  const noGesture = await mockBrain.think('你好', 5, null);
  assert(validatePlan(noGesture.plan).ok, 'D26 gesture=null 走原逻辑且合法');
  const rejected = await mockBrain.think('你好', 6, { ...G, reason: 'not-seen' });
  assert(!/挥手|摆手|比划/.test(rejected.plan.utterance.text),
    'D27 没看见的结论不进台词（沉默契约）');
}

/* ══════════════════════════════════════════════════════════════
 * E. 契约与回归
 * ══════════════════════════════════════════════════════════════ */
section('E. 契约：日志可查、认知档同源、旧链路不变');
{
  const rec = createRecorder();
  rec.push({
    turnId: 1, playerText: '再见啦', plan: { utterance: { text: '嗯' } },
    validation: { ok: true, errors: [], warnings: [] },
    fusion: { window: windowOf(10, 16), candidates: ['wave', 'nod'], gesture: G, enteredPrompt: true },
  });
  assert(rec.entries[0].fusion?.enteredPrompt === true, 'E1 日志带融合记录');
  assert(rec.entries[0].fusion.window.since === 9.8, 'E2 日志带窗口起止');
  assert(rec.entries[0].fusion.candidates.includes('wave'), 'E3 日志带候选集');
  assert(rec.entries[0].fusion.gesture.segments.length === 1, 'E4 日志带分段');
  assert(createRecorder().entries.length === 0, 'E5 recorder 实例之间不串');

  assert(CERTAINTY.OBSERVED === 'observed' && CERTAINTY.GLIMPSED === 'glimpsed',
    'E6 认知档字符串和 pipeline 输出同源（自检钉住）');
  assert(MEMORY.capacity === 3, 'E7 对话记忆容量仍是 3');
  assert(TURN_WINDOW.maxWindowSec === 8, 'E8 窗口上限写死 8s，防止开着输入框发呆');
  assert(windowOf(0, 100).spanSec < TURN_WINDOW.maxWindowSec + TURN_WINDOW.postHoldSec + 0.01,
    'E9 再长的输入也不会把整场动作算成一句');
  assert(gestureLine({ ...G, reason: 'ok', sem: 'wave', certainty: 'glimpsed' })?.includes('没瞧清'),
    'E10 认知档直接决定措辞，不靠调用方记得传');
}

/* ══════════════════════════════════════════════════════════════
 * F. 台词收窄候选
 * ══════════════════════════════════════════════════════════════ */
section('F. 可选候选过滤只能筛不能造');
{
  const c1 = narrowCandidates('我也不知道啊');
  assert(c1.includes('shrug') && c1.includes('none'), 'F1 「不知道」收窄到耸肩一类');
  assert(!c1.includes('wave'), 'F2 收窄后不含无关动作');
  const c2 = narrowCandidates('再见啦');
  assert(c2.includes('wave'), 'F3 「再见」把 wave 放进候选');
  assert(c2.includes('none'), 'F4 「没有动作」永远是合法候选');
  assert(narrowCandidates('今天天气不错').length > 10, 'F5 匹配不上用全套词表');
  assert(narrowCandidates('').length > 10, 'F6 空台词用全套词表');

  const shrug = framesOf('shrug');
  const p = createPipeline();
  feed(p, shrug, 10, 1);
  const q = { since: 9.8, until: 16.3, now: 16, gateFrame: gateFrame({ t: 16 }) };
  const wide = p.observeWindow({ ...q });
  const narrow = p.observeWindow({ ...q, candidates: ['nod', 'none'] });
  assert(wide.sem === 'shrug', `F7 全套候选认出 shrug，实际 ${wide.sem}`);
  assert(narrow.sem !== 'shrug', 'F8 候选里没有 shrug 就造不出来（只能筛不能造）');
  assert(narrow.candidates?.includes('nod'), 'F9 结论里记下这次用了哪组候选');
}

import { createBrain } from '../src/brain/index.js';
import { interpret } from '../src/brain/interpret.js';
section('G. 逐帧遮挡、话题承接和回应骨骼');
{
  const q = { since: 0, until: 3, now: 3, gateFrame: gateFrame({ t: 3 }) };
  for (const vis of [{ seen: false }, { seen: true, visibleBones: ['hips'] }]) {
    const p = createPipeline();
    for (const f of framesOf('wave')) p.push(f.bones, f.t, 1, vis);
    assert(!p.observeWindow(q).sem, 'G1 重新出现也不能补看隐藏的挥手');
    assert(p.observe({ gateFrame: gateFrame({ t: 1 }) }).sem !== 'wave', 'G2 实时缓存不泄漏');
  }
  const clear = { tier: 'clear' };
  assert(!interpret('你好', GV, clear), 'G3 模糊动作不推断意图');
  assert(!interpret('你好', G, { tier: 'occluded' }), 'G4 遮挡不推断意图');
  const hint = interpret('好', G, clear, '我先走了');
  assert(buildUserMessage('好', 1, G, clear, hint).includes('可能是道别'), '短答提示以推测进入模型消息');
  assert(!buildUserMessage('好', 1, null, clear, hint).includes('道别'), '没有观测不注入提示');
  const brain = createBrain({ persona, mode: 'mock' });
  const say = (text, sem, distance = 2) => brain.think(text, {
    presence: { tier: 'clear', distance }, gesture: sem ? { ...G, sem } : null,
  });
  await say('我先走了，下次聊');
  const bye = await say('好', 'wave');
  assert(bye.plan.utterance.text.includes('拜拜'), 'G5 短答承接上轮话题');
  const no = await say('不用了', 'wave');
  assert(no.plan.timeline.every(a => a.sem !== 'wave'), 'G6 婉拒不回挥');
  const hi = await say('你好', 'wave');
  const nearHi = await say('你好', 'wave', 1);
  assert(hi.plan.timeline[0].amp.swing > nearHi.plan.timeline[0].amp.swing, 'G7 近距离收小动作');
  const conflict = await say('我不同意', 'nod');
  assert(conflict.plan.utterance.text.includes('？'), 'G8 点头不代替同意');
  for (const r of [hi, bye, no, conflict, await say('怎么选', 'shrug'),
    await say('我想问', 'raise_hand'), await say('这个设计', 'thumbs_up')]) {
    const c = compilePlan(r.plan);
    assert(r.validation.ok && !c.warnings.length, 'G9 计划合法且编译无警告 ' + r.plan.intent);
    assert(Object.values(sampleCompiled(c, 350).bones).flat().some(b => Math.abs(b.deg * b.w) > 0),
      'G10 骨骼产生实际位移 ' + r.plan.intent);
  }
}

console.log(`\n${failures.length ? '✗' : '✓'} ${pass} 项通过，${failures.length} 项失败`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
