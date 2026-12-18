/**
 * S3 端到端验收：她**记得**刚才，而且记不清时会老实说不确定
 *
 * 验的是角色身上的四件事（不是面板上多一行字）：
 *   ① 走开 10 秒再回来 → 她说「刚那阵没瞧见你 / 刚才走开了」
 *   ② 余光里做动作、走开、再回来 → 她用**疑问句**提「刚才是挥手吗」
 *   ③ 纯背后做动作 → 回来**不许**点名任何动作（契约反证 + 让位规则）
 *   ④ 最近 3 轮对话真的进了 prompt 上下文块
 * 外加：开关「记得刚才」的 A/B 反证、面板三行、日志带记忆快照、页面无报错。
 *
 * 为什么用真键盘 + 真 teleport：S2 那次「模块测试全绿、真按键没反应」
 * 的教训。而且记忆依赖**时间**：走开多久、把握多少，只有墙上时钟能验。
 *
 *   npm run memory:e2e
 */

import { settlePlayer } from './settle-player.mjs';
import { graphicsArgs } from './graphics-args.mjs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 5204, strictPort: false }, logLevel: 'warn' });
await server.listen();

const browser = await chromium.launch({
  args: [...graphicsArgs],
});
const page = await browser.newPage({ viewport: { width: 1300, height: 820 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.addInitScript(() => localStorage.setItem('npc-web.settings.v1', JSON.stringify({ mode: 'mock' })));
await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 120000 });
// headless 下 SpeechSynthesis 不可控，关掉；气泡 / 动作 / 记忆照常验
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(1200);

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

const recallCount = () =>
  page.evaluate(() => window.__npc.recorder.entries.filter((e) => e.source === 'recall').length);
const reflexCount = () =>
  page.evaluate(() => window.__npc.recorder.entries.filter((e) => e.source === 'reflex').length);

/** 把玩家挪到某处，按帧等门控吸收新位置（软渲染 2–8fps，固定 sleep 不可靠） */
function settleAt(x, z, expectSeen) {
  return settlePlayer(page, x, z, expectSeen);
}

/** 等一次回想落地，顺便把台词、把握、动作、气泡一起捞出来 */
async function waitRecall(base, budget = 7000) {
  return page.evaluate(
    ([from, ms]) =>
      new Promise((resolve) => {
        const t0 = performance.now();
        const tick = () => {
          const n = window.__npc;
          const count = n.recorder.entries.filter((e) => e.source === 'recall').length;
          if (count > from) {
            const r = n.lastRecall;
            return resolve({
              ok: true,
              count: count - from,
              elapsed: Math.round(performance.now() - t0),
              last: r ? {
                kind: r.kind, sem: r.sem, label: r.label, text: r.text,
                confidence: r.confidence, awaySec: r.awaySec,
                certainty: r.certainty, acts: r.acts ?? [],
              } : null,
              speech: document.getElementById('speech-text')?.textContent ?? '',
            });
          }
          if (performance.now() - t0 > ms) return resolve({ ok: false, count: 0, elapsed: ms });
          requestAnimationFrame(tick);
        };
        tick();
      }),
    [base, budget],
  );
}

/** 场景之间清干净：反应状态机、回想触发器、工作记忆都要重置 */
async function resetAll() {
  await page.evaluate(() => {
    const n = window.__npc;
    n.setReaction(true);   // 内部 reaction.reset() + lastGesture=null
    n.setRecall(true);     // 内部 recallTrigger.reset() + memory.clearRecall()
    n.memory.reset();
  });
  await page.waitForTimeout(400);
}

async function press(key) {
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press(key);
}

/** 找一个稳定落在指定可见性档的位置，返回 {x,z,visibility} */
async function findSpot(want) {
  const candidates = [
    [0, 1.6], [0.9, 1.35], [1.35, 0.9], [1.5, 0.35], [1.55, 0.05],
    [1.5, -0.2], [0, -1.6], [-1.5, 0.05],
  ];
  for (const [x, z] of candidates) {
    const at = await settleAt(x, z, null);
    if (at.visibility === want) return { x, z, ...at };
  }
  return null;
}

console.log('\n═══ S3：她记得刚才，而且会承认没看清 ═══\n');

/* ── 0. 校准：找出 peripheral 位置 ── */
console.log('【0】校准：找一个稳定的「余光」位置（视野跟着头走，不能只靠几何角猜）');
const peri = await findSpot('peripheral');
console.log(`  peripheral 位置：${peri ? `(${peri.x}, ${peri.z}) · ${peri.visibility}` : '未找到'}`);
check(!!peri, '应能找到一个稳定的 peripheral 位置（否则【2】无从验起）');
const PERI = peri ?? { x: 1.55, z: 0.05 };

/* ── 1. 走开 10 秒再回来 ── */
console.log('\n【1】站在正面 → 走到背后待 10 秒 → 回正面');
await resetAll();
await settleAt(0, 1.6, true);
const b1 = await recallCount();
await settleAt(0, -1.6, false);
console.log('  背后静置 10 秒（TTL=8s，但「回来」那一刻才结算，所以 10 秒也该记得）…');
await page.waitForTimeout(10000);
const back1 = await settleAt(0, 1.6, true);
const r1 = await waitRecall(b1);
console.log(
  `  门控：vis=${back1.visibility} · 回想：${r1.ok ? `${r1.last?.kind}「${r1.last?.text}」` : '[无回想]'} · ` +
    `离开 ${r1.last?.awaySec?.toFixed?.(1) ?? '—'}s · ${r1.elapsed}ms`,
);
check(r1.ok, '走开再回来应该真的说一句（不是只写在面板里）');
check(r1.last?.kind === 'returned', `应为 returned，实际 ${r1.last?.kind}`);
check(/走开|没瞧见|回来/.test(r1.last?.text ?? ''), `台词要提到刚才离开过，实际「${r1.last?.text}」`);
check((r1.last?.awaySec ?? 0) >= 8, `离开应约 10s，实际 ${r1.last?.awaySec}`);
check((r1.last?.acts ?? []).length > 0, '回想也要真的驱动身体，不是只发文本');
check(r1.count === 1, `一次重新看见只能提一次，实际新增 ${r1.count} 条`);
if (r1.ok) await page.screenshot({ path: path.resolve('shots/memory-1-returned.png') });

/* ── 2. 余光里挥手 → 走开 → 回来，用疑问句确认 ──
 *
 * 这里的重点是**把握决定措辞**：离开越久，exp(-age/tau) 越低，
 * 台词从「刚才是挥手吧？」自动降级成「刚才在比划什么？」。
 * 两档都是正确行为，所以断言跟着实测把握走，而不是硬要求某一句。
 * 模块自检 F15–F19 已经把两档分别钉死，这里验的是整条链在真浏览器里通。
 */
console.log('\n【2】在余光里按 1（挥手）→ 走开约 4 秒 → 回正面');
await resetAll();
const at2 = await settleAt(PERI.x, PERI.z, true);
console.log(`  余光位置：vis=${at2.visibility} seen=${at2.seen}`);
check(at2.visibility === 'peripheral' || at2.visibility === 'partial',
  `应为余光/半遮挡，实际 ${at2.visibility}`);
await press('1');
await page.waitForTimeout(2800);   // 等动作播完 + 反射回声结束，别让台词叠在一起
const b2 = await recallCount();
await settleAt(0, -1.6, false);

// 记忆层：离开期间读上下文块，「上次看见」仍是余光里那次挥手
const linesAbsent = await page.evaluate(() => window.__npc.memoryLines);
console.log(`  离开期间上下文块：${linesAbsent.filter((l) => l.includes('上次看见')).join(' / ')}`);
check(linesAbsent.some((l) => l.includes('挥手')), '记忆层要真的记住瞥到的动作');
check(linesAbsent.some((l) => l.includes('没看清') || l.includes('好像')), '记忆层要标注没看清');
check(linesAbsent.some((l) => l.includes('把握')), '上下文块要把把握写进去');

await page.waitForTimeout(3000);
await settleAt(0, 1.6, true);
const r2 = await waitRecall(b2);
const conf2 = r2.last?.confidence ?? 0;
const named2 = /挥手|点头|竖拇指|举手|耸肩/.test(r2.last?.text ?? '');
console.log(
  `  回想：${r2.ok ? `${r2.last?.kind} / ${r2.last?.sem}「${r2.last?.text}」` : '[无回想]'} · ` +
    `把握 ${Math.round(conf2 * 100)}% · 离开 ${r2.last?.awaySec?.toFixed?.(1) ?? '—'}s`,
);
check(r2.ok, '余光里瞥到过动作，回来应该问一句');
check(r2.last?.kind === 'glimpse', `应为 glimpse，实际 ${r2.last?.kind}`);
check(r2.last?.sem === 'wave', `应记住的是 wave，实际 ${r2.last?.sem}`);
check(r2.last?.certainty === 'glimpsed', `必须标成没看清，实际 ${r2.last?.certainty}`);
check(conf2 > 0 && conf2 <= 1, `把握要在 0..1，实际 ${conf2}`);
check(/[？?]|吧|是不是/.test(r2.last?.text ?? ''), `必须是疑问句，实际「${r2.last?.text}」`);
check(/没瞧|没看|不确|不敢/.test(r2.last?.text ?? ''), `要把不确定的来源说出来，实际「${r2.last?.text}」`);
check(!/wave|out_of_fov|peripheral/i.test(r2.last?.text ?? ''), '台词不许念内部 token');
check(conf2 >= 0.55 ? named2 : !named2,
  `把握 ${Math.round(conf2 * 100)}% 时${conf2 >= 0.55 ? '应该' : '不该'}点名动作，实际「${r2.last?.text}」`);
check(r2.speech === r2.last?.text, `气泡要显示回想台词，实际「${r2.speech}」`);
if (r2.ok) await page.screenshot({ path: path.resolve('shots/memory-2-glimpse.png') });

/* ── 2b. 同样余光挥手，但只走开一瞬：把握应明显更高 ── */
console.log('\n【2b】同样余光按 1，但立刻走回正面（离开更短 → 把握更高）');
await resetAll();
await settleAt(PERI.x, PERI.z, true);
await press('1');
await page.waitForTimeout(2800);
const b2b = await recallCount();
// 精确控制离开时长：settleAt 两次要等 6 帧稳定，软渲染下动辄 3 秒以上，
// 把握会掉到 0.55 以下，测不到「敢点名」那一档。这里在页面内等门控确认
// !seen 之后只再等 1.4 秒（> minAwaySec 1.2，< 2.39 = -tau·ln0.55）就回来。
await page.evaluate(() => new Promise((resolve) => {
  const n = window.__npc;
  n.body.teleport(0, -1.6);
  const t0 = performance.now();
  const tick = () => {
    const e = n.perception?.entities?.find((q) => q.id === 'player_1');
    if (e && !e.seen) {
      setTimeout(() => { n.body.teleport(0, 1.6); resolve(); }, 1400);
    } else if (performance.now() - t0 > 8000) {
      n.body.teleport(0, 1.6);
      resolve();
    } else requestAnimationFrame(tick);
  };
  tick();
}));
await settleAt(0, 1.6, true);
const r2b = await waitRecall(b2b, 6000);
const conf2b = r2b.last?.confidence ?? 0;
console.log(
  `  回想：${r2b.ok ? `「${r2b.last?.text}」` : '[无回想]'} · ` +
    `把握 ${Math.round(conf2b * 100)}% · 离开 ${r2b.last?.awaySec?.toFixed?.(1) ?? '—'}s`,
);
check(r2b.ok, '短离开也应该结算一次回想');
check(r2b.last?.kind === 'glimpse', `短离开仍是 glimpse，实际 ${r2b.last?.kind}`);
check(conf2b >= conf2 - 0.02, `离开越短把握不该更低（${Math.round(conf2b * 100)}% vs ${Math.round(conf2 * 100)}%）`);
if (conf2b >= 0.55) {
  check(/挥手/.test(r2b.last?.text ?? ''), `把握够时要敢点名动作，实际「${r2b.last?.text}」`);
  check(/[？?]|吧|是不是/.test(r2b.last?.text ?? ''), '点名也必须是疑问句');
}
if (r2b.ok) await page.screenshot({ path: path.resolve('shots/memory-2b-confident.png') });

/* ── 3a. 纯背后做动作：S2.5 抢话，回想让位 ── */
console.log('\n【3a】纯背后按 1 → 回正面（反射开）：补话优先，回想必须让位');
await resetAll();
await settleAt(0, -1.6, false);
const b3 = await recallCount();
const f3 = await reflexCount();
await press('1');
await page.waitForTimeout(3000);
await settleAt(0, 1.6, true);
await page.waitForTimeout(1400);
const c3 = await recallCount();
const fx3 = await reflexCount();
console.log(`  回想新增 ${c3 - b3} 条 · 反射新增 ${fx3 - f3} 条`);
check(c3 === b3, '反射已经说了「刚才没瞧见」，回想不许再补一句（让位规则）');
check(fx3 > f3, '重新看见时 S2.5 应补一句 missed_late');

/* ── 3b. 关掉反射：回想的 returned 也不许点名动作 ── */
console.log('\n【3b】同样纯背后按 1，但关掉「看见就回应」→ 回想不许猜动作');
await resetAll();
await page.evaluate(() => window.__npc.setReaction(false));
await settleAt(0, -1.6, false);
const b3b = await recallCount();
await press('1');
await page.waitForTimeout(3000);
await settleAt(0, 1.6, true);
const r3b = await waitRecall(b3b, 6000);
console.log(`  回想：${r3b.ok ? `${r3b.last?.kind}「${r3b.last?.text}」` : '[无回想]'}`);
check(r3b.ok, '关掉反射后，重新看见应由回想接手');
check(r3b.last?.kind === 'returned', `纯视野外只能 returned，实际 ${r3b.last?.kind}`);
check(r3b.last?.sem === null, `纯视野外不许记住任何动作，实际 ${r3b.last?.sem}`);
check(!/挥手|点头|竖拇指|举手|耸肩/.test(r3b.last?.text ?? ''),
  `【契约反证】看不见时不许凭空猜出动作，实际「${r3b.last?.text}」`);
await page.evaluate(() => window.__npc.setReaction(true));

/* ── 4. 最近 3 轮对话进 prompt 上下文块 ── */
console.log('\n【4】连说 4 句，看 prompt 里是不是只留最近 3 轮');
await resetAll();
await settleAt(0, 1.6, true);
const words = ['你好呀', '刚才去哪了', '真的吗', '谢谢啦'];
for (const w of words) {
  await page.evaluate((s) => window.__npc.send(s), w);
  await page.waitForFunction(
    (n) => window.__npc.recorder.entries.filter((e) => e.source !== 'reflex' && e.source !== 'recall').length >= n,
    words.indexOf(w) + 1,
    { timeout: 15000 },
  );
}
await page.waitForTimeout(300);
const memInfo = await page.evaluate(() => {
  const n = window.__npc;
  return {
    lines: n.memoryLines,
    brainLines: n.brain.memory,
    state: n.memoryState,
    logWithMemory: n.recorder.entries.filter((e) => e.memory && e.memory.turns).length,
    turns: n.recorder.entries.length,
  };
});
const joined = memInfo.lines.join('\n');
console.log(`  上下文块：\n    ${memInfo.lines.map((l) => l).join('\n    ')}`);
check(memInfo.state.turns.length === 3, `工作记忆应只留 3 轮，实际 ${memInfo.state.turns.length}`);
check(joined.includes('最近 3 轮对话'), '上下文块要标明轮数');
check(joined.includes('刚才去哪了') && joined.includes('谢谢啦'), '第 2/4 句应在');
check(!joined.includes('你好呀'), '第 1 句应被挤出');
check(memInfo.brainLines.join('\n').includes('谢谢啦'), 'brain.memory 与 memoryLines 同源');
check(memInfo.logWithMemory >= 4, `每条回合日志都要带记忆快照，实际 ${memInfo.logWithMemory}/${memInfo.turns}`);
check(memInfo.state.ttl === 8 && memInfo.state.tau === 4, 'TTL/tau 要和 gate 一致');
await page.screenshot({ path: path.resolve('shots/memory-3-context.png') });

/* ── 5. 开关 A/B 反证 ── */
console.log('\n【5】关掉「记得刚才」→ 走开回来应该什么都不说');
await resetAll();
await page.evaluate(() => window.__npc.setRecall(false));
await settleAt(0, 1.6, true);
const b5 = await recallCount();
await settleAt(0, -1.6, false);
await page.waitForTimeout(2600);
await settleAt(0, 1.6, true);
await page.waitForTimeout(1200);
const c5 = await recallCount();
console.log(`  关掉后回想新增 ${c5 - b5} 条`);
check(c5 === b5, '开关关掉后不该有回想（这是留给对照用的反证）');
await page.evaluate(() => window.__npc.setRecall(true));
// 重新打开不该冒出幽灵回想
await page.waitForTimeout(900);
check(await recallCount() === b5, '重新打开开关不该冒出几秒前的幽灵回想');

/* ── 6. 面板三行 ── */
console.log('\n【6】F2 面板：工作记忆 / 她的回想 / 感知残留');
// 先说一句，让「工作记忆」行有内容可看（【5】的 resetAll 清过）
await page.evaluate(() => window.__npc.send('还记得我吗'));
await page.waitForTimeout(900);
await page.keyboard.press('F2');
await page.waitForTimeout(900);
const rows = await page.evaluate(() => {
  const dl = document.getElementById('perception-stats');
  const out = {};
  const kids = [...dl.children];
  for (let i = 0; i < kids.length; i += 2) out[kids[i].textContent] = kids[i + 1]?.textContent;
  return out;
});
console.log(`  工作记忆：${rows['工作记忆'] ?? '（无）'} · 她的回想：${rows['她的回想'] ?? '（无）'}`);
check('工作记忆' in rows, '面板要有「工作记忆」一行');
check('她的回想' in rows, '面板要有「她的回想」一行');
check('感知残留' in rows, 'gate 的残留记忆要单独成行，别和 S3 混在一起');
check(/\d+\/3 轮/.test(rows['工作记忆'] ?? ''), `工作记忆行要显示轮数，实际「${rows['工作记忆']}」`);
await page.screenshot({ path: path.resolve('shots/memory-4-panel.png') });

/* ── 7. 页面报错 ── */
console.log(errors.length ? `\n页面报错 ${errors.length} 条：\n  ${errors.slice(0, 3).join('\n  ')}` : '\n页面无报错');
check(errors.length === 0, `页面有 ${errors.length} 条报错`);

console.log(`\n${'─'.repeat(60)}`);
if (failures.length) {
  console.log(`✗ ${failures.length} 项不通过：\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
} else {
  console.log('✓ S3 通过：走开回来会提 / 余光瞥到用疑问句 / 纯背后不猜动作 / 3 轮进 prompt / 开关可对照');
}

await browser.close();
await server.close();
