/**
 * 垫音调度自检（P4）
 *
 * 为什么要有它：`play/filler.js` 的全部行为是**时间**上的，靠读代码只能确认
 * "看起来接上了"，确认不了「真话在 2.0 s 到的时候，队列里还有没有声音」。
 * 而这句话正是这一版要修的 bug —— 第一版垫两条（≈1 s）就没了，剩下 1 s 静音。
 *
 * 所以这里注入假时钟 + 假 speak：不发声、秒级跑完，但**时间线是真的**。
 *
 *   node scripts/check-filler.js
 */

import {
  createFillerChain,
  FILLER_POOL,
  FILLER_BUDGET_MS,
  FILLER_MAX,
} from '../src/play/filler.js';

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
/** 让链里的 Promise 微任务跑完（一次宏任务足够，链只有一层 .then） */
const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * 造一个可控的沙发：假时钟 + 假引擎。
 * `finish(ms)` = "当前这条播了 ms 毫秒之后结束"。链里所有时间判断都读 t。
 */
function harness(opts = {}) {
  let t = 0;
  const calls = [];
  let pending = null;
  let sounds = 0;

  const speak = (text, o = {}) => {
    calls.push({ text, at: t });
    o.onStart?.(); // 假装引擎立刻起播（真机上是 100~300 ms，这里不关心）
    if (opts.throwOnSpeak) throw new Error('引擎没起来');
    return new Promise((res) => {
      pending = { text, res };
    });
  };

  const chain = createFillerChain({
    speak,
    now: () => t,
    onFirstSound: () => {
      sounds += 1;
    },
    ...opts.chain,
  });

  return {
    chain,
    calls,
    sounds: () => sounds,
    get t() {
      return t;
    },
    get pending() {
      return pending;
    },
    async finish(ms) {
      t += ms;
      const p = pending;
      pending = null;
      p?.res();
      await tick();
    },
  };
}

/* ── A. 开口第一声：立刻、且足够短 ── */
section('A. 提交即出声');
{
  const h = harness();
  h.chain.start();
  assert(h.calls.length === 1, `A1 start() 必须同步排上第一条，实际 ${h.calls.length}`);
  assert(h.calls[0]?.at === 0, `A2 第一条要在 0 ms 排上，实际 +${h.calls[0]?.at}`);
  assert(h.calls[0]?.text === FILLER_POOL[0].text, `A3 第一条应该是「${FILLER_POOL[0].text}」`);
  assert((FILLER_POOL[0]?.ms ?? 9999) <= 400, 'A4 第一条必须短：模型很快答复时，赔的就是这一条');
  assert(h.sounds() === 1, `A5 onFirstSound 只该回调一次，实际 ${h.sounds()}`);
  assert(h.chain.stats.seamAt(0) === null, 'A6 队列里有声音时，seamAt 必须为 null（量不到缝）');
}

/* ── B. 主契约：真话到达那一刻，队列里必须有声音 ── */
section('B. 不断声：2.0 s 时仍在说话');
{
  const h = harness();
  h.chain.start();

  // 按词表标称时长把前三条播完（0.3 / 0.8 / 0.7 s）
  await h.finish(FILLER_POOL[0].ms);
  assert(h.pending !== null, 'B1 第一条播完必须立刻排上下一条（不留缝）');
  const t1 = h.calls[1]?.at;
  assert(t1 === h.t, `B2 第二条要与第一条首尾相接，实际差 ${h.t - t1} ms`);

  await h.finish(FILLER_POOL[1].ms);
  assert(h.pending !== null, 'B3 第二条播完仍要接上');

  await h.finish(FILLER_POOL[2].ms);
  // 到这里 t≈1.8 s，第 4 条刚排上（0.5 s）—— 实测 LLM P50 是 2.02 s
  assert(h.t < 2000, `B4 三条之后应还没到 2.0 s，实际 ${h.t} ms（词表变长了要一起改）`);
  const covering = h.pending !== null;
  const coversUntil = (h.calls.at(-1)?.at ?? 0) + (FILLER_POOL[3]?.ms ?? 0);
  assert(covering && coversUntil >= 2000, `B5 2.0 s 时必须还有声音：当前只盖到 ${coversUntil} ms`);
  assert(h.chain.stats.seamAt(2000) === null, 'B6 有声音在播时不该算出"缝"');
}

/* ── C. 真话到了就收手 ── */
section('C. 真话排上后不再续垫');
{
  const h = harness();
  h.chain.start();
  await h.finish(FILLER_POOL[0].ms);
  const before = h.calls.length;

  h.chain.markSpeechReady();
  assert(h.chain.phase === 'ready', `C1 markSpeechReady 应切到 ready，实际 ${h.chain.phase}`);

  await h.finish(FILLER_POOL[1].ms);
  assert(h.calls.length === before, `C2 ready 之后不该再排垫音，实际多了 ${h.calls.length - before} 条`);
  assert(h.chain.stats.idleAt === h.t, 'C3 idleAt 要落在最后一条结束的时刻（衔接缝的起点）');
  assert(h.chain.stats.seamAt(h.t + 180) === 180, `C4 seamAt 应为 180，实际 ${h.chain.stats.seamAt(h.t + 180)}`);
}

/* ── D. 两道止损：预算与条数 ── */
section('D. 模型真卡住时安静下来');
{
  const h = harness();
  h.chain.start();
  let guard = 0;
  while (h.pending && guard < 20) {
    await h.finish(FILLER_POOL[Math.min(h.calls.length - 1, FILLER_POOL.length - 1)].ms);
    guard += 1;
  }
  assert(h.calls.length <= FILLER_MAX, `D1 最多 ${FILLER_MAX} 条，实际 ${h.calls.length}`);
  assert(h.pending === null, 'D2 到上限必须停下来（不能无限「嗯」）');
  assert(h.calls.at(-1).at < FILLER_BUDGET_MS, `D3 最后一条的启动时刻应仍在预算内，实际 +${h.calls.at(-1).at}`);

  // 词表本身要够长：四条内必须能盖住实测 P50
  const cum = FILLER_POOL.slice(0, 4).reduce((a, b) => a + b.ms, 0);
  assert(cum >= 2000, `D4 词表前四条累计 ${cum} ms，盖不住实测 P50 2020 ms`);
  assert(FILLER_POOL.every((f) => f.ms > 0 && f.ms <= 900), 'D5 每条都必须 ≤900 ms：真话只能排在它后面');
  const adjacentSame = FILLER_POOL.some((f, i) => i > 0 && f.text === FILLER_POOL[i - 1].text);
  assert(!adjacentSame, 'D6 相邻两条不能是同一个词（听起来像卡带）');
}

/* ── E. 抢占与开关 ── */
section('E. 新回合 / 关语音');
{
  // 新回合 stop：当前这条不打断，但不再续
  const h = harness();
  h.chain.start();
  const n = h.calls.length;
  h.chain.stop();
  await h.finish(FILLER_POOL[0].ms);
  assert(h.calls.length === n, `E1 stop() 之后不该再续垫，实际多了 ${h.calls.length - n} 条`);
  assert(h.chain.phase === 'stopped', 'E2 stop() 应把 phase 置 stopped');

  // 同一实例再 start 要能重新拉起来（并清空计数）
  h.chain.start();
  assert(h.calls.length === n + 1, 'E3 重新 start() 应重新排上第一条');
  assert(h.chain.stats.count === 1, `E4 计数要归零，实际 ${h.chain.stats.count}`);

  // 关语音：一条都不播
  const off = harness({ chain: { enabled: () => false } });
  off.chain.start();
  assert(off.calls.length === 0, `E5 关语音时不该排垫音，实际 ${off.calls.length}`);
  assert(off.chain.phase === 'idle', `E6 关语音后应回到 idle，实际 ${off.chain.phase}`);
}

/* ── F. 引擎起不来也不能把页面卡死 ── */
section('F. speak 抛异常');
{
  const h = harness({ throwOnSpeak: true });
  h.chain.start();
  await tick();
  await tick();
  assert(h.calls.length <= FILLER_MAX, `F1 抛异常时必须被条数上限兜住，实际 ${h.calls.length} 次`);
  assert(h.chain.phase === 'running', 'F2 抛异常不该改变链的状态（后续回合还能用）');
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
console.log(`${DIM}  垫音调度：提交即出声 / 每条 ≤0.8 s / 预算内不断声${RESET}`);
