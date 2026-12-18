/**
 * 身体仲裁自检
 *
 * 这个模块没有画面、没有声音，坏了的表现是"偶尔两句台词叠在一起"或者
 * "她连着抽两下"——都很难复现、也很难判断是不是它的锅。所以把每一条
 * 规则都变成断言：
 *
 *   1) 优先级顺序（对话 > 反射 > 回想 > 空闲）
 *   2) 高可以抢低，低不能抢高
 *   3) 同一来源重入 = 续锁，不是抢
 *   4) 锁按时过期 —— 忘了 release 不会把她锁死
 *   5) 每一次授予/拒绝都要有 reason，日志和面板才说得清"为什么没动"
 *
 *   node scripts/check-arbiter.js
 */

import { createArbiter, PRIORITY, DEFAULT_HOLD_MS } from '../src/play/arbiter.js';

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

/** 假时钟：只测"谁能在什么时候拿到"，不测真实调度 */
function harness(opts = {}) {
  let t = 1000;
  const a = createArbiter({ now: () => t, ...opts });
  return {
    a,
    get t() {
      return t;
    },
    advance(ms) {
      t += ms;
    },
    wake(p) {
      return p;
    },
  };
}

/* ── A. 优先级表本身就是产品规则 ── */
section('A. 优先级');
{
  assert(Object.keys(PRIORITY).length === 4, `A1 应该正好 4 个来源，实际 ${Object.keys(PRIORITY).length}`);
  assert(PRIORITY.dialogue > PRIORITY.reflex, 'A2 对话必须高于反射（说话时不该被回声抢走）');
  assert(PRIORITY.reflex > PRIORITY.recall, 'A3 反射必须高于回想（"刚才没瞧见"不该顶掉当下动作）');
  assert(PRIORITY.recall > PRIORITY.idle, 'A4 回想高于空闲');
  assert(DEFAULT_HOLD_MS >= 500 && DEFAULT_HOLD_MS <= 1200, `A5 默认持有期 ${DEFAULT_HOLD_MS} ms 应在 0.5–1.2 s`);

  const h = harness();
  let threw = false;
  try {
    h.a.request('dialog'); // 拼错
  } catch {
    threw = true;
  }
  assert(threw, 'A6 未知来源必须抛错（拼错名字静默降级比抛错难查得多）');
  assert(h.a.holder === null, 'A7 抛错不应影响已有状态');
}

/* ── B. 空闲 ── */
section('B. 空闲授予');
{
  const h = harness();
  const r = h.a.request('reflex');
  assert(r.granted === true, 'B1 空闲时任何来源都能拿到');
  assert(r.reason === 'idle', `B2 理由应为 idle，实际 ${r.reason}`);
  assert(h.a.holder?.source === 'reflex', 'B3 授予后持有者是它');
  assert(h.a.holder?.ageMs === 0, `B4 刚授予时 ageMs 应为 0，实际 ${h.a.holder?.ageMs}`);
}

/* ── C. 低不能抢高 ── */
section('C. 让位');
{
  const h = harness();
  h.a.request('reflex');
  const r = h.a.request('recall');
  assert(r.granted === false, 'C1 反射持有期间，回想必须让位');
  assert(r.reason === 'lower-priority', `C2 理由应为 lower-priority，实际 ${r.reason}`);
  assert(r.holder?.source === 'reflex', 'C3 拒绝时要能说清让给谁（日志/面板靠它）');
  assert(h.a.holder?.source === 'reflex', 'C4 被拒不应改变持有者');

  const again = h.a.request('reflex');
  assert(again.granted === true, 'C5 同一来源重入要放行');
  assert(again.reason === 'renew', `C6 理由应为 renew，实际 ${again.reason}`);

  h.advance(300);
  h.a.request('reflex');
  assert(h.a.holder?.ageMs === 0, 'C7 续锁要把起点推到这次申请（ageMs 归零）');
}

/* ── D. 高可以抢低 ── */
section('D. 抢占');
{
  const h = harness();
  h.a.request('reflex', { holdMs: 2000 });
  const r = h.a.request('dialogue');
  assert(r.granted === true, 'D1 对话可以抢反射');
  assert(r.reason === 'preempt', `D2 理由应为 preempt，实际 ${r.reason}`);
  assert(h.a.holder?.source === 'dialogue', 'D3 抢占后持有者是对话');
  assert(h.a.stats().preempted === 1, `D4 preempted 应记 1，实际 ${h.a.stats().preempted}`);

  const back = h.a.request('reflex');
  assert(back.granted === false, 'D5 反射不能反抢正在说话的对话');
  assert(back.reason === 'lower-priority', 'D6 理由同上');
}

/* ── E. 过期：最关键的兜底 ── */
section('E. 锁会自己过期');
{
  const h = harness();
  h.a.request('reflex', { holdMs: 600 });
  h.advance(601);
  const r = h.a.request('recall');
  assert(r.granted === true, 'E1 过期后低优先级也能进（否则异常一次就永久锁死）');
  assert(r.reason === 'expired', `E2 理由应为 expired，实际 ${r.reason}`);
  assert(h.a.stats().expired >= 1, 'E3 过期要计数（用来观察有没有人漏了 release）');

  // 不申请也能被清掉
  const h2 = harness();
  h2.a.request('dialogue', { holdMs: 500 });
  h2.advance(900);
  assert(h2.a.holder === null, 'E4 tick/读取 holder 时也要把过期锁收掉');
}

/* ── F. release 与按次覆盖 holdMs ── */
section('F. 结束与按次持有期');
{
  const h = harness();
  h.a.request('dialogue', { holdMs: 5000 });
  h.a.release('recall'); // 不是持有者
  assert(h.a.holder?.source === 'dialogue', 'F1 release 别的来源不应生效');
  h.a.release('dialogue');
  assert(h.a.holder === null, 'F2 release 自己的锁后应回到空闲');
  assert(h.a.request('reflex').granted === true, 'F3 释放后别人能拿到');

  // 台词长就多占一会儿：按次覆盖
  const h2 = harness();
  h2.a.request('dialogue', { holdMs: 4000 });
  h2.advance(1200);
  assert(h2.a.holder !== null, 'F4 按次覆盖的持有期要生效（长台词不该 0.8 s 就被抢）');

  // 太小的 holdMs 要兜住，否则等于没锁
  const h3 = harness();
  h3.a.request('recall', { holdMs: 0 });
  h3.advance(60);
  assert(h3.a.holder === null, 'F5 holdMs 下限生效（0 会被抬到 50 ms）');
}

/* ── G. 记账 ── */
section('G. 记账');
{
  const h = harness();
  h.a.request('reflex');
  h.a.request('recall'); // 拒
  h.advance(900);
  h.a.request('dialogue'); // 过期后授予
  const s = h.a.stats();
  assert(s.granted === 2, `G1 granted 应为 2，实际 ${s.granted}`);
  assert(s.denied === 1, `G2 denied 应为 1，实际 ${s.denied}`);
  assert(s.bySource.reflex === 1 && s.bySource.dialogue === 1, 'G3 按来源记账');
  assert(s.deniedBy.recall === 1, `G4 被拒要记在被拒方头上，实际 ${s.deniedBy.recall}`);
  assert(s.holder?.source === 'dialogue', 'G5 stats 里带当前持有者');

  h.a.reset();
  const z = h.a.stats();
  assert(z.granted === 0 && z.denied === 0 && z.holder === null, 'G6 reset 清空计数与锁');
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
console.log(`${DIM}  身体仲裁：对话 > 反射 > 回想；同级让位；锁会过期${RESET}`);
