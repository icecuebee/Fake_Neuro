/**
 * 身体状态回灌自检（纯模块，不启浏览器）
 *
 * 分六节：
 *   A 零回归 —— 没状态时 prompt 逐字不变（第一回合 / 不驱动身体的脚本）
 *   B player 记账 —— cut 与 finished 必须是两种结局
 *   C 措辞 —— 中文名从词表取、三种情形说法不同、不越 TTL
 *   D 不许越的线 —— 不复述、不冒充感知、不冒出内部 token
 *   E 进 prompt —— 一节 + 五条规矩，且只进 system（不进 user 消息）
 *   F 长度 —— 增量有上限（这一节会跟着每一轮发出去，撑大就是每轮都贵）
 *
 * 最要紧的是 B：把「被掐断」记成「演完了」，回灌就会骗她 ——
 * 她以为观众看到了完整动作，于是不再补，而观众只看到开头。
 *
 *   node scripts/check-selfstate.js
 */

import { readFileSync } from 'node:fs';
import { createPlayer } from '../src/play/player.js';
import { compilePlan } from '../src/compile/compile.js';
import {
  SELF, SELF_RULES, selfLine, describeSelf, tokenCn,
  allSelfLines, selfVocabIssues,
} from '../src/brain/selfState.js';
import { buildSystemPrompt, buildUserMessage } from '../src/brain/prompt.js';
import { GESTURES } from '../src/compile/gestures.js';
import { presenceOf } from '../src/perceive/presence.js';

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';

let pass = 0;
const failures = [];
function assert(cond, msg) {
  if (cond) pass += 1;
  else failures.push(msg);
}
function section(t) {
  console.log(`\n${t}`);
}

const persona = JSON.parse(
  readFileSync(new URL('../prompts/persona.json', import.meta.url), 'utf8'),
);

/** 假时钟：自检要能精确控制「上一段多久以前结束」 */
function fakeClock(t0 = 100) {
  let t = t0;
  return { now: () => t, set: (v) => { t = v; }, add: (d) => { t += d; } };
}

/** 造一个只含 timeline 的计划，够 compilePlan 用 */
const planOf = (sems, text = '嗯。') => ({
  turn_id: 1,
  intent: 'test',
  self_check: { want_to_convey: ['test'] },
  utterance: { text },
  timeline: sems.map((sem, i) => ({ t0: i * 0.6, dur: 0.6, ch: GESTURES[sem]?.ch ?? 'head', sem })),
  expression: [],
  gaze: [],
});

/* ═════════════ A. 零回归 ═════════════ */
section('A. 零回归：没有身体状态时一切照旧');
{
  assert(selfLine(null) === null, 'A1 null → null（不是空串、不是默认值）');
  assert(selfLine({}) === null, 'A2 空对象 → null');
  assert(selfLine({ playing: false, tokens: [], last: null }) === null, 'A3 静止且没有上一段 → null');
  assert(selfLine({ playing: true, tokens: [], durationSec: 1.4 }) === null, 'A4 在演但没有 token → null');

  const old = buildSystemPrompt(persona, { turnId: 7 });
  const noSelf = buildSystemPrompt(persona, { turnId: 7, self: null });
  assert(old === noSelf, 'A5 显式传 null 的 system prompt 与不传逐字相同');
  assert(!old.includes('你自己此刻的身体'), 'A6 没有状态时不插这一节');
  assert(!old.includes(SELF_RULES[0]), 'A7 也不插规矩（system prompt 不被污染）');

  const u = buildUserMessage('你好', 7);
  assert(u === 'turn_id 用 7。玩家说：「你好」', 'A8 user 消息与加功能前逐字相同');
}

/* ═════════════ B. player 记账 ═════════════ */
section('B. player 记账：cut 与 finished 是两种结局');
{
  const clock = fakeClock();
  const p = createPlayer(null, { now: clock.now });
  const A = compilePlan(planOf(['nod', 'tilt_right']));
  const B = compilePlan(planOf(['palm_up']));

  assert(p.state.playing === false && p.state.last === null, 'B1 刚建好：没在演、没有历史');

  p.play(A, { source: 'dialogue' });
  assert(p.state.playing === true, 'B2 play 之后在演');
  assert(p.state.tokens.join(',') === 'nod,tilt_right', 'B3 state.tokens 是这个计划的全部动作');
  assert(p.state.source === 'dialogue', 'B4 记下了来源');
  assert(p.state.last === null, 'B5 第一次播放不该凭空有"上一段"（不能把开场的 idle 当成历史）');

  // 演到一半被替换 = cut
  for (let i = 0; i < 12; i++) p.sample(0.1); // 1.2 s
  clock.add(1.2);
  p.play(B, { source: 'dialogue' });
  assert(p.state.last?.outcome === 'cut', 'B6 没播完就被替换 → cut', p.state.last?.outcome);
  assert(p.state.last.tokens.join(',') === 'nod,tilt_right', 'B7 cut 记的是**被替换的那一段**，不是新的一段');
  assert(p.state.last.playedSec > 1.0 && p.state.last.playedSec < 1.3,
    'B8 cut 记下实际演了多久（1.2 s 左右）', p.state.last.playedSec);
  assert(p.state.playing === true && p.state.tokens.join(',') === 'palm_up', 'B9 新的一段已经接管');

  // 演到底 = finished
  const dur = p.state.durationSec;
  for (let i = 0; i < Math.ceil(dur * 10) + 2; i++) p.sample(0.1);
  clock.add(dur + 0.2);
  assert(p.state.playing === false, 'B10 播完就停');
  assert(p.state.last?.outcome === 'finished', 'B11 自然播完 → finished', p.state.last?.outcome);
  assert(p.state.last.tokens.join(',') === 'palm_up', 'B12 finished 记的是刚演完那一段');

  // agoSec 跟着时钟走（先读一次做基准，再看它涨了多少）
  const ago0 = p.state.last.agoSec;
  clock.add(2.0);
  const ago1 = p.state.last.agoSec;
  assert(Math.abs((ago1 - ago0) - 2.0) < 0.05, 'B13 agoSec 跟着注入时钟走（+2 s 就涨 2 s）', `${ago0} → ${ago1}`);

  // stop 也要记成 cut（不能悄悄丢掉）
  const p2 = createPlayer(null, { now: clock.now });
  p2.play(A, { source: 'reflex' });
  p2.sample(0.2);
  p2.stop();
  assert(p2.state.playing === false, 'B14 stop 之后不在演');
  assert(p2.state.last?.outcome === 'cut', 'B15 中途 stop 也算 cut（观众只看到开头）');

  // 打断残留不该出现在 state 里（回灌是离散事实，不是骨骼）
  assert(!('ghost' in p.state), 'B16 state 不带 ghost');
  assert(!('bones' in p.state), 'B17 state 不带骨骼');
}

/* ═════════════ C. 措辞 ═════════════ */
section('C. 措辞：中文名从词表取，三种情形说得不一样');
{
  for (const t of Object.keys(GESTURES)) {
    const cn = tokenCn(t);
    assert(cn && cn !== '动了一下', `C1 ${t} 能从 desc 取到中文名`, cn);
    assert(!cn.includes('（'), `C2 ${t} 的名字不含括号说明`, cn);
  }

  const playing = selfLine({ playing: true, tokens: ['nod'], elapsedSec: 0.6, durationSec: 1.4, source: 'dialogue' });
  assert(playing.includes('点头'), 'C3 正在演 → 点出动作名');
  assert(playing.includes('0.6') && playing.includes('1.4'), 'C4 带进度（做到 x / y 秒）');
  assert(playing.includes('还在做'), 'C5 正在演说「还在做」');
  /* 这一条是时序决定的：prompt 在提交那一刻定格，动作被打断在 2 s 后。
   * 所以只能说"会被顶掉"，说"已经打断"是错的（那时还没断）；
   * 而且必须说清楚"剩下的对方看不到"——她可能就是靠这句话决定要不要补。 */
  assert(playing.includes('顶掉'), 'C5b 提前预警「会被顶掉」（不能等到真断了才说）', playing);
  assert(playing.includes('看不到'), 'C5c 说明剩下的对方看不到', playing);
  const nearlyDone = selfLine({ playing: true, tokens: ['nod'], elapsedSec: 1.35, durationSec: 1.4, source: 'dialogue' });
  assert(nearlyDone.includes('快收尾'), 'C5d 快演完时改口说「快收尾了」，不吓唬她', nearlyDone);
  assert(!nearlyDone.includes('顶掉'), 'C5e 快演完的不说会被顶掉（没有意义）', nearlyDone);

  const reflex = selfLine({ playing: true, tokens: ['lean_back'], elapsedSec: 0.2, durationSec: 0.9, source: 'reflex' });
  assert(reflex.includes('先前的反应'), 'C6 反射来的动作要说明不是这一轮想好的', reflex);
  assert(!playing.includes('先前的反应'), 'C7 对话的动作不该被说成「先前的反应」', playing);

  const fin = selfLine({ playing: false, tokens: ['nod'], last: { tokens: ['nod'], outcome: 'finished', playedSec: 1.4, durationSec: 1.4, agoSec: 3.2 } });
  assert(fin.includes('做完了'), 'C8 finished → 「做完了」', fin);
  assert(fin.includes('点头'), 'C9 finished 也点动作名');

  const cut = selfLine({ playing: false, tokens: [], last: { tokens: ['palm_up'], outcome: 'cut', playedSec: 0.5, durationSec: 1.6, agoSec: 1.1 } });
  assert(cut.includes('打断'), 'C10 cut → 说「打断」', cut);
  assert(cut.includes('0.5') && cut.includes('1.6'), 'C11 cut 报实际演到哪');
  assert(!cut.includes('做完了'), 'C12 被打断绝不能说「做完了」（这是最容易写错的一句）');

  // TTL：太旧的上一段不提
  const old = selfLine({ playing: false, tokens: [], last: { tokens: ['nod'], outcome: 'finished', playedSec: 1, durationSec: 1, agoSec: SELF.ttlSec + 1 } });
  assert(old === null, 'C13 超过 TTL 的上一段不再提', SELF.ttlSec);
  const fresh = selfLine({ playing: false, tokens: [], last: { tokens: ['nod'], outcome: 'finished', playedSec: 1, durationSec: 1, agoSec: SELF.ttlSec - 0.5 } });
  assert(fresh !== null, 'C14 TTL 之内照常提');

  // 最多点几个名字
  const many = selfLine({ playing: true, tokens: ['nod', 'shake', 'tilt_left', 'lean_back', 'palm_up'], elapsedSec: 0, durationSec: 2, source: 'dialogue' });
  const named = ['点头', '摇头', '左偏头', '身体后倾', '摊手'].filter((n) => many.includes(n)).length;
  assert(named <= SELF.maxTokens, `C15 最多点 ${SELF.maxTokens} 个动作名`, named);

  // 未知 token 不许原样漏出去
  const unknown = selfLine({ playing: true, tokens: ['not_a_token'], elapsedSec: 0, durationSec: 1, source: 'dialogue' });
  assert(unknown === null || !unknown.includes('not_a_token'), 'C16 未知 token 不原样输出', unknown);

  // 面板标签
  assert(describeSelf(null) === '—', 'C17 describeSelf(null) = —');
  assert(describeSelf({ playing: false, tokens: [], last: null }) === '静止', 'C18 静止标签');
  assert(describeSelf({ playing: true, tokens: ['nod'], elapsedSec: 0.3, durationSec: 1.4 }).includes('在做'), 'C19 在做标签');
}

/* ═════════════ D. 不许越的线 ═════════════ */
section('D. 不许越的线');
{
  const lines = allSelfLines();
  assert(lines.length > 10, 'D1 确实枚举出了多种措辞', lines.length);

  const issues = selfVocabIssues(lines);
  assert(issues.length === 0, 'D2 没有内部 token / 没有超长行', issues.slice(0, 3).join(' | '));

  /* 不许冒充感知：这一节讲的是"我的身体"，她**没有**去看玩家。
   * 注意口径：禁止的是第一人称的"我看见/我瞧见"；「对方只看到开头」
   * 说的是玩家的视角，那是事实，不是她在冒充感知 —— 不能一起禁掉。 */
  const seeWords = lines.filter((l) => /(我|你) ?(看见|瞧见|看到)|我看见|我看见你/.test(l));
  assert(seeWords.length === 0, 'D3 身体状态里不许出现第一人称的「看见」（那是感知，不是本体感觉）',
    seeWords.slice(0, 2).join(' | '));
  assert(lines.some((l) => l.includes('对方只看到开头')),
    'D3b 被打断时该说的是「对方只看到开头」（观众的视角，这句要保留）');

  // 不许变成台词：不该出现"说"
  const sayWords = lines.filter((l) => /我说|说了|跟你说/.test(l));
  assert(sayWords.length === 0, 'D4 不许把身体状态写成台词', sayWords.slice(0, 2).join(' | '));
}

/* ═════════════ E. 进 prompt ═════════════ */
section('E. 真的进了 prompt，而且只进 system');
{
  const selfState = { playing: true, tokens: ['nod'], elapsedSec: 0.6, durationSec: 1.4, source: 'dialogue' };
  const sys = buildSystemPrompt(persona, { turnId: 3, self: selfState });
  assert(sys.includes('## 你自己此刻的身体'), 'E1 system prompt 里有一节');
  assert(sys.includes('点头'), 'E2 观测行在里面');
  assert(SELF_RULES.every((r) => sys.includes(r)), 'E3 规矩五条全在');
  assert(sys.includes('## 输出格式'), 'E4 输出格式那一节还在（没被挤掉）');
  assert(sys.includes('## 示例'), 'E5 few-shot 还在');

  // 顺序：记忆 → 处境 → 自己的身体 → 这一轮看见的 → 输出格式
  const withAll = buildSystemPrompt(persona, {
    turnId: 3,
    memory: ['上次看见你：约 3.0 秒前'],
    presence: presenceOf({
      entities: [{
        id: 'player_1', visibility: 'clear', seen: true, attended: true,
        distance: 1.6, angle: { h: 0, v: 0 }, heard: true,
      }],
    }, { entityId: 'player_1' }),
    self: selfState,
    gesture: { reason: 'ok', sem: 'wave', conf: 0.9, ambiguous: false, visibility: 'clear', certainty: 'observed', seenRatio: 1 },
  });
  const iMem = withAll.indexOf('你记得的事');
  const iPres = withAll.indexOf('你此刻的处境');
  const iSelf = withAll.indexOf('你自己此刻的身体');
  const iGes = withAll.indexOf('这一轮你同时看见的');
  const iOut = withAll.indexOf('## 输出格式');
  assert(iMem > 0 && iPres > iMem, 'E6 记忆在处境之前');
  assert(iSelf > iPres, 'E7 自己的身体在处境之后（先看对方在哪，再看自己）');
  assert(iGes > iSelf, 'E8 看见的排在自己身体之后（新信息最后给）');
  assert(iOut > iGes, 'E9 输出格式永远在最后一节之前');

  // 只进 system，不进 user 消息
  const u = buildUserMessage('你好', 3, null, null);
  assert(!u.includes('点头') && !u.includes('你自己此刻的身体'),
    'E10 user 消息不被身体状态污染（它不是玩家给的输入）');
  assert(u === 'turn_id 用 3。玩家说：「你好」', 'E11 user 消息逐字不变');
}

/* ═════════════ F. 长度 ═════════════ */
section('F. 长度有上限');
{
  const base = buildSystemPrompt(persona, { turnId: 1 });
  const withSelf = buildSystemPrompt(persona, {
    turnId: 1,
    self: { playing: true, tokens: ['tilt_right', 'lean_back', 'palm_up'], elapsedSec: 0.6, durationSec: 2.2, source: 'dialogue' },
  });
  const grew = withSelf.length - base.length;
  const pct = (grew / base.length) * 100;
  assert(grew > 0, 'F1 确实变长了（不是没生效）');
  assert(pct < 10, 'F2 增量小于 10%（这一节每轮都会发，撑大就是每轮都贵）', `${pct.toFixed(1)}%`);
  assert(grew < 600, 'F3 增量绝对字符数 < 600', grew);

  for (const l of allSelfLines()) {
    assert(l.length <= SELF.maxLineChars, `F4 单行不超过 ${SELF.maxLineChars} 字`, `${l.length}: ${l.slice(0, 40)}`);
  }
}

/* ═════════════ 汇总 ═════════════ */
console.log('');
if (failures.length) {
  console.log(`${RED}${failures.length} 项失败：${RESET}`);
  for (const f of failures) console.log(`  ${RED}✗${RESET} ${f}`);
  console.log(`\n通过 ${pass} 项，失败 ${failures.length} 项`);
  process.exit(1);
}
console.log(`${DIM}通过 ${pass} 项断言${RESET}`);
