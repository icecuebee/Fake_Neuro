/**
 * 打断自检（`play/interrupt.js` + `play/turns.js`）
 *
 * 这一套要防的三件事都很安静：
 *   · 掐断之后**嘴一直张着**（`tts.cancel()` 不回调 onend，lipsync 退不出激活态）
 *   · 掐断之后**身体继续演**（旧计划还在 player 里跑，直到新计划到达）
 *   · 掐断之后**「被打断」进不了 prompt**（cut 记在下一回合，prompt 早就定格了）
 *
 * 所以这里用真的 `lipsync` / `player` / `filler`，只把 TTS 换成假的 ——
 * 时间轴是真的，`cancel` 的语义（不回调 onend）也是真的。
 *
 *   node scripts/check-bargein.js
 */

import { createLipsync } from '../src/play/lipsync.js';
import { createPlayer } from '../src/play/player.js';
import { createFillerChain } from '../src/play/filler.js';
import { createInterrupt } from '../src/play/interrupt.js';
import { createTurns } from '../src/play/turns.js';
import { selfLine } from '../src/brain/selfState.js';
import { compilePlan } from '../src/compile/compile.js';
import { GESTURES } from '../src/compile/gestures.js';

const DIM = '\x1b[2m';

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

/** 假时钟：毫秒给 lipsync/filler，秒给 player（各自的原生口径） */
function fakeClock(t0 = 1000) {
  let t = t0;
  return {
    ms: () => t,
    sec: () => t / 1000,
    set: (v) => { t = v; },
    add: (d) => { t += d; },
  };
}

/** 造计划（只含 timeline，够 compilePlan 用） */
const planOf = (sems, text = '嗯。') => ({
  turn_id: 1,
  intent: 'test',
  self_check: { want_to_convey: ['test'] },
  utterance: { text },
  timeline: sems.map((sem, i) => ({ t0: i * 0.6, dur: 0.6, ch: GESTURES[sem]?.ch ?? 'head', sem })),
  expression: [],
  gaze: [],
});

/**
 * 一套真器件 + 假引擎。`order` 记下四个收尾动作的**顺序**（顺序本身是设计）。
 */
function build(clock) {
  const order = [];
  const ttsState = { speaking: true, cancels: 0 };

  const ls = createLipsync({ now: clock.ms, seed: 3 });
  const player = createPlayer(null, { now: clock.sec });
  const chain = createFillerChain({
    speak: () => new Promise(() => {}), // 永远播不完：链保持 running
    now: clock.ms,
    enabled: () => true,
  });

  const tts = {
    get speaking() { return ttsState.speaking; },
    cancel() { order.push('tts'); ttsState.cancels += 1; ttsState.speaking = false; },
  };
  const lsProxy = {
    get active() { return ls.active; },
    progress: (atMs) => ls.progress(atMs),
    stop() { order.push('mouth'); ls.stop(); },
  };
  const playerProxy = {
    get state() { return player.state; },
    stop() { order.push('body'); player.stop(); },
  };
  const fillerProxy = {
    get phase() { return chain.phase; },
    stop() { order.push('filler'); chain.stop(); },
  };

  const it = createInterrupt({
    tts: () => tts,
    lipsync: () => lsProxy,
    player: () => playerProxy,
    filler: () => fillerProxy,
    now: clock.ms,
  });

  return { it, ls, player, chain, ttsState, order, tts, lsProxy, playerProxy, fillerProxy };
}

/* ══════════════════════════════════════════════════════════════
 * A 真掐断：四样都要停，顺序要对
 * ══════════════════════════════════════════════════════════════ */
console.log('A 掐断');
{
  const clock = fakeClock();
  const b = build(clock);
  const A = compilePlan(planOf(['nod', 'tilt_right']));

  b.chain.start();
  eq(b.chain.phase, 'running', 'A1 垫音链在跑');

  b.player.play(A, { source: 'dialogue' });
  clock.add(120);
  b.player.sample(0.12);
  eq(b.player.state.playing, true, 'A2 身体在演');

  b.ls.begin('你今天看起来有点累，是不是没睡好？', clock.ms());
  clock.add(300);
  b.ls.word({ charIndex: 0, charLength: 1, atMs: clock.ms() });
  clock.add(220);
  b.ls.word({ charIndex: 1, charLength: 1, atMs: clock.ms() });
  eq(b.ls.active, true, 'A3 口型在跑');

  const speakingLine = selfLine(b.player.state);
  assert(/还在做|顶掉/.test(speakingLine ?? ''), 'A4 打断前：回灌说的是「还在演」', speakingLine);

  const r = b.it.run('player');
  eq(r.did, true, 'A5 真掐断返回 did:true');
  eq(r.before.speaking && r.before.mouth && r.before.body && r.before.filling, true,
    'A6 快照四个都记成"活的"', JSON.stringify(r.before));

  /* 顺序：先断声 → 再闭嘴 → 垫音 → 身体。
   * 先掐 tts 是因为它是唯一还在往外吐字的源头；嘴和身体在静音之后再收。 */
  eq(b.order.join(','), 'tts,mouth,filler,body', 'A7 四步顺序：声 → 嘴 → 垫音 → 身体');

  eq(b.ttsState.cancels, 1, 'A8 tts.cancel 只调一次');
  eq(b.ttsState.speaking, false, 'A9 引擎不再出声');

  /* 这一条是那个"一分钟后还张着嘴"的回归 */
  eq(b.ls.active, false, 'A10 口型退出激活态');
  eq(b.ls.sample(clock.ms() + 60000), null, 'A11 一分钟后采样是闭嘴（不再定格在 aa）');
  eq(b.ls.segments.length, 0, 'A12 stop 把已坐实的段也清了');

  eq(b.player.state.playing, false, 'A13 身体停下');
  eq(b.player.state.last?.outcome, 'cut', 'A14 身体记成 cut（不是 finished）');
  eq(b.player.state.last?.tokens.join(','), 'nod,tilt_right', 'A15 cut 记的是被掐的那一段');
  eq(b.chain.phase, 'stopped', 'A16 垫音链作废');
}

/* ══════════════════════════════════════════════════════════════
 * B 「不行，是白掐了吗」：该不该掐、掐到哪
 * ══════════════════════════════════════════════════════════════ */
console.log('B 不误伤');
{
  // B1 什么都没发生：一个副作用都不许产生（尤其别 cancel —— 那会掐掉刚排上的嗯）
  const clock = fakeClock();
  const b = build(clock);
  b.ttsState.speaking = false;
  const r = b.it.run('player');
  eq(r.did, false, 'B1 静默时 did:false');
  eq(b.order.length, 0, 'B2 静默时一个副作用都没有（不调 cancel）');
  eq(b.ttsState.cancels, 0, 'B3 静默时不 cancel（否则会把刚排上的垫音掐掉）');
  eq(b.it.stats().idle, 1, 'B4 记了 idle 次数');

  // B5 连按两下只掐一次
  const clock2 = fakeClock();
  const b2 = build(clock2);
  b2.chain.start();
  b2.it.run('player');
  const again = b2.it.run('player');
  eq(again.did, false, 'B5 第二次立刻再打断：did:false（已经停了）');
  eq(b2.ttsState.cancels, 1, 'B6 cancel 总共只调了一次');
  eq(b2.it.stats().interrupts, 1, 'B7 只记了一次打断');

  // B8 只静音不掐身体（"让她把手上这个动作做完"的场景）
  const clock3 = fakeClock();
  const b3 = build(clock3);
  b3.player.play(compilePlan(planOf(['palm_up'])), { source: 'dialogue' });
  b3.chain.start();
  b3.it.run('manual', { stopBody: false });
  eq(b3.player.state.playing, true, 'B8 stopBody:false 时身体继续演');
  eq(b3.order.includes('body'), false, 'B9 也没调 player.stop');
  eq(b3.chain.phase, 'stopped', 'B10 但声音与垫音都停了');
}

/* ══════════════════════════════════════════════════════════════
 * C 与回灌的联合：「被打断」这条从死分支变活
 * ══════════════════════════════════════════════════════════════ */
console.log('C 回灌');
{
  const clock = fakeClock();
  const b = build(clock);
  const A = compilePlan(planOf(['nod', 'tilt_right']));
  b.player.play(A, { source: 'dialogue' });
  clock.add(700);
  b.player.sample(0.7);

  const before = selfLine(b.player.state);
  eq(/还在做/.test(before ?? ''), true, 'C1 掐断前是「此刻还在做」', before);

  b.it.run('player');
  clock.add(1400); // 新回合的 prompt 在这之后才定格（LLM 要一两秒）

  const after = selfLine(b.player.state);
  eq(/被打断/.test(after ?? ''), true, 'C2 掐断后是「上一轮被打断」', after);
  eq(/还在做/.test(after ?? ''), false, 'C3 不再谎称还在演');
  assert(/只演到 0\.7 \/ 1\.6 秒/.test(after ?? ''), 'C4 说清楚只演到哪（0.7 / 1.6 秒）', after);

  /* 没有这一版时：cut 要等下一个计划起播才写，而那已晚于 prompt 定格时刻，
   * 所以 C2 那条措辞在真机上**从未出现过**（见 20 号文档 §1）。 */
}

/* ══════════════════════════════════════════════════════════════
 * D 回合号：过期的回合必须能自己发现
 * ══════════════════════════════════════════════════════════════ */
console.log('D 回合号');
{
  const turns = createTurns();
  eq(turns.current, 0, 'D1 起始是 0（哨兵）');
  eq(turns.isCurrent(0), false, 'D2 0 永远不算当前回合');

  const a = turns.open();
  eq(a, 1, 'D3 第一个回合号是 1');
  eq(turns.isCurrent(a), true, 'D4 刚领的号是当前的');

  const b = turns.open();
  eq(turns.isCurrent(a), false, 'D5 新回合一开，旧回合立刻过期');
  eq(turns.isCurrent(b), true, 'D6 新号是当前的');

  const c = turns.open();
  eq(turns.isCurrent(b), false, 'D7 连开三个：只有最后那个活着');
  eq(turns.current, c, 'D8 current 跟着走');

  turns.invalidate();
  eq(turns.isCurrent(c), false, 'D9 手动作废后连当前也没有了');
  eq(turns.current, 0, 'D10 作废后回到 0（没人接班）');

  // 编号单调，不会复用（复用会让旧回调"复活"）
  const ids = [turns.open(), turns.open(), turns.open()];
  eq(new Set(ids).size, 3, 'D11 回合号不复用');
  assert(ids[0] > c, 'D12 作废之后继续往上开（不回退）', `${ids[0]} vs ${c}`);
}

/* ══════════════════════════════════════════════════════════════
 * E 记账：状态栏与真机排查要能看见"掐过几次、谁掐的"
 * ══════════════════════════════════════════════════════════════ */
console.log('E 记账');
{
  const clock = fakeClock();
  const b = build(clock);
  b.chain.start();
  b.it.run('player');
  b.chain.start();
  b.it.run('manual');

  eq(b.it.stats().interrupts, 2, 'E1 两次真掐断');
  eq(b.it.stats().byReason.player, 1, 'E2 按来源分开记（player）');
  eq(b.it.stats().byReason.manual, 1, 'E3 按来源分开记（manual）');

  const evs = b.it.events;
  eq(evs.length, 2, 'E4 事件列表两条');
  eq(evs[0].reason, 'player', 'E5 事件带 reason');
  assert(typeof evs[0].atMs === 'number' && evs[0].atMs >= 1000, 'E6 事件带时刻', String(evs[0].atMs));
  eq(evs[1].before.filling, true, 'E7 快照留在事件里（能回答"当时她还在嗯吗"）');

  /* 相位 ready = "真话已排队、不再续嗯"，它会一直挂着。它**不算**活着的东西 ——
   * 否则空转时打断也会 did:true 并白 cancel 一次 TTS（e2e 的 C1 就是这么红的）。 */
  const clock4 = fakeClock();
  const b4 = build(clock4);
  b4.chain.start();
  b4.chain.markSpeechReady();
  eq(b4.chain.phase, 'ready', 'E8 链进入 ready');
  b4.ttsState.speaking = false;
  eq(b4.it.run('player').did, false, 'E9 ready 相位不算"还在嗯"（空转 did:false）');
  eq(b4.ttsState.cancels, 0, 'E10 也不去 cancel TTS');

  b.it.reset();
  eq(b.it.stats().interrupts, 0, 'E11 reset 清计数');
  eq(b.it.events.length, 0, 'E12 reset 清事件');
}

console.log(`\n${n} 项断言，失败 ${bad} 项`);
if (bad) process.exitCode = 1;
