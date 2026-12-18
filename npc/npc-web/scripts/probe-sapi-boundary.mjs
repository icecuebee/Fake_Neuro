/**
 * 探针：SAPI 的 word boundary 到底可不可信
 *
 * 跑：node scripts/probe-sapi-boundary.mjs
 *
 * 背景：`speechSynthesis` 的 `onboundary` 在中文下到底会不会触发，项目里
 * 一直写的是"基本不触发"。实测发现**会**（Windows SAPI 音色 Huihui/Yaoyao），
 * 而且是逐字的 charIndex + charLength —— 如果这些时间戳可信，口型对齐
 * 就能在零依赖、离线、免费的前提下做到。
 *
 * 但"会触发"不等于"可信"。Chromium 的 boundary 事件是**在主线程派发**的，
 * 主线程一忙就会晚到；而且 SAPI 自己的 bookmark 回调也可能被攒批。
 * 所以这里不测"有没有"，只测三件自洽性：
 *
 *   ① 重复性：同一句话连说三次，每个字的时刻应该几乎一样（±几百 ms 就不行）
 *   ② 变速：rate 1.6 时整体应该缩短到约 1/1.6，且**比例一致**（说明是音频时间，
 *      不是事件派发时间 —— 后者不随语速变）
 *   ③ 完整性：每个字都有边界，还是漏字
 *
 * 有头运行（headless 没有语音引擎）。会真的出声，音量已压到 0.02。
 */

import { chromium } from 'playwright';

const TEXT = process.argv[2] ?? '你今天看起来有点累，是不是没睡好？';

const browser = await chromium.launch({ headless: false });
const page = await browser.newPage();
await page.goto('about:blank');

/** 在页面里做一次朗读，返回时间线 */
const speakOnce = (text, rate) =>
  page.evaluate(
    async ({ text, rate }) => {
      const synth = window.speechSynthesis;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      let tries = 0;
      while (synth.getVoices().length === 0 && tries < 30) {
        await wait(200);
        tries++;
      }
      const zh = synth.getVoices().filter((v) => /^zh/i.test(v.lang));
      if (!zh.length) return { err: '没有中文音色' };

      return new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(text);
        u.voice = zh[0];
        u.lang = zh[0].lang;
        u.volume = 0.02;
        u.rate = rate;
        const t0 = performance.now();
        const bounds = [];
        let startMs = null;
        u.onstart = () => {
          startMs = Math.round(performance.now() - t0);
        };
        u.onboundary = (e) => {
          bounds.push({
            ms: Math.round(performance.now() - t0),
            char: e.charIndex,
            len: e.charLength ?? 0,
            name: e.name,
          });
        };
        u.onend = () =>
          resolve({
            voice: zh[0].name,
            startMs,
            endMs: Math.round(performance.now() - t0),
            bounds,
            ok: true,
          });
        u.onerror = (e) => resolve({ err: e.error, bounds, ok: false });
        synth.speak(u);
        setTimeout(() => resolve({ err: 'timeout', bounds, ok: false }), 20000);
      });
    },
    { text, rate },
  );

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.round((p / 100) * (s.length - 1)))];
};

console.log(`文本：${TEXT}（${TEXT.length} 字）\n`);

/* ── ① 重复性 ── */
console.log('① 同一句话连说三次（rate 1.0）');
const runs = [];
for (let i = 0; i < 3; i++) {
  const r = await speakOnce(TEXT, 1.0);
  runs.push(r);
  if (r.err) {
    console.log(`  第 ${i + 1} 次失败：${r.err}`);
    continue;
  }
  const words = r.bounds.filter((b) => b.name === 'word');
  console.log(
    `  第 ${i + 1} 次 · ${r.voice} · 起声 ${r.startMs} ms · 结束 ${r.endMs} ms · ` +
      `边界 ${words.length} 条 · 首条 ${words[0]?.ms ?? '—'} ms · 末条 ${words[words.length - 1]?.ms ?? '—'} ms`,
  );
  await new Promise((res) => setTimeout(res, 400));
}

const good = runs.filter((r) => r.ok);
if (good.length >= 2) {
  // 按 charIndex 对齐，算同一字在不同次之间的抖动
  const byChar = new Map();
  for (const r of good) {
    for (const b of r.bounds.filter((x) => x.name === 'word')) {
      if (!byChar.has(b.char)) byChar.set(b.char, []);
      byChar.get(b.char).push(b.ms);
    }
  }
  const spreads = [];
  for (const [ch, arr] of byChar) {
    if (arr.length >= 2) spreads.push({ ch, at: arr, spread: Math.max(...arr) - Math.min(...arr) });
  }
  const sp = spreads.map((s) => s.spread);
  console.log(`\n  同一字的跨次抖动：P50 ${pct(sp, 50)} ms · max ${Math.max(...sp)} ms（${spreads.length} 个字可比）`);
  for (const s of spreads.slice(0, 8)) {
    console.log(`    字[${s.ch}] ${s.at.join(' / ')} → 抖 ${s.spread} ms`);
  }
}

/* ── ② 变速 ── */
console.log('\n② 变速：rate 1.0 / 1.6');
const r1 = await speakOnce(TEXT, 1.0);
await new Promise((r) => setTimeout(r, 400));
const r16 = await speakOnce(TEXT, 1.6);
const w1 = r1.bounds?.filter((b) => b.name === 'word') ?? [];
const w16 = r16.bounds?.filter((b) => b.name === 'word') ?? [];
if (w1.length && w16.length) {
  const span1 = w1[w1.length - 1].ms - w1[0].ms;
  const span16 = w16[w16.length - 1].ms - w16[0].ms;
  console.log(`  rate 1.0：首→末 ${span1} ms（总 ${r1.endMs} ms）`);
  console.log(`  rate 1.6：首→末 ${span16} ms（总 ${r16.endMs} ms）`);
  console.log(`  实际加速比 ${(span1 / span16).toFixed(2)}（若 ≈1.6 说明是音频时间；≈1.0 说明是派发时间）`);
}

/* ── ③ 完整性 ── */
console.log('\n③ 完整性');
const last = good[good.length - 1];
if (last?.ok) {
  const words = last.bounds.filter((b) => b.name === 'word');
  const covered = new Set();
  for (const w of words) for (let i = 0; i < Math.max(1, w.len); i++) covered.add(w.char + i);
  const missing = [];
  for (let i = 0; i < TEXT.length; i++) if (!covered.has(i)) missing.push(i);
  console.log(`  覆盖 ${covered.size}/${TEXT.length} 字`);
  console.log(`  漏掉的下标：${missing.length ? missing.join(',') : '（无）'}`);
  if (missing.length) {
    console.log(`  漏掉的字符：${missing.map((i) => TEXT[i]).join(' ')}`);
  }
  // 间隔分布：判断能不能用"逐字等距"的假设
  const gaps = [];
  for (let i = 1; i < words.length; i++) gaps.push(words[i].ms - words[i - 1].ms);
  if (gaps.length) {
    console.log(`  相邻边界间隔：P10 ${pct(gaps, 10)} · P50 ${pct(gaps, 50)} · P90 ${pct(gaps, 90)} ms`);
  }
}

await browser.close();
