/**
 * 「上一句没说完」自检：台词被打断这件事有没有真的进到 prompt
 *
 * 这一套盯的是闭环的另一半（20 号文档 §6 的第二条缺口）：
 * 打断之后她知道"动作只演到 0.7/1.6 秒"，却不知道自己**那句话说到第 7 个字**。
 * 于是她以为对方听完了 —— 玩家再问一遍时，她会读成"你没在听"（22 号 A/B：
 * 30% → 5%，p = 0.0001）。注意**不是**"信息丢失"：那句全文在 memory 里
 * （`remember()` 在 think 成功时就写了），所以她照样答得出来。
 *
 * 四层：
 *   A `cutLine()` 的措辞与门槛（谁打断才注入、多短算没信息、多久算过期）
 *   B 预算与词汇（行长、不许出现内部 token、不许变成播报）
 *   C prompt 注入（有/无逐字对比、节的顺序、增量字数）
 *   D-E 数据从哪来（lipsync.progress → interrupt.take）
 *   F 回路（真器件跑一遍：掐断 → 下一轮 prompt 里真的出现了）
 *
 *   node scripts/check-cut.js
 */

import { readFileSync } from 'node:fs';
import {
  cutLine,
  describeCut,
  CUT,
  CUT_RULES,
  CUT_RULES_SOFT,
  cutRules,
  selfLine,
  selfVocabIssues,
  allSelfLines,
} from '../src/brain/selfState.js';
import { buildSystemPrompt, buildUserMessage } from '../src/brain/prompt.js';
import { createLipsync } from '../src/play/lipsync.js';
import { createPlayer } from '../src/play/player.js';
import { createFillerChain } from '../src/play/filler.js';
import { createInterrupt } from '../src/play/interrupt.js';
import { compilePlan } from '../src/compile/compile.js';
import { GESTURES } from '../src/compile/gestures.js';

let n = 0;
let bad = 0;
function assert(cond, name, detail) {
  n += 1;
  if (!cond) {
    bad += 1;
    console.log(`  ✗ ${name}${detail !== undefined ? `\n      → ${detail}` : ''}`);
  }
}
const eq = (a, b, name) => assert(Object.is(a, b), name, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

const persona = JSON.parse(
  readFileSync(new URL('../prompts/persona.json', import.meta.url), 'utf8'),
);

const LONG = '你今天看起来有点累，是不是没睡好要不要先坐一会儿再说';
const TOTAL = LONG.length;
const CUT_OK = {
  reason: 'player',
  text: LONG,
  spokenMs: 1500,
  charsSpoken: 7,
  totalChars: TOTAL,
  agoSec: 1.1,
};

/* ══════════════════════════════════════════════════════════════
 * A 措辞与门槛
 * ══════════════════════════════════════════════════════════════ */
console.log('A 措辞');
{
  eq(cutLine(null), null, 'A1 没记录 → null（prompt 逐字不变）');
  eq(cutLine({ ...CUT_OK, reason: 'manual' }), null, 'A2 手动打断不注入（那不是对方插话）');
  eq(cutLine({ ...CUT_OK, reason: 'reflex' }), null, 'A3 反射抢也不注入');
  eq(cutLine({ ...CUT_OK, text: '' }), null, 'A4 空台词 → null');
  eq(cutLine({ ...CUT_OK, text: '好。', totalChars: 2, charsSpoken: 1 }), null,
    'A5 两个字被打断不算"有信息没说完"');

  const l = cutLine(CUT_OK);
  assert(/上一句话被打断了/.test(l), 'A6 说的是"上一句话被打断了"', l);
  assert(new RegExp(`说到 7 \\/ ${TOTAL} 个字就停了`).test(l), 'A7 给出进度（7 / ${TOTAL} 个字）', l);
  assert(l.includes(LONG), 'A8 引了原句（她得认出是哪句）', l);
  assert(/对方没听到后面/.test(l), 'A9 说清楚"对方没听到"（不然她会以为对方听到了）', l);

  const near = cutLine({ ...CUT_OK, charsSpoken: 20, totalChars: 21 });
  assert(/快说完了/.test(near), 'A10 快说完时换说法（20/21）', near);

  const longLine = cutLine({ ...CUT_OK, text: LONG.repeat(3), totalChars: TOTAL * 3 });
  assert(/（后略）/.test(longLine), 'A11 原句过长会截断并标注', longLine);
  assert(longLine.length <= CUT.maxLineChars, 'A12 截断后整行不超过上限', String(longLine.length));

  const old = cutLine({ ...CUT_OK, agoSec: 3.4 });
  assert(/约 3 秒前/.test(old), 'A13 隔了几秒会写出来（约 3 秒前）', old);
  assert(!/秒前/.test(cutLine({ ...CUT_OK, agoSec: 0.4 })), 'A14 刚刚就不写时间（省字）');

  eq(cutLine({ ...CUT_OK, agoSec: CUT.ttlSec + 0.1 }), null, 'A15 超过 TTL 不再提');
  assert(cutLine({ ...CUT_OK, agoSec: CUT.ttlSec }) !== null, 'A16 正好 TTL 还算数（<=）');

  // 进度不能越界（脏数据不该让她说"说到 30/24 个字"）
  const clamped = cutLine({ ...CUT_OK, charsSpoken: 999 });
  assert(new RegExp(`${TOTAL} / ${TOTAL}`).test(clamped), 'A17 进度夹到 total 以内', clamped);

  /* ── 边界形态（23 号）：heard 给了"对方实际听到的那几个字" ──
   * 没有 heard 就走上面 A6–A9 的进度措辞，所以这两组必须都能渲染 —— 旧日志、
   * 手写样本没有那个字段，不能因此整节消失。 */
  const CUT_HEARD = { ...CUT_OK, heard: LONG.slice(0, 7) };
  const h = cutLine(CUT_HEARD);
  assert(/对方只听到/.test(h), 'A21 有边界时给"对方只听到「…」"', h);
  assert(h.includes(LONG.slice(0, 7)), 'A22 听到的那半句逐字在行内（前 7 字）', h);
  assert(!h.includes(LONG.slice(7, 15)), 'A23 默认**不**把没听到的那段递过去（剩下她在 memory 里有）', h);
  assert(/剩下的他没听到/.test(h), 'A23b 但要说清楚"剩下的没听到"（不然她以为说完了）', h);
  assert(!/说到 \d+ \/ \d+ 个字/.test(h), 'A24 有边界就**不再**让她自己数"第几个字"', h);

  /* ① 一个字都没出口：旧措辞会说"说到 0 / N 个字就停了…对方没听到后面"，
   * 读起来像对方听到了一点。真相是 pre-roll 都没说完就被插话了。 */
  const zero = cutLine({ ...CUT_OK, charsSpoken: 0, heard: '' });
  assert(/一个字都还没出口/.test(zero), 'A25 一个字都没出口时单独说（不说"第 0 个字"）', zero);
  assert(/什么都没听到/.test(zero), 'A26 并且明确"对方什么都没听到"', zero);
  assert(!/没听到后面/.test(zero), 'A27 不能既说"什么都没听到"又说"没听到后面"', zero);

  /* ② 整句都出口了（打断落在句尾静音里）：旧措辞最高只到"快说完了"，
   * 到 100% 时依然写"对方没听到后面"——那是假话，她会去补一句对方全听见的话。 */
  const done = cutLine({ ...CUT_OK, charsSpoken: TOTAL, heard: LONG });
  assert(/其实说完了/.test(done), 'A28 全说完了就说全说完了', done);
  assert(!/没听到后面/.test(done), 'A29 全说完了不许再说"对方没听到后面"（假话）', done);

  /* ③ 脏数据：heard 与 charsSpoken 对不上（换行/裁剪/旧版本）→ 退回进度措辞，不崩 */
  const messy = cutLine({ ...CUT_OK, heard: '只有五个字' });
  assert(/说到 7 \/ |说到 7\s*\//.test(messy) || /个字就停了/.test(messy),
    'A30 heard 与 charsSpoken 不一致时退回进度措辞（不信单边数据）', messy);

  /* ④ 超长边界：head 保尾部（贴边界的那几个字才是接头处），tail 截尾 */
  /* 要长到两头都超：5 倍 LONG = 130 字，切在 60 字处 → head 60 字、tail 70 字，
   * 两个上限（28 / 32）都触发。3 倍只有 78 字，tail 18 字根本不截 —— 那样
   * A33 永远真，是个假断言。 */
  const BIG = LONG.repeat(5);
  const veryLong = cutLine({
    reason: 'player',
    text: BIG,
    totalChars: BIG.length,
    charsSpoken: 60,
    agoSec: 0.5,
    heard: BIG.slice(0, 60),
    showUnsaid: true, // 截断只发生在"给了 tail"那一档
  });
  assert(/（前 \d+ 字略）/.test(veryLong), 'A31 听到的那半句太长时保留尾部并标注略去多少', veryLong);
  assert(veryLong.includes(BIG.slice(60 - CUT.maxHearChars + 1, 60)), 'A32 保留的是**紧贴边界**的尾部（接头处）', veryLong);
  assert(/（后 \d+ 字略）/.test(veryLong), 'A33 没听到的那半句太长时截尾并标注', veryLong);
  assert(veryLong.includes(BIG.slice(60, 60 + 8)), 'A33b 补的那段从边界后第一个字开始（要补的正是它）', veryLong);
  assert(veryLong.length <= CUT.maxLineChars, 'A34 再长也不超过整行上限', String(veryLong.length));

  /* 两档的取舍：同一份记录，只差 showUnsaid */
  const noTail = cutLine({ ...CUT_HEARD, showUnsaid: false });
  const withTail = cutLine({ ...CUT_HEARD, showUnsaid: true });
  assert(noTail.length < withTail.length, 'A36 不给 tail 的那档必须更短（省的就是那 30 来字）',
    `${noTail.length} vs ${withTail.length}`);
  assert(!noTail.includes(LONG.slice(7)), 'A37 不给 tail 时，第 8 字往后一个都不能出现', noTail);
  assert(withTail.includes(LONG.slice(7, 15)), 'A38 给了 tail 才出现后面那段', withTail);
  assert(noTail.length <= CUT.maxLineChars && withTail.length <= CUT.maxLineChars,
    'A39 两档都不超行宽', `${noTail.length} / ${withTail.length}`);

  /* ⑤ 引用结尾不叠标点：原句自带「。」时不能再加一个「。」 */
  const punct = cutLine({ reason: 'player', text: '别迟到。', totalChars: 4, charsSpoken: 1, agoSec: 0.2, heard: '别' });
  assert(!/。」。/.test(punct), 'A35 引号内结尾标点不叠（别出现「别迟到。」。）', punct);

  eq(describeCut(null), '—', 'A18 面板标签：没有时是 —');
  assert(new RegExp(`7/${TOTAL}`).test(describeCut(CUT_OK)), 'A19 面板标签带进度', describeCut(CUT_OK));
  assert(/manual/.test(describeCut({ ...CUT_OK, reason: 'manual' })), 'A20 手动打断在面板上标明不注入');
}

/* ══════════════════════════════════════════════════════════════
 * B 预算与词汇（prompt 是稀缺资源，措辞不能夹带内部 token）
 * ══════════════════════════════════════════════════════════════ */
console.log('B 预算与词汇');
{
  eq(selfVocabIssues(allSelfLines()).length, 0, 'B1 所有措辞（含打断）不含内部 token、不超长',
    JSON.stringify(selfVocabIssues(allSelfLines()).slice(0, 2)));

  for (const r of [...CUT_RULES, ...CUT_RULES_SOFT]) {
    assert(r.length <= 70, 'B2 每条规矩 ≤ 70 字', `${r.length}：${r}`);
    assert(!/[a-z]{3,}/i.test(r), 'B3 规矩里不出现英文标识符', r);
  }
  eq(CUT_RULES.length, 4, 'B4 硬规则四条（第三条拆成"可以说什么"+"不许说什么"）');
  eq(CUT_RULES_SOFT.length, 3, 'B4b 软规则仍保留三条（A/B 要能造对照组）');
  assert(
    CUT_RULES.some((r) => /不要评价对方/.test(r) && /没在听/.test(r) && /插嘴/.test(r)),
    'B4c 硬规则明确禁**指摘**（评价听力 / 指责插话），不只是禁道歉',
    CUT_RULES.join(' | '),
  );
  eq(cutRules(null), CUT_RULES, 'B4d 默认用硬规则');
  eq(cutRules({ looseRules: true }), CUT_RULES_SOFT, 'B4e looseRules 能给 A/B 切回软规则');
  /* 这一条是踩过的坑：给了正面许可句式，模型会当成要求、每句都说（25 号：71/84）。
   * 规矩里不许出现"可以说「…」"这类示范。 */
  assert(!CUT_RULES.some((r) => /可以(顺口)?说/.test(r)), 'B4f 规矩里不给正面示范句式（会被读成要求）',
    CUT_RULES.join(' | '));

  // 不许变成"播报"：那正是 14 号文档里 SELF_RULES 第 2 条要挡的
  const l = cutLine(CUT_OK);
  assert(!/不好意思|抱歉/.test(l), 'B5 事实行里不夹道歉客套', l);
  assert(CUT_RULES.some((r) => /不要播报|不必为被打断道歉/.test(r)), 'B6 规矩里明确禁止播报/道歉');
}

/* ══════════════════════════════════════════════════════════════
 * C prompt 注入
 * ══════════════════════════════════════════════════════════════ */
console.log('C prompt');
{
  const p0 = buildSystemPrompt(persona, { turnId: 7 });
  const pNull = buildSystemPrompt(persona, { turnId: 7, interrupted: null });
  eq(p0 === pNull, true, 'C1 传 null 与不传逐字相同');
  assert(!p0.includes('你上一句话没说完'), 'C2 没有记录时不该有这一节');

  const p1 = buildSystemPrompt(persona, { turnId: 7, interrupted: CUT_OK });
  assert(p1.includes('## 你上一句话没说完'), 'C3 有记录时插入一节');
  assert(p1.includes(cutLine(CUT_OK)), 'C4 那一节里确实是这句话');
  for (const r of cutRules(CUT_OK)) assert(p1.includes(r), `C5 规矩带上了：${r.slice(0, 12)}…`);

  /* 对照组：同一条记录 + looseRules → 注入的是旧三条，不该出现新那条禁令 */
  const p1s = buildSystemPrompt(persona, { turnId: 7, interrupted: { ...CUT_OK, looseRules: true } });
  for (const r of CUT_RULES_SOFT) assert(p1s.includes(r), `C5b 软规则也带上了：${r.slice(0, 12)}…`);
  assert(!p1s.includes(CUT_RULES[2]), 'C5c 软规则那档不出现"不要评价对方"那条（否则两组没差别）');
  assert(p1s.length < p1.length, 'C5d 软规则那档更短（少一条，也少几个例子）', `${p1s.length} vs ${p1.length}`);

  const growth = p1.length - p0.length;
  assert(growth > 100 && growth < 400, 'C6 prompt 增量在 100~400 字之间（可接受）', String(growth));

  // 顺序：身体 → 上一句 → 对方。反了会把"没说完"读成姿势的一部分
  const selfState = {
    playing: true, tokens: ['nod'], active: ['nod'], elapsedSec: 0.5, durationSec: 1.4, source: 'dialogue',
  };
  const p2 = buildSystemPrompt(persona, {
    turnId: 7,
    self: selfState,
    interrupted: CUT_OK,
    gesture: { reason: 'ok', sem: 'wave', conf: 0.9, certainty: 'clear', visibility: 'clear', seenRatio: 0.9 },
  });
  const iSelf = p2.indexOf('## 你自己此刻的身体');
  const iCut = p2.indexOf('## 你上一句话没说完');
  const iGes = p2.indexOf('## 这一轮你同时看见的');
  assert(iSelf >= 0 && iCut > iSelf, 'C7 打断那节在身体之后', `${iSelf} / ${iCut}`);
  assert(iGes > iCut, 'C8 又在这一轮观测之前（我 → 我刚说的 → 对方）', `${iCut} / ${iGes}`);

  /* 两边可以共存：动作被打断 + 台词被打断各说一句。
   * 上面那份 self 是"还在演"，那时回灌说的是"会被顶掉"——要验 cut 措辞得换一份
   * "已经停了"的 state（真实打断后就是这个形状）。 */
  const p2b = buildSystemPrompt(persona, {
    turnId: 7,
    self: {
      playing: false,
      tokens: [],
      active: [],
      elapsedSec: 0,
      durationSec: 0,
      source: null,
      last: { tokens: ['nod'], outcome: 'cut', playedSec: 0.7, durationSec: 1.6, agoSec: 1.4 },
    },
    interrupted: CUT_OK,
  });
  assert(/上一轮的动作被打断了/.test(p2b), 'C9 动作 cut 与台词 cut 同时在场（不互相顶掉）', p2b.slice(0, 400));

  eq(buildUserMessage('你好', 7) === 'turn_id 用 7。玩家说：「你好」', true,
    'C10 user 消息一个字都没被改（这不是玩家输入）');
}

/* ══════════════════════════════════════════════════════════════
 * D 数据来源：lipsync.progress
 * ══════════════════════════════════════════════════════════════ */
console.log('D 口型进度');
{
  let t = 1000;
  const ls = createLipsync({ now: () => t });
  ls.begin('你好呀，今天怎么样', 1000);

  const p0 = ls.progress(1000);
  eq(p0.charsSpoken, 0, 'D1 刚开口：出口 0 个字');
  eq(p0.totalChars, '你好呀，今天怎么样'.length, 'D2 totalChars = 台词长度');
  eq(p0.elapsedMs, 0, 'D3 计时从 onstart 算');

  t = 1300;
  ls.word({ charIndex: 0, charLength: 1, atMs: t });
  eq(ls.progress().charsSpoken, 1, 'D4 一条边界 = 一个字');

  t = 1900;
  ls.word({ charIndex: 1, charLength: 2, atMs: t });
  const p2 = ls.progress();
  eq(p2.charsSpoken, 3, 'D5 charLength 是 2 就加 2（"你好" 一起报）');
  eq(p2.elapsedMs, 900, 'D6 elapsedMs 跟注入时钟走');

  ls.stop();
  eq(ls.progress().active, false, 'D7 stop 之后不再 active');
  eq(ls.progress().charsSpoken, 3, 'D8 但进度还在（打断要读的就是这个）');

  ls.begin('下一句', 3000);
  eq(ls.progress(3000).charsSpoken, 0, 'D9 新一句重新计数');
}

/* ══════════════════════════════════════════════════════════════
 * E 打断怎么记下"说到哪儿"
 * ══════════════════════════════════════════════════════════════ */
console.log('E 记下');
{
  const clock = { t: 1000, ms: () => clock.t, sec: () => clock.t / 1000 };
  const ttsState = { speaking: true };
  const ls = createLipsync({ now: clock.ms });
  const player = createPlayer(null, { now: clock.sec });
  const chain = createFillerChain({ speak: () => new Promise(() => {}), now: clock.ms, enabled: () => true });

  const it = createInterrupt({
    tts: () => ({ get speaking() { return ttsState.speaking; }, cancel() { ttsState.speaking = false; } }),
    lipsync: () => ({ get active() { return ls.active; }, progress: (a) => ls.progress(a), stop: () => ls.stop() }),
    player: () => ({ get state() { return player.state; }, stop: () => player.stop() }),
    filler: () => ({ get phase() { return chain.phase; }, stop: () => chain.stop() }),
    now: clock.ms,
  });

  ls.begin(LONG, clock.ms());
  clock.t += 300;
  ls.word({ charIndex: 0, charLength: 1, atMs: clock.ms() });
  clock.t += 300;
  ls.word({ charIndex: 1, charLength: 2, atMs: clock.ms() });
  chain.start();

  const r = it.run('player');
  eq(r.did, true, 'E1 掐了一次');
  const cut = it.last();
  eq(cut?.text, LONG, 'E2 记下了原句');
  eq(cut?.charsSpoken, 3, 'E3 记下了出口几个字');
  eq(cut?.totalChars, TOTAL, 'E4 记下了总字数');
  eq(cut?.spokenMs, 600, 'E5 记下了说了多久（onstart 起算）');
  eq(cut?.reason, 'player', 'E6 记下了谁掐的');
  assert(cut.agoSec >= 0 && cut.agoSec < 0.1, 'E7 agoSec 从此刻算', String(cut?.agoSec));

  const taken = it.take();
  eq(taken.text, LONG, 'E8 take 拿得到');
  eq(it.last(), null, 'E9 take 之后 peek 是 null（不会在后续回合反复念）');
  assert(it.events.at(-1)?.speech?.text === LONG, 'E10 事件列表里另存一份（日志不受 take 影响）');

  // 只掐身体、没有在说的台词 → 不产生"话没说完"
  clock.t += 100;
  player.play(compilePlan({ turn_id: 1, intent: 't', self_check: { want_to_convey: ['t'] }, utterance: { text: '嗯。' }, timeline: [{ t0: 0, dur: 0.6, ch: GESTURES.nod?.ch ?? 'head', sem: 'nod' }], expression: [], gaze: [] }), { source: 'dialogue' });
  it.run('player');
  eq(it.last(), null, 'E11 没有台词在说时，不记"话没说完"');
}

/* ══════════════════════════════════════════════════════════════
 * F 回路：真器件跑一遍，下一轮 prompt 里真的出现了
 * ══════════════════════════════════════════════════════════════ */
console.log('F 回路');
{
  const clock = { t: 5000, ms: () => clock.t, sec: () => clock.t / 1000 };
  const ttsState = { speaking: true };
  const ls = createLipsync({ now: clock.ms });
  const player = createPlayer(null, { now: clock.sec });
  const chain = createFillerChain({ speak: () => new Promise(() => {}), now: clock.ms, enabled: () => true });
  const it = createInterrupt({
    tts: () => ({ get speaking() { return ttsState.speaking; }, cancel() { ttsState.speaking = false; } }),
    lipsync: () => ({ get active() { return ls.active; }, progress: (a) => ls.progress(a), stop: () => ls.stop() }),
    player: () => ({ get state() { return player.state; }, stop: () => player.stop() }),
    filler: () => ({ get phase() { return chain.phase; }, stop: () => chain.stop() }),
    now: clock.ms,
  });

  // 她正在说一句、同时手上有动作
  player.play(compilePlan({ turn_id: 1, intent: 't', self_check: { want_to_convey: ['t'] }, utterance: { text: LONG }, timeline: [{ t0: 0, dur: 0.6, ch: 'head', sem: 'nod' }, { t0: 0.6, dur: 0.6, ch: 'head', sem: 'tilt_right' }], expression: [], gaze: [] }), { source: 'dialogue' });
  clock.t += 100;
  player.sample(0.1);
  ls.begin(LONG, clock.ms());
  for (let i = 0; i < 7; i++) {
    clock.t += 210;
    ls.word({ charIndex: i, charLength: 1, atMs: clock.ms() });
    player.sample(0.21);
  }

  // 玩家插话
  it.run('player');
  clock.t += 40;
  const interrupted = it.take();
  const prompt = buildSystemPrompt(persona, {
    turnId: 8,
    self: player.state,
    interrupted,
  });

  assert(/## 你上一句话没说完/.test(prompt), 'F1 下一轮的 prompt 里有这一节');
  /* 边界形态：7 条边界 → 对方听到前 7 个字。所以 prompt 里应当**同时**有
   * "听到的那 7 字" 与 "第 8 字起的那段"，而不是整句原样。 */
  assert(prompt.includes(LONG.slice(0, 7)), 'F2 有对方听到的那半句（前 7 字）', '（对不上）');
  assert(/剩下的他没听到/.test(prompt), 'F3 说清楚"剩下的没听到"（默认不给那段内容）');
  assert(/对方只听到/.test(prompt), 'F3b 用的是边界措辞（不是让她自己数第几个字）');
  assert(!/说到 \d+ \/ \d+ 个字/.test(prompt), 'F3c 有边界时不再出现"说到 N / M 个字"');
  assert(/上一轮的动作被打断了/.test(prompt), 'F4 动作那半也在（同一次打断，两个事实）');
  assert(!/对方没听到后面.*对方没听到后面/s.test(prompt), 'F5 不重复同一句');
}

console.log(`\n${n} 项断言，失败 ${bad} 项`);
if (bad) process.exitCode = 1;
