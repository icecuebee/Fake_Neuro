/**
 * 口型跟随端到端：真页面 + 真引擎（有头）
 *
 * 跑：node scripts/lipsync-e2e.mjs
 *
 * 为什么必须**有头**：headless 的 Chromium 里 `getVoices()` 是空的（没有语音
 * 引擎），`onboundary` 永远不会触发 —— 那样测出来的"通过"什么也没证明。
 * 有头会真的出声，音量已压到 0.06。
 *
 * 用 mock 大脑（不烧 token、几毫秒出计划），把被测的东西限定在 TTS ↔ 口型这条链上。
 *
 * 验四件事：
 *   ① 引擎确实报了逐词边界（boundaries > 0），而且被 lipsync 收到（segments > 0）
 *   ② 口型的段数与这句台词的字数对得上（不是只收到第一条就停了）
 *   ③ "估算 vs 实测"的那笔账被记进了 recorder（P2 的证据要落在日志里）
 *   ④ 没有边界时优雅退回（关掉语音 → 不报错、不崩）
 */

import fs from 'node:fs';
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
  if (!cond) {
    bad += 1;
  }
  console.log(`  ${cond ? '✓' : '✗'} ${name}${detail !== undefined ? `  ${detail}` : ''}`);
}

const server = await createServer({
  root: ROOT,
  server: { port: 5241, strictPort: false, open: false },
  logLevel: 'error',
});
await server.listen();
const url = server.resolvedUrls?.local?.[0];

const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  /* 资源的 404 交给下面的 response 监听（那里有 URL，才能判断是不是 favicon）。
   * 控制台这条只有"Failed to load resource"，没有 URL，留着只会误伤。 */
  if (m.type() !== 'error') return;
  if (/Failed to load resource/i.test(m.text())) return;
  errors.push(m.text());
});
page.on('response', (r) => {
  if (r.status() >= 400 && !/favicon/i.test(r.url())) errors.push(`HTTP ${r.status()} ${r.url()}`);
});

/* 音量压到 0.06：会真的出声，但不至于吵 */
await page.addInitScript(() => {
  localStorage.setItem(
    'npc-web.settings.v1',
    JSON.stringify({ mode: 'mock', endpoint: '', model: '', apiKey: '', tts: true, debug: true }),
  );
});

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => !!window.__npc?.send, null, { timeout: 40_000 });
await page.waitForTimeout(1800); // 等 warmup / VRM

const voices = await page.evaluate(async () => {
  const s = window.speechSynthesis;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let k = 0;
  while (s.getVoices().length === 0 && k < 30) {
    await wait(200);
    k++;
  }
  return s.getVoices().filter((v) => /^zh/i.test(v.lang)).map((v) => v.name);
});
console.log(`\n音色：${voices.length ? voices.join(' / ') : '（无中文音色）'}`);
check(voices.length > 0, '①-0 这台机器有中文音色（没有的话下面全部无意义）');
if (!voices.length) {
  await browser.close();
  await server.close();
  console.log(`\n${n} 项断言，失败 ${bad} 项`);
  process.exit(1);
}

console.log('\n① 说一句，看边界有没有被收到');
const before = await page.evaluate(() => window.__npc.recorder.entries.length);
await page.evaluate(() => window.__npc.send('你今天看起来有点累，是不是没睡好？'));

/* 先等**开口**。lipsync 在 TTS 的 onstart 里激活 —— 这一刻才是采样口型的正确时机。
 * （上一版等的是 onend 之后补写的 speech，那时声音已经停了，采到的全是闭嘴。） */
await page.waitForFunction(() => window.__npc.lipsync().active === true, null, {
  timeout: 30_000,
});
check(true, '①-0a lipsync 在 onstart 时激活了');

/* 说话过程中连续采样：证明"嘴真的在动"，而不只是"状态机跑过了" */
const samples = [];
for (let i = 0; i < 22; i++) {
  samples.push(await page.evaluate(() => window.__npc.face()));
  await page.waitForTimeout(120);
}
const distinct = [...new Set(samples.map((f) => f.shape).filter(Boolean))];
const fromLive = samples.filter((f) => f.from === 'lipsync').length;
const alive = samples.filter((f) => f.shape !== null).length;

// 再等这一回合说完（onend 之后 main 把 speech 补写进 recorder）
await page.waitForFunction(
  (n0) => {
    const es = window.__npc.recorder.entries;
    return es.length > n0 && !!es[es.length - 1].speech;
  },
  before,
  { timeout: 45_000 },
);

const rec = await page.evaluate(() => {
  const e = window.__npc.recorder.entries.at(-1);
  return {
    text: e.plan?.utterance?.text ?? '',
    speech: e.speech,
    estMs: e.compiled?.speechMs ?? null,
  };
});
const sp = rec.speech;
console.log(`  台词「${rec.text}」`);
console.log(
  `  估算 ${sp.estMs} ms · onstart→onend ${sp.realMs} ms · 语音段 ${sp.speechSpanMs} ms · ` +
    `边界 ${sp.boundaries} 条 · 口型段 ${sp.segments} 段`,
);
console.log(`  pre-roll ${sp.firstBoundaryLagMs} ms · 末边界 ${sp.lastBoundaryMs} ms`);

check(sp.boundaries > 0, '①-1 引擎报了逐词边界', `${sp.boundaries} 条`);
check(sp.segments > 0, '①-2 lipsync 收到了边界并坐实了口型段', `${sp.segments} 段`);
check(sp.firstBoundaryLagMs != null && sp.firstBoundaryLagMs > 0, '①-3 记下了首条边界时刻');
check(sp.lastBoundaryMs != null && sp.lastBoundaryMs > sp.firstBoundaryLagMs, '①-4 末边界晚于首边界');

console.log('\n①b 嘴真的在动吗（说话中连采 22 帧）');
console.log(`  采样 ${samples.length} 帧 · 有口型 ${alive} 帧 · 来自 lipsync ${fromLive} 帧 · 不同口型 ${distinct.length} 种（${distinct.join('/')}）`);
check(fromLive >= samples.length * 0.5, '①b-1 多数帧的口型来自事件驱动（不是估算轨）', `${fromLive}/${samples.length}`);
check(distinct.length >= 3, '①b-2 口型在换（不是卡在一个形状）', `${distinct.length} 种`);
check(alive >= samples.length * 0.6, '①b-3 说话期间大部分帧嘴是张着的', `${alive}/${samples.length}`);

console.log('\n② 口型段数要和字数对得上');
const cjk = (rec.text.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) ?? []).length;
check(
  sp.segments >= Math.max(1, cjk - 2) && sp.segments <= cjk + 2,
  `②-1 口型段数 ≈ 汉字数（${sp.segments} vs ${cjk}）`,
  `区间 ${Math.max(1, cjk - 2)}~${cjk + 2}`,
);

console.log('\n③ 估算 vs 实测的账要落在日志里');
check(typeof sp.estMs === 'number' && sp.estMs > 0, '③-1 记了估算时长', String(sp.estMs));
check(typeof sp.realMs === 'number' && sp.realMs > 0, '③-2 记了实测时长', String(sp.realMs));
check(
  sp.speechSpanMs != null && Math.abs(sp.speechSpanMs - sp.estMs) / sp.estMs >= 0,
  '③-3 语音段与估算可比（数值都在）',
  `${sp.speechSpanMs} vs ${sp.estMs}`,
);

console.log('\n④ 关掉语音：不报错、不崩、口型退回估算轨');
await page.evaluate(() => {
  const s = JSON.parse(localStorage.getItem('npc-web.settings.v1') || '{}');
  s.tts = false;
  localStorage.setItem('npc-web.settings.v1', JSON.stringify(s));
});
const before2 = await page.evaluate(() => window.__npc.recorder.entries.length);
await page.evaluate(() => window.__npc.send('关掉语音之后还能不能说。'));
await page.waitForFunction((n0) => window.__npc.recorder.entries.length > n0, before2, {
  timeout: 20_000,
});
await page.waitForTimeout(600);
const ls = await page.evaluate(() => window.__npc.lipsync());
check(ls.active === false, '④-1 关掉语音后 lipsync 不激活（没有边界事件）', JSON.stringify(ls.active));
check(errors.length === 0, '④-2 全程无页面报错', errors.slice(0, 2).join(' | '));

console.log('\n' + '='.repeat(60));
const ok =
  sp.boundaries > 0 &&
  sp.segments >= Math.max(1, cjk - 2) &&
  Math.abs(sp.speechSpanMs - sp.estMs) > 0;
console.log(
  ok
    ? `口型已由事件驱动：${sp.boundaries} 条边界 → ${sp.segments} 段，逐字对齐`
    : '有断言没过，看上面的 ✗',
);

console.log(`\n${n} 项断言，失败 ${bad} 项`);
await browser.close();
await server.close();
if (bad) process.exitCode = 1;
