/**
 * 流式早播端到端：真页面 + 真模型
 *
 * 跑：node scripts/stream-e2e.mjs
 *
 * headless 没有语音引擎（speak 永不回调），所以这里换一个**假引擎**：
 * 20 ms 后触发 onstart、300 ms 后触发 onend。这样 `tts.speaking` 会真的变 true，
 * 口型轨道不会被 `voiceGate` 关掉，`earlyOnsetAt` 也才有值 —— 否则
 * 「身体从时间轴中段接入」这条根本没被走到，测了等于没测。
 *
 * 验四件事：
 *   ① 台词真的先出口（timings.utteranceMs 明显小于 latencyMs）
 *   ② 真话只播一次（早播之后不再重复）
 *   ③ 身体从 startAtMs 接入（player 的 elapsed 不是从 0 起）
 *   ④ 计划里的台词 === 已出口的台词（台词锁死）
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
  if (!cond) {
    bad += 1;
    console.log(`  ✗ ${name}${detail !== undefined ? `\n      → ${detail}` : ''}`);
  } else {
    console.log(`  ✓ ${name}${detail !== undefined ? `  ${detail}` : ''}`);
  }
}


const server = await createServer({
  root: ROOT,
  server: { port: 5231, strictPort: false, open: false },
  logLevel: 'error',
});
await server.listen();
const url = server.resolvedUrls?.local?.[0];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

/* ① 假语音引擎（在页面脚本之前装） */
await page.addInitScript(() => {
  window.__speakLog = [];
  const synth = window.speechSynthesis;
  const real = synth.speak.bind(synth);
  synth.speak = (u) => {
    const entry = { text: u.text, at: performance.now(), volume: u.volume };
    window.__speakLog.push(entry);
    // 假引擎：真的会"开始说话"，也会"说完"。headless 里两件都不会发生。
    setTimeout(() => {
      try { u.onstart?.(new Event('start')); } catch {}
    }, 20);
    setTimeout(() => {
      try { u.onend?.(new Event('end')); } catch {}
    }, Math.min(600, 120 + u.text.length * 60));
    try { real(u); } catch {}
  };
});

/* 真模型通过本机服务转发，页面不接收密钥。 */
await page.addInitScript(() => localStorage.setItem('npc-web.settings.v1',
  JSON.stringify({ mode: 'llm', local: true, tts: true, debug: true })));

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => !!window.__npc?.send, null, { timeout: 40_000 });
await page.waitForTimeout(1600); // 等 warmup / VRM 稳定

console.log('\n① 一次回合：台词先出口');
const t0 = Date.now();
const before = await page.evaluate(() => window.__npc.recorder.entries.length);
await page.evaluate(() => window.__npc.send('你今天看起来有点累'));
await page.waitForFunction(
  (n0) => window.__npc.recorder.entries.length > n0,
  before,
  { timeout: 30_000 },
);
// 再等一拍，让 startAtMs 与 player 起播都落定
await page.waitForTimeout(500);

const rec = await page.evaluate(() => {
  const list = window.__npc.recorder.entries;
  const e = list[list.length - 1];
  return {
    source: e.source,
    // ⚠ recorder 是**白名单**实现，字段名是 snake_case（latency_ms 不是 latencyMs）
    latencyMs: e.latency_ms,
    timings: e.timings,
    utteranceLocked: e.utterance_locked,
    bodyStartMs: e.body_start_ms,
    text: e.plan?.utterance?.text ?? '',
    timeline: (e.plan?.timeline ?? []).length,
    state: window.__npc.player.state,
    speaks: window.__speakLog.map((x) => ({ text: x.text, volume: x.volume })),
  };
});
console.log(`  用时 ${Date.now() - t0} ms · 来源 ${rec.source} · 台词「${rec.text}」`);

check(rec.source === 'llm', '①-1 用的是真模型', rec.source);
check(rec.timings?.streamed === true, '①-2 确实走了流式', JSON.stringify(rec.timings?.streamed));
check(rec.timings?.utteranceMs != null, '①-3 记到了「台词闭合」的时刻');
check(
  rec.timings?.utteranceMs + 80 < rec.latencyMs,
  '①-4 台词明显早于整包',
  `台词 ${rec.timings?.utteranceMs} ms / 整包 ${rec.latencyMs} ms`,
);
check(rec.utteranceLocked === true, '①-5 标记为已早播（台词锁死）');
check(
  rec.state.playing && rec.state.elapsedSec * 1000 >= Math.max(0, rec.bodyStartMs - 120),
  '①-6 身体从时间轴中段接入（不是从 0 起）',
  `bodyStartMs ${rec.bodyStartMs} / elapsed ${Math.round(rec.state.elapsedSec * 1000)} ms`,
);

console.log('\n② 真话只播一次');
const real = rec.speaks.filter((x) => x.text === rec.text);
check(real.length === 1, `②-1 「${rec.text}」只被 speak 了一次`, `实际 ${real.length} 次`);
check(rec.speaks.length >= 1, '②-2 speak 至少发生过');
const fillers = rec.speaks.filter((x) => /^(嗯|唔|那个)/.test(x.text));
/* 条数上限是设计约束（play/filler.js 的 5 条止血线），不是这里的重点；
 * 重点是**顺序**：垫音全在真话之前，说明"接在后面"而不是"掐掉重来"。 */
check(fillers.length <= 5, '②-3 垫音不超过设计上限 5 条', `实际 ${fillers.length} 条`);
const lastFillerIdx = rec.speaks.map((x) => x.text).lastIndexOf(fillers[fillers.length - 1]?.text);
const realIdx = rec.speaks.findIndex((x) => x.text === rec.text);
check(fillers.length === 0 || lastFillerIdx < realIdx, '②-4 垫音全部排在真话之前（没掐断重来）',
  `垫音末尾 #${lastFillerIdx} / 真话 #${realIdx}`);

console.log('\n③ 台词锁死');
check(rec.text.length > 0, '③-1 计划里有台词');
check(
  JSON.stringify(rec.text) === JSON.stringify(real[0]?.text ?? ''),
  '③-2 计划里的台词 === 出口的那句',
  `${JSON.stringify(real[0]?.text ?? '')} vs ${JSON.stringify(rec.text)}`,
);

console.log('\n④ 页面没坏');
const after = await page.evaluate(() => ({
  status: document.getElementById('brain-status')?.textContent ?? '',
  playing: window.__npc.player.playing,
  errors: null,
}));
console.log(`  状态栏：${after.status}`);
check(/台词\s*\d+\s*ms/.test(after.status), '④-1 状态栏报出了「台词 xxx ms」', `实际「${after.status}」`);
check(/首声\s*\d+\s*ms/.test(after.status), '④-2 状态栏仍报「首声 xxx ms」（P4 的口径没丢）', after.status);
check(errors.length === 0, '④-3 页面无报错', errors.slice(0, 2).join(' | '));

console.log(`\n${n} 项断言，失败 ${bad} 项`);
await browser.close();
await server.close();
if (bad) process.exitCode = 1;
