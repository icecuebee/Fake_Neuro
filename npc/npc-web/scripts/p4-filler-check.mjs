/**
 * P4 垫音检查：提交后多久开始出声？真话有没有被垫音掐掉？
 *
 * 跑：node scripts/p4-filler-check.mjs
 *
 * 为什么需要它：
 *   P4 要求「首次出声 < 1.5 s」，而 LLM 实测首字 1.16 s、整段 2.02 s
 *   （见 research/10-延迟拆解）。垫音（filler）就是把这 1~2 秒的
 *   静音填掉。但 headless Chromium **没有语音引擎**（speak 不回调 onend），
 *   所以这里不测「真的响了没有」，只测**调用 TTS 的时刻、顺序与队列形态**：
 *
 *     ① 提交后立刻有一次 speak，文本在垫音池里（< 300 ms）
 *     ② 真话排在垫音**后面**（`queue:true`），中间没有 cancel —— 掐断的
 *        听感是「那个——！（断）那你先坐」，比静音更难听
 *     ③ 垫音条数受上限约束（模型真卡住时不许一直「嗯」）
 *
 * 真机上的「onstart 到发声」由页面自报（状态栏显示「首声 / 衔接」）。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { FILLER_POOL, FILLER_MAX } from '../src/play/filler.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, '..');
const PORT = 5197;

let pass = 0;
const fails = [];
function check(ok, label, detail) {
  if (ok) { pass += 1; return; }
  fails.push(detail ? `${label} —— ${detail}` : label);
}

const server = await createServer({
  server: { port: PORT, strictPort: false, open: false },
  logLevel: 'error',
});
await server.listen();
const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${PORT}/`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

// mock 模式：不等真模型，延迟固定 180–400 ms，正好能看清「垫音 → 真话」的先后
await page.addInitScript(() => {
  try {
    const s = JSON.parse(localStorage.getItem('npc-web.settings.v1') || '{}');
    s.mode = 'mock';
    s.tts = true;
    localStorage.setItem('npc-web.settings.v1', JSON.stringify(s));
  } catch (e) {}
});

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => !!window.__npc?.send, null, { timeout: 30_000 });
await page.waitForTimeout(2600);

// 从这一刻起记录所有 TTS 调用（headless 没引擎，但调用本身一定发生）
await page.evaluate(() => {
  window.__ttsLog = [];
  window.__cancelLog = [];
  const real = window.speechSynthesis.speak.bind(window.speechSynthesis);
  window.speechSynthesis.speak = (u) => {
    window.__ttsLog.push({ text: u.text, at: performance.now(), volume: u.volume });
    try { real(u); } catch (e) {}
  };
  const realCancel = window.speechSynthesis.cancel.bind(window.speechSynthesis);
  window.speechSynthesis.cancel = () => {
    window.__cancelLog.push(performance.now());
    return realCancel();
  };
  window.__submitAt = null;
});

await page.evaluate(() => {
  window.__submitAt = performance.now();
  window.__npc.send('你怎么在这儿');
});

await page.waitForTimeout(2500);

const res = await page.evaluate(() => ({
  log: window.__ttsLog.map((x) => ({ text: x.text, d: Math.round(x.at - window.__submitAt), volume: x.volume })),
  cancels: window.__cancelLog.map((x) => Math.round(x - window.__submitAt)),
  status: document.getElementById('brain-status')?.textContent ?? '',
}));

console.log('\nTTS 调用序列（相对提交时刻）：');
res.log.forEach((x, i) => console.log(`  ${i + 1}. +${String(x.d).padStart(4)} ms  vol=${x.volume?.toFixed?.(2) ?? x.volume}  「${x.text}」`));
if (res.cancels.length) console.log(`  cancel()：+${res.cancels.join(' / +')} ms`);
if (res.status) console.log(`  状态栏：${res.status}`);

const FILLER_TEXTS = FILLER_POOL.map((f) => f.text);
// warmup 的「嗯」是 volume 0，且它现在和第一条垫音同词 —— 只能靠音量分开
const audible = res.log.filter((x) => x.volume > 0);
const fillers = audible.filter((x) => FILLER_TEXTS.includes(x.text));
const realSpeech = audible.filter((x) => x.text.trim() && !FILLER_TEXTS.includes(x.text));
const first = audible[0];

check(audible.length >= 2, `提交后应至少有 2 次可听 TTS 调用（垫音 + 真话），实际 ${audible.length}`);
check(!!first && FILLER_TEXTS.includes(first.text), '第一次可听调用应该是垫音', first ? `实际「${first.text}」` : '没有调用');
check(!!first && first.d < 300, '垫音应在提交后 300 ms 内发起', first ? `实际 +${first.d} ms` : '—');
check(fillers.length >= 1 && fillers.length <= FILLER_MAX, `垫音条数应在 1~${FILLER_MAX}，实际 ${fillers.length}`);
check(realSpeech.length >= 1, '应有一条真话', `实际 ${realSpeech.length}`);
check(!!realSpeech[0] && realSpeech[0].d > (first?.d ?? 0), '真话应排在垫音之后（不是掐掉重来）',
  realSpeech[0] && first ? `垫音 +${first.d} / 真话 +${realSpeech[0].d}` : '—');
// 垫音自己的 speak 会先 cancel（清掉上一轮还没播完的那句），这是对的；
// 不允许的是「垫音排上之后、真话入队之前」再来一次 cancel —— 那会把垫音掐断。
const lastFillerAt = fillers.at(-1)?.d ?? 0;
const strayCancels = res.cancels.filter((c) => c > lastFillerAt + 20);
check(strayCancels.length === 0, '垫音排上之后不该再 cancel（会把「嗯」当场掐断）',
  `实际 cancel ${res.cancels.length} 次：+${res.cancels.join(' / +')} ms（最后一条垫音 +${lastFillerAt}）`);
check(/首声\s*\d+\s*ms/.test(res.status), '状态栏应报「首声 xxx ms」', `实际「${res.status}」`);
check(res.log.length <= FILLER_MAX + 3, `一轮 TTS 调用不该超过 ${FILLER_MAX + 3} 次（warmup + 垫音 + 真话），实际 ${res.log.length}`);
check(pageErrors.length === 0, `页面不应报错：${pageErrors.slice(0, 2).join(' | ')}`);

await browser.close();
await server.close();

console.log(`\n通过 ${pass} 项${fails.length ? `，失败 ${fails.length} 项：` : '，全部通过'}`);
fails.forEach((f) => console.log(`  ✗ ${f}`));
process.exit(fails.length ? 1 : 0);
