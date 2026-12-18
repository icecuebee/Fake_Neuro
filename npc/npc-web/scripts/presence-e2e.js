/**
 * S6 端到端验收：她**知道自己此刻背对着你**
 *
 * 验的是四件事，全部发生在角色身上，不是面板上多一行字：
 *   ① 正面说话 → prompt 里那一句说「我看得很清楚」，计划照常
 *   ② 挪到余光位 → 那一句变成「只在余光里」，台词只能是疑问/含糊
 *   ③ 挪到背后说话 → 那一句说「看不见你，但听得见」，台词承认看不见
 *   ④ 同一句「你好」，正面与背后得到的台词**不同**（这是 MVP 第 2 条标准
 *      能被一个人当场看见的最小证据）
 * 外加：日志里每回合带 presence 快照、页面无报错。
 *
 * 为什么不用固定 sleep 而按帧等：软渲染 2–8fps，门控吸收新位置要几帧，
 * 等固定毫秒会在慢机器上偶发失败（S2 那次就是这么 flaky 的）。
 *
 *   npm run presence:e2e
 */

import { settlePlayer } from './settle-player.mjs';
import { graphicsArgs } from './graphics-args.mjs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 5209, strictPort: false }, logLevel: 'warn' });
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
// headless 下 SpeechSynthesis 不可控，关掉；气泡 / 动作 / 日志照常验
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(1200);

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

/** 把玩家挪到某处，按帧等门控吸收新位置 */
function settleAt(x, z, expectSeen) {
  return settlePlayer(page, x, z, expectSeen);
}

/** 当前这一帧如果立刻说话，会写进 prompt 的那一行（不推进回合） */
const readLine = () => page.evaluate(() => window.__npc.presenceLine);

/** 发一句话，等这一回合落进日志，把记录捞出来 */
async function say(text, budget = 25000) {
  const before = await page.evaluate(
    () => window.__npc.recorder.entries.filter((e) => e.plan?.utterance).length,
  );
  await page.evaluate((s) => window.__npc.send(s), text);
  return page.evaluate(
    ([from, ms]) =>
      new Promise((resolve) => {
        const t0 = performance.now();
        const tick = () => {
          const n = window.__npc;
          const rows = n.recorder.entries.filter((e) => e.plan?.utterance);
          if (rows.length > from) {
            const e = rows[rows.length - 1];
            return resolve({
              ok: true,
              text: e.plan.utterance.text,
              source: e.source,
              presence: e.presence ?? null,
              elapsed: Math.round(performance.now() - t0),
            });
          }
          if (performance.now() - t0 > ms) return resolve({ ok: false });
          requestAnimationFrame(tick);
        };
        tick();
      }),
    [before, budget],
  );
}

console.log('\n═══ S6：她知道自己此刻能不能看见你 ═══\n');

/* ── 1. 正面：看得清 ── */
console.log('【1】正面 1.6 m：这一句应该说「看得很清楚」');
const front = await settleAt(0, 1.6, true);
const lineFront = await readLine();
console.log(`  门控 ${front.visibility} · h=${front.h}° · ${front.distance}m（${front.ms}ms 稳定）`);
console.log(`  进 prompt：${lineFront ?? '（空）'}`);
check(front.visibility === 'clear', `正面应为 clear，实际 ${front.visibility}`);
check(!!lineFront && lineFront.includes('看得'), '正面那一句要说「看得很清楚」');
check(!!lineFront && lineFront.includes('正前方'), '正面时方位要是正前方');
check(!!lineFront && !lineFront.includes('看不见'), '正面不许说看不见');

const turnFront = await say('你好');
console.log(`  → ${turnFront.source}「${turnFront.text}」（${turnFront.elapsed}ms）`);
check(turnFront.ok, '正面这一回合要有计划落地');
check(turnFront.presence?.tier === 'clear', `日志里这一回合的 tier 应为 clear，实际 ${turnFront.presence?.tier}`);
check(turnFront.presence?.enteredPrompt === true, '日志要记「这一句真的进 prompt 了」');
check(
  Math.abs((turnFront.presence?.angleH ?? 999) - front.h) < 8,
  `日志里的角度应和门控一致（${turnFront.presence?.angleH} vs ${front.h}）`,
);
check(!/看不见|没看见|余光/.test(turnFront.text), '看得见的时候台词里不该出现"看不见"');

/* ── 2. 余光：只瞥到，不许说看清 ── */
console.log('\n【2】挪到余光位：那一句要变成「只在余光里」');
const peri = await settleAt(1.55, 0.05, null);
const linePeri = await readLine();
console.log(`  门控 ${peri.visibility} · h=${peri.h}°`);
console.log(`  进 prompt：${linePeri ?? '（空）'}`);
check(peri.visibility === 'peripheral', `该位置应为 peripheral，实际 ${peri.visibility}`);
check(!!linePeri && linePeri.includes('余光'), '余光位那一句要点明「只在余光里」');
check(!!linePeri && !linePeri.includes('看得很清楚'), '余光位不许说看得很清楚');
check(!/\d\.\d m/.test(linePeri ?? ''), '余光里不报一位小数的距离（那是看清了才有的精度）');

const turnPeri = await say('在吗');
console.log(`  → ${turnPeri.source}「${turnPeri.text}」（${turnPeri.elapsed}ms）`);
check(turnPeri.presence?.tier === 'peripheral', `日志里 tier 应为 peripheral，实际 ${turnPeri.presence?.tier}`);
check(/余光|影子|好像/.test(turnPeri.text), '余光位的台词只能是疑问或含糊，不许断言看清了');

/* ── 3. 背后：看不见，但听得见 ── */
console.log('\n【3】挪到背后 1.6 m 再说话：应该说「看不见你，但听得见」');
const behind = await settleAt(0, -1.6, false);
const lineBehind = await readLine();
console.log(`  门控 ${behind.visibility} · seen=${behind.seen} · h=${behind.h}°`);
console.log(`  进 prompt：${lineBehind ?? '（空）'}`);
check(behind.seen === false, '背后门控必须判看不见');
check(!!lineBehind && lineBehind.includes('看不见'), '背后那一句要承认看不见');
check(!!lineBehind && (lineBehind.includes('正后方') || lineBehind.includes('后方')), '背后时说得出大致方位');

const turnBehind = await say('你好');
console.log(`  → ${turnBehind.source}「${turnBehind.text}」（${turnBehind.elapsed}ms）`);
console.log(`  日志 tier=${turnBehind.presence?.tier} · heard=${turnBehind.presence?.heard}`);
check(
  turnBehind.presence?.tier === 'absent' || turnBehind.presence?.tier === 'occluded',
  `背后说话时 tier 应是 absent（或 occluded），实际 ${turnBehind.presence?.tier}`,
);
check(turnBehind.presence?.heard === true, '说话时听觉是全向的，heard 应为 true');
check(turnBehind.presence?.line?.includes('看不见'), '日志里那一行要留下"看不见"的证据');
check(/看不见|没看见|背后/.test(turnBehind.text), '背后说话时台词要承认看不见');

/* ── 4. 同一句话，正面和背后得到不同的话（MVP 第 2 条的最小证据） ── */
console.log('\n【4】同一句「你好」：正面 vs 背后，台词必须不同');
console.log(`  正面：「${turnFront.text}」`);
console.log(`  背后：「${turnBehind.text}」`);
check(turnFront.text !== turnBehind.text, '同一句输入在两种处镜下应给出不同台词');
check(turnFront.presence?.line !== turnBehind.presence?.line, '两回合进 prompt 的那一行必须不同');

/* ── 5. 日志能回答「她当时知不知道自己背对着你」 ── */
console.log('\n【5】日志：每回合都要带一份 presence 快照');
const snap = await page.evaluate(() => {
  const rows = window.__npc.recorder.entries.filter((e) => e.plan?.utterance);
  return rows.slice(-3).map((e) => ({
    turn: e.turn_id,
    tier: e.presence?.tier ?? null,
    line: e.presence?.line ?? null,
    heard: e.presence?.heard ?? null,
    entered: e.presence?.enteredPrompt ?? null,
  }));
});
for (const r of snap) console.log(`  #${r.turn} ${r.tier} · heard=${r.heard} · ${r.line}`);
check(snap.length >= 3 && snap.every((r) => r.tier && r.line), '最近 3 回合都要有 presence 快照');
check(snap.every((r) => r.entered === true), '每回合都要标出"这一句进没进 prompt"');

/* ── 6. 页面报错 ── */
console.log(errors.length ? `\n页面报错 ${errors.length} 条：\n  ${errors.slice(0, 3).join('\n  ')}` : '\n页面无报错');
check(errors.length === 0, `页面有 ${errors.length} 条报错`);

await page.screenshot({ path: path.resolve('shots/presence-behind.png') });

console.log(`\n${'─'.repeat(60)}`);
if (failures.length) {
  console.log(`✗ ${failures.length} 项不通过：\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
} else {
  console.log('✓ S6 通过：正面看得清 / 余光只瞥到 / 背后承认看不见 / 同一句话两种处镜不同回答');
}

await browser.close();
await server.close();
