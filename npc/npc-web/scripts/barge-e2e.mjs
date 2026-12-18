/**
 * 打断端到端：真页面 + 真引擎（有头）
 *
 * 跑：node scripts/barge-e2e.mjs
 *
 * 单测（`barge:check`）用的是假器件，能证明"收尾顺序"和"回合号"的逻辑；
 * 但有两件事只有真页面能证明：
 *
 *   ① `tts.cancel()` 之后，**真的**不再有 onend —— 口型必须靠 `stop()` 收，
 *      否则嘴定格在最后一个元音（单测里是同一个 lipsync 实例，当然也成立，
 *      但那是"我相信它"，不是"它在这台机器上确实这样"）。
 *   ② 在飞的慢回合回来时，**主循环真的会把它丢掉**（不 compile、不 play、
 *      不开口、不写气泡）—— 这条路径在 main.js 里，纯模块测不到。
 *
 * 两个场景：
 *   A 慢回合被打断：旧回合回来 → 只留一条记录（新的那条），旧的台词一句都不说
 *   B 正在说话被打断：嘴立刻闭、身体记 cut、这一回合的日志标 interrupted
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let n = 0;
let bad = 0;
function check(cond, name, detail) {
  n += 1;
  if (!cond) bad += 1;
  console.log(`  ${cond ? '✓' : '✗'} ${name}${detail !== undefined ? `  ${detail}` : ''}`);
}
const eq = (a, b, name) => check(Object.is(a, b), name, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

const server = await createServer({
  root: ROOT,
  server: { port: 5247, strictPort: false, open: false },
  logLevel: 'error',
});
await server.listen();
const url = server.resolvedUrls?.local?.[0];

const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });

const errors = [];
const logs = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') {
    if (/Failed to load resource/i.test(m.text())) return;
    errors.push(m.text());
    return;
  }
  logs.push(m.text());
});
page.on('response', (r) => {
  if (r.status() >= 400 && !/favicon/i.test(r.url())) errors.push(`HTTP ${r.status()} ${r.url()}`);
});

/* 会真的出声（有头才有语音引擎），所以把音量夹到 0.05：能听见、不吵 */
await page.addInitScript(() => {
  localStorage.setItem(
    'npc-web.settings.v1',
    JSON.stringify({ mode: 'mock', endpoint: '', model: '', apiKey: '', tts: true, debug: true }),
  );
  const d = Object.getOwnPropertyDescriptor(SpeechSynthesisUtterance.prototype, 'volume');
  Object.defineProperty(SpeechSynthesisUtterance.prototype, 'volume', {
    get() { return d.get.call(this); },
    set(v) { d.set.call(this, Math.min(v, 0.05)); },
  });
});

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => !!window.__npc?.send, null, { timeout: 40_000 });
await page.waitForTimeout(1600); // 等 warmup / VRM

const voices = await page.evaluate(() =>
  window.speechSynthesis.getVoices().filter((v) => /^zh/i.test(v.lang)).map((v) => v.name),
);
console.log(`\n音色：${voices.length ? voices.join(' / ') : '（无中文音色）'}`);
check(voices.length > 0, '①-0 这台机器有中文音色（没有的话下面全部无意义）');

/* ══════════════════════════════════════════════════════════════
 * A 慢回合：在飞的时候被打断 → 旧回合回来必须被丢掉
 * ══════════════════════════════════════════════════════════════
 * mock 大脑是毫秒级返回的，所以先把 `brain.think` 包一层 1.4 s 的延迟 ——
 * 这样"她正在想"的窗口是真的存在，而不是用 sleep 硬凑出来的时序。
 */
console.log('\nA 慢回合被打断（旧台词一句都不许说）');
{
  await page.evaluate(() => {
    const b = window.__npc.brain;
    // 只有模型等待阶段才会启动垫音。清空当前页的模型配置，让回复仍走本地规则，
    // 只在这一轮走真实的垫音调度，刷新页面后恢复纯规则模式。
    b.setLLMConfig({});
    b.setMode('llm');
    const orig = b.think.bind(b);
    b.think = (...args) =>
      new Promise((res, rej) => {
        setTimeout(() => orig(...args).then(res, rej), 1400);
      });
  });

  const before = await page.evaluate(() => window.__npc.recorder.entries.length);
  const A = '我今天有点累，你陪我坐一会儿。';
  const B = '算了，你先说说你自己。';

  /* ⚠ `__npc.send` 返回的 promise 要到**整个回合结束**才 resolve
   * （它 await 了 think + 播放 + 记录）。所以这里必须 fire-and-forget：
   * 写成 `await page.evaluate(() => __npc.send(x))` 会等 A 说完再发 B，
   * 于是"打断"根本没发生，测出来全是假绿。 */
  const fire = (t) => page.evaluate((x) => { window.__npc.send(x); }, t);

  await fire(A);
  await page.waitForFunction(() => speechSynthesis.speaking, null, { timeout: 1300 });
  await fire(B);

  const after = await page.evaluate(() => {
    const st = window.__npc.bargeStats();
    const ev = st.events?.[st.events.length - 1] ?? null;
    return { st, ev, entries: window.__npc.recorder.entries.length };
  });
  check(after.ev?.before?.filling === true, 'A0 打断时垫音确实在响（不是空转）',
    JSON.stringify(after.ev?.before ?? null));

  check(after.st.interrupts >= 1, 'A1 记了一次打断', String(after.st.interrupts));
  eq(after.st.byReason.player >= 1, true, 'A2 来源记成 player（玩家又发了一句）');
  check(after.st.turns.opened >= 2, 'A3 回合号开了两个（旧回合已过期）', String(after.st.turns.opened));

  /* 等旧回合"回来"的时刻（1.4 s）过了，再看它有没有偷偷说话 */
  await page.waitForTimeout(2200);

  const late = await page.evaluate(() => {
    const es = window.__npc.recorder.entries;
    return {
      count: es.length,
      lastText: es.at(-1)?.player_text ?? null,
      texts: es.map((e) => e.player_text),
      turnIds: es.map((e) => e.turn_id),
    };
  });
  eq(late.count, before + 1, 'A4 只留了一条记录（被作废的那回合没写日志）', `${late.count} vs ${before + 1}`);
  eq(late.lastText, B, 'A5 记下来的是**新**那一句', late.lastText);
  check(!late.texts.slice(before).includes(A), 'A6 旧句在记录里根本没有（没跑到写日志那一步）',
    JSON.stringify(late.texts.slice(before)));

  const bargeLog = logs.filter((l) => l.includes('[barge]') && l.includes('已过期'));
  check(bargeLog.length >= 1, 'A7 控制台留下了"过期丢弃"的痕迹', bargeLog.at(-1) ?? '（无）');

  // 还原，后面的场景要正常速度
  await page.evaluate(() => {
    // 重新加载页面最干净：包过的 think 没法优雅还原（原函数被闭包吃掉了）
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__npc?.send, null, { timeout: 40_000 });
  await page.waitForTimeout(1500);
}

/* ══════════════════════════════════════════════════════════════
 * B 正在说话被打断：嘴要立刻闭、身体记 cut
 * ══════════════════════════════════════════════════════════════ */
console.log('\nB 正在说话时被打断');
{
  const before = await page.evaluate(() => window.__npc.recorder.entries.length);
  const A = '你今天看起来有点累，是不是没睡好？要不要先坐一会儿。';
  const B = '我没事，你别担心。';

  const fire = (t) => page.evaluate((x) => { window.__npc.send(x); }, t);
  await fire(A);
  await page.waitForFunction(() => window.__npc.lipsync().active === true, null, { timeout: 20_000 });
  check(true, 'B1 她开口了（lipsync 激活）');

  // 说了一小会儿再打断，确保嘴是张着的
  await page.waitForTimeout(500);
  const mid = await page.evaluate(() => ({
    face: window.__npc.face(),
    self: window.__npc.self(),
    ls: window.__npc.lipsync().active,
  }));
  check(mid.face.shape !== null, 'B2 打断前嘴是张着的', JSON.stringify(mid.face));
  eq(mid.self.playing, true, 'B3 打断前身体在演');

  await fire(B);
  await page.waitForTimeout(120); // 一两帧就够：收尾是同步做的

  const cut = await page.evaluate(() => ({
    face: window.__npc.face(),
    self: window.__npc.self(),
    ls: window.__npc.lipsync(),
    st: window.__npc.bargeStats(),
    entries: window.__npc.recorder.entries,
  }));

  eq(cut.ls.active, false, 'B4 口型立刻退出激活态（不等 onend，cancel 不会给）');
  eq(cut.face.shape, null, 'B5 嘴是闭的（不再是定格的那个元音）', JSON.stringify(cut.face));
  /* 这里不能断言 `self().playing === false`：新回合的 mock 计划几十毫秒就到，
   * 120 ms 后身体可能已经在演**新**那一句了。要问的是"打断的那一刻她在演吗" ——
   * 那是快照里的 before.body，不是事后 status。 */
  const lastEv = cut.st.events?.at(-1) ?? null;
  eq(lastEv?.before?.body, true, 'B6 打断的那一刻身体确实在演（before.body）');
  eq(lastEv?.before?.mouth, true, 'B7 而且嘴也是张着的');
  eq(cut.self.last?.outcome, 'cut', 'B8 被掐的那一段记成 cut（不是 finished）');
  check((cut.self.last?.playedSec ?? 0) > 0.2, 'B9 cut 里记着演了多久', String(cut.self.last?.playedSec));

  // 页面在 A 之前 reload 过，计数从零开始
  check(cut.st.interrupts >= 1, 'B10 记了一次打断', String(cut.st.interrupts));

  /* A 那一轮的记录现在应该带着 interrupted ——
   * 这一笔写在 prompt 定格之后，所以它进的是**日志**，不是 prompt；
   * prompt 用的是同一份 `player.state`（「被打断」措辞见 barge:check 的 C2）。 */
  const rec = cut.entries.find((e) => e.player_text === A) ?? null;
  check(!!rec?.interrupted, 'B11 A 那一轮的记录标了 interrupted',
    JSON.stringify(rec?.interrupted ?? null));
  eq(rec?.interrupted?.reason, 'player', 'B12 记下是谁掐的');

  /* 回路：这一轮（B）的 prompt 里应该带着"上一句没说完"。
   * 日志字段 `cut_in_prompt` 是唯一能证明它**真的进过 context** 的证据 ——
   * `interrupted` 只说明被掐过，不说明模型知道。 */
  await page.waitForFunction(
    (t) => window.__npc.recorder.entries.at(-1)?.player_text === t,
    B,
    { timeout: 20_000 },
  );
  const bTurn = await page.evaluate(() => window.__npc.recorder.entries.at(-1)?.cut_in_prompt ?? null);
  check(!!bTurn, 'B13 这一轮的日志里标了 cut_in_prompt（说明真进了 prompt）', JSON.stringify(bTurn));
  check((bTurn?.chars_spoken ?? 0) >= 1, 'B14 带上"说到第几个字"', String(bTurn?.chars_spoken));
  check((bTurn?.total_chars ?? 0) > (bTurn?.chars_spoken ?? 0), 'B15 也带上了总字数（能算出没说完多少）',
    `${bTurn?.chars_spoken} / ${bTurn?.total_chars}`);
}

/* ══════════════════════════════════════════════════════════════
 * C 空转时打断：不许产生任何副作用
 * ══════════════════════════════════════════════════════════════ */
console.log('\nC 空转时不误伤');
{
  /* 等"真的空了"，而不是"等 2.6 秒大概差不多"。
   * 坑：B 掐断之后、B 自己的计划到达之前，有一个 200~400 ms 的真空 ——
   * 只判 `!lipsync.active && !self().playing` 会在那个真空里就满足，
   * 然后在 600 ms 之后 B 已经开口，于是"空转"测成了"正在说话"。 */
  const idle = () => window.__npc.bargeSnapshot();
  await page.waitForFunction(
    () => {
      const s = window.__npc.bargeSnapshot();
      return !s.speaking && !s.mouth && !s.body && !s.filling;
    },
    null,
    { timeout: 25_000, polling: 100 },
  ).catch(async () => {
    const s = await page.evaluate(idle);
    console.log('    （等到超时，最后快照：' + JSON.stringify(s) + '）');
  });
  await page.waitForTimeout(400); // 再等半拍，防止刚空就进来一个反射
  const r = await page.evaluate(() => window.__npc.interrupt());
  check(r.did === false, 'C1 什么都没在发生时 did:false', JSON.stringify(r.before));
  eq(r.before.speaking || r.before.mouth || r.before.body || r.before.filling, false,
    'C2 快照四项都是停的', JSON.stringify(r.before));
}

console.log(`\n页面报错：${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`);
check(errors.length === 0, 'D1 全程无页面报错');

await browser.close();
await server.close();

console.log(`\n${'─'.repeat(56)}`);
console.log(`打断端到端：${n} 项断言，失败 ${bad} 项`);
if (bad) process.exitCode = 1;
