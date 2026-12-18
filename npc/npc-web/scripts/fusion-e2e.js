/**
 * S3.5 端到端验收：动作的理解范围跟着一句话走
 *
 * 验的是角色身上、日志里、面板上都能查到的七件事：
 *   ① 打字期间挥手 → 提交「再见」→ 她回挥手并提一句（核心）
 *   ② 关掉「对白配动作」→ 帧还在、也认得出，但台词里没有动作（A/B 反证）
 *   ③ 背后说话 + 做动作 → 听觉能穿透，动作结论仍必须沉默（契约反证）
 *   ④ 余光里挥手 → 疑问句 / 含糊，不当成肯定
 *   ⑤ 一句话里连做两个动作 → 分段记录，不揉成一个
 *   ⑥ 没做动作的回合不提动作；最近 3 轮仍进 prompt
 *   ⑦ F2 面板能读到本轮窗口与本轮动作
 *
 * 用真键盘 + 真输入框：S2 那次「模块全绿、真按键没反应」的教训，
 * 而且 S3.5 依赖 focus / input / Enter 这些真实事件，模拟不出来。
 *
 *   npm run fusion:e2e
 */

import { settlePlayer } from './settle-player.mjs';
import { graphicsArgs } from './graphics-args.mjs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 5205, strictPort: false, open: false }, logLevel: 'warn' });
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
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(1200);

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};
const turnCount = () => page.evaluate(() => window.__npc.recorder.entries.length);

/** 等一个新回合落地，把台词 / 动作 / 融合记录 / 气泡一起捞出来 */
async function waitTurn(base, budget = 10000) {
  return page.evaluate(
    ([from, ms]) =>
      new Promise((resolve) => {
        const t0 = performance.now();
        const tick = () => {
          const es = window.__npc.recorder.entries;
          if (es.length > from) {
            const e = es[es.length - 1];
            return resolve({
              ok: true,
              elapsed: Math.round(performance.now() - t0),
              text: e.plan?.utterance?.text ?? '',
              intent: e.plan?.intent ?? '',
              timeline: (e.plan?.timeline ?? []).map((x) => ({ ch: x.ch, sem: x.sem })),
              fusion: e.fusion ?? null,
              source: e.source,
              speech: document.getElementById('speech-text')?.textContent ?? '',
            });
          }
          if (performance.now() - t0 > ms) return resolve({ ok: false, elapsed: ms });
          requestAnimationFrame(tick);
        };
        tick();
      }),
    [base, budget],
  );
}

/** 把玩家挪到某处，按帧等门控吸收新位置（软渲染 2–8fps，固定 sleep 不可靠） */
function settleAt(x, z, expectSeen) {
  return settlePlayer(page, x, z, expectSeen);
}

/** 找一个稳定落在指定可见性档的位置 */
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

/** 场景之间清干净：反射/回想会抢台词，记忆会带「上次看见」，全部隔离 */
async function resetAll({ fusion = true } = {}) {
  await page.evaluate((on) => {
    const n = window.__npc;
    document.activeElement?.blur?.();
    n.setReaction(false);
    n.setRecall(false);
    n.memory.reset();
    n.setFusion(on);
    n.turnWindow.reset();
    // 清掉上一场景留在 history 里的动作帧，否则「没做动作的回合」会串味
    n.pipeline.reset();
  }, fusion);
  await page.waitForTimeout(400);
}

/** 真键盘：点输入框 → 做动作 → 打字 → 回车 */
async function typeAndSend(text, keys = [], gapMs = 2600) {
  await page.click('#input');
  await page.keyboard.type('12345');
  check(await page.inputValue('#input') === '12345', '聊天框中普通数字应原样输入');
  await page.fill('#input', '');
  await page.waitForTimeout(300);
  for (const k of keys) {
    await page.keyboard.press('Alt+' + k);
    await page.waitForTimeout(gapMs);
  }
  await page.fill('#input', text);
  await page.keyboard.press('Enter');
}

const ACTION_WORDS = /挥手|摆手|比划|我看见你|瞧见了|手也举|冲我摆/;

console.log('\n═══ S3.5：动作的理解范围跟着断句走 ═══\n');

/* ── 0. 校准 ── */
console.log('【0】校准：正面 / 背后 / 余光三个位置');
const peri = await findSpot('peripheral');
console.log(`  peripheral：${peri ? `(${peri.x}, ${peri.z}) · ${peri.visibility}` : '未找到'}`);
check(!!peri, '应能找到稳定的余光位置（否则【4】无从验起）');
const PERI = peri ?? { x: 1.55, z: 0.05 };

/* ── 1. 核心：打字期间挥手 ── */
console.log('\n【1】正面 → 开始输入 → 按 1 挥手 → 输入「再见啦」→ 回车');
await resetAll();
await settleAt(0, 1.6, true);
const base1 = await turnCount();
await typeAndSend('再见啦', ['1']);
const r1 = await waitTurn(base1);
console.log(
  `  台词「${r1.text}」· 窗口 ${r1.fusion?.window?.spanSec ?? '—'}s · ` +
    `结论 ${r1.fusion?.gesture?.reason ?? '—'}/${r1.fusion?.gesture?.sem ?? '—'} · ` +
    `${r1.fusion?.gesture?.segments?.length ?? 0} 段 · ${r1.elapsed}ms`,
);
check(r1.ok, '应产生一个对话回合');
check(r1.fusion?.enteredPrompt === true, '动作结论应真的进了 prompt');
check(r1.fusion?.gesture?.reason === 'ok', `窗口里应认出动作，实际 ${r1.fusion?.gesture?.reason}`);
check(/wave/.test(r1.fusion?.gesture?.sem ?? ''), `应认出挥手，实际 ${r1.fusion?.gesture?.sem}`);
check((r1.fusion?.window?.spanSec ?? 0) > 2.0,
  `窗口应长于固定 1.8s（打字跨了整个动作），实际 ${r1.fusion?.window?.spanSec}`);
check(r1.fusion?.window?.clamped === false, '这一步不该被 8s 上限夹掉');
check(r1.fusion?.gesture?.segments?.length === 1, '单次挥手 = 一段');
const seg1 = r1.fusion?.gesture?.segments?.[0];
check(seg1 && seg1.t0 >= r1.fusion.window.since && seg1.t1 <= r1.fusion.window.captureUntil,
  '动作帧确实落在这个断句窗口里（不是从窗口外捞来的）');
check((r1.fusion?.candidates ?? []).includes('wave'), '台词「再见」把 wave 收进了候选集');
check(r1.fusion?.gesture?.certainty === 'observed', '正面看清应标成 observed');
check(!ACTION_WORDS.test(r1.text) && /拜拜|再见/.test(r1.text), `台词应自然道别，不播报识别结果，实际「${r1.text}」`);
check(r1.timeline.some((a) => a.ch === 'arm_r' && a.sem === 'wave'), '她应回挥手（身体上也要有）');
check(r1.speech === r1.text, `气泡应显示这句台词，实际「${r1.speech}」`);
if (r1.ok) await page.screenshot({ path: path.resolve('shots/fusion-1-echo.png') });

/* ── 2. A/B 反证：关掉开关，帧还在、也认得出，但不进 prompt ── */
console.log('\n【2】同样操作，但关掉「对白配动作」');
await resetAll({ fusion: false });
await settleAt(0, 1.6, true);
const base2 = await turnCount();
await page.click('#input');
await page.waitForTimeout(300);
await page.keyboard.press('Alt+1');
await page.waitForTimeout(2600);
// 提交前手动重算一次：证明帧还在 history、识别器也认得出，只是开关挡住了
const probe = await page.evaluate(() => {
  const n = window.__npc;
  const st = n.turnWindow.state.startedAt;
  const now = performance.now() / 1000;
  return st == null ? null : n.observeWindow(st - 0.2, now + 0.3, '再见啦');
});
await page.fill('#input', '再见啦');
await page.keyboard.press('Enter');
const r2 = await waitTurn(base2);
console.log(
  `  手动重算：${probe?.reason}/${probe?.sem} · ${probe?.frames} 帧；台词「${r2.text}」` +
    `（她仍会挥手，那是「再见」的道别规则，不是融合）`,
);
check(probe?.reason === 'ok' && /wave/.test(probe?.sem ?? ''),
  '关掉开关时帧仍在、识别器仍认得出（排除「没认出来」这个伪解释）');
check(r2.ok, '关掉开关也应正常回复');
check(r2.fusion === null, '关掉开关后不应产生融合记录');
check(!ACTION_WORDS.test(r2.text), `台词里不该出现动作，实际「${r2.text}」`);
check(r2.text !== r1.text, '同一句台词，开与关的回复必须不同');
// 注意：这里她**仍然**会挥手 —— mock 的「再见」道别规则本来就带 arm_r wave。
// 那是台词触发的，不是融合触发的。所以反证验「融合意图没发生」而不是验没有挥手。
check(!/同一轮|同时看见|台词和/.test(r2.intent),
  `关掉开关时不应出现融合专属的意图，实际「${r2.intent}」`);
if (r2.ok) await page.screenshot({ path: path.resolve('shots/fusion-2-off.png') });

/* ── 3. 背后沉默：听得见，但动作结论必须是「不知道」 ── */
console.log('\n【3】背后说话 + 背后挥手 → 台词不许提动作');
await resetAll();
await settleAt(0, -1.6, false);
const base3 = await turnCount();
await typeAndSend('我回来啦', ['1']);
const r3 = await waitTurn(base3);
console.log(`  门控 ${r3.fusion?.gesture?.reason ?? '—'} · 台词「${r3.text}」`);
check(r3.fusion?.gesture?.seen === false || r3.fusion?.gesture?.by === 'gate',
  '背后应由门控否决');
check(r3.fusion?.gesture?.sem === null, '看不见时动作结论必须是 null');
check(r3.fusion?.enteredPrompt === false, '看不见时不许进 prompt');
check(!ACTION_WORDS.test(r3.text), `背后说话的台词不该提动作，实际「${r3.text}」`);

/* ── 4. 余光：疑问句，不当肯定 ── */
console.log('\n【4】余光里挥手 → 她只敢含糊地问');
await resetAll();
await settleAt(PERI.x, PERI.z, true);
const base4 = await turnCount();
await typeAndSend('你觉得呢', ['1']);
const r4 = await waitTurn(base4);
console.log(
  `  ${r4.fusion?.gesture?.certainty ?? '—'} · ${r4.fusion?.gesture?.visibility ?? '—'} · 台词「${r4.text}」`,
);
check(r4.fusion?.enteredPrompt === true, '余光里的动作仍应进 prompt（只是措辞含糊）');
check(r4.fusion?.gesture?.certainty === 'glimpsed',
  `余光应标成没看清，实际 ${r4.fusion?.gesture?.certainty}`);
check(/[？?]|没瞧清|不确定|不敢认|好像/.test(r4.text),
  `没看清时应用疑问/含糊措辞，实际「${r4.text}」`);
check(!/我看见你在|一边说一边/.test(r4.text), '没看清不能当成肯定');
if (r4.ok) await page.screenshot({ path: path.resolve('shots/fusion-4-glimpse.png') });

/* ── 5. 一句话里连做两个动作 ── */
console.log('\n【5】一句话里先挥手再点头 → 分段，不揉成一个');
await resetAll();
await settleAt(0, 1.6, true);
const base5 = await turnCount();
await typeAndSend('就这样吧', ['1', '2'], 2000);
const r5 = await waitTurn(base5);
console.log(`  ${r5.fusion?.gesture?.segments?.length ?? 0} 段 · 窗口 ${r5.fusion?.window?.spanSec ?? '—'}s`);
check((r5.fusion?.gesture?.segments?.length ?? 0) === 2,
  `两个动作应分成两段，实际 ${r5.fusion?.gesture?.segments?.length}`);
check((r5.fusion?.window?.spanSec ?? 0) > 3.0, '窗口覆盖两次动作，仍长于 1.8s');
check(r5.fusion?.gesture?.reason === 'ok', '多动作窗口仍能给出一个结论');

/* ── 6. 没做动作的回合不提动作；最近 3 轮仍进 prompt ── */
console.log('\n【6】连说三句不做动作 → 不提动作；prompt 只留最近 3 轮');
await resetAll();
await settleAt(0, 1.6, true);
for (const s of ['第一句闲聊', '第二句闲聊', '第三句闲聊']) {
  const b = await turnCount();
  await typeAndSend(s, [], 0);
  const r = await waitTurn(b);
  check(r.fusion?.gesture?.reason === 'empty', `「${s}」窗口里没动作帧，应记 empty`);
  check(r.fusion?.enteredPrompt === false, `「${s}」不该把动作塞进 prompt`);
  check(!ACTION_WORDS.test(r.text), `「${s}」台词不该凭空提动作`);
}
const memLines = await page.evaluate(() => window.__npc.memoryLines);
const turnLines = memLines.filter((l) => /^\s*\d\)/.test(l));
console.log(`  prompt 轮次行：${turnLines.length} 条`);
check(turnLines.length === 3, `prompt 应只留最近 3 轮，实际 ${turnLines.length}`);
check(memLines.some((l) => l.includes('最近 3 轮')), '上下文块标题正确');

/* ── 7. 面板两行 ── */
console.log('\n【7】F2 面板：本轮窗口 / 本轮动作');
await page.keyboard.press('F2');
await page.waitForTimeout(400);
const panel = await page.evaluate(() => document.getElementById('perception-stats')?.textContent ?? '');
check(panel.includes('本轮窗口'), '面板应有「本轮窗口」行');
check(panel.includes('本轮动作'), '面板应有「本轮动作」行');
check(panel.includes('未进上下文') || panel.includes('—'), '无动作回合应显示未进上下文');
await page.screenshot({ path: path.resolve('shots/fusion-5-panel.png') });

check(errors.length === 0, `页面不应有报错：${errors.slice(0, 3).join(' | ')}`);

await browser.close();
await server.close();

console.log(`\n${failures.length ? '✗' : '✓'} ${failures.length ? `${failures.length} 项失败` : '全部通过'}`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
