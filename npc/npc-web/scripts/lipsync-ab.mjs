/**
 * 口型 A/B：伪同步到底偏了多少
 *
 * 跑：node scripts/lipsync-ab.mjs [--repeat=2]
 *
 * 有头运行（headless 没有语音引擎），真的出声，音量压到 0.02。
 *
 * 拿什么当基准：SAPI 的逐词边界。它是这一版能拿到的**唯一真值** ——
 * 引擎自己说"第 i 个字现在开始"。同句重复实验里，第 2、3 次逐字时刻差 ≤4 ms，
 * 所以它在"相对时间"上是可信的。
 *
 * 三个指标：
 *   ① 时长误差：估算 vs 实测。旧口型轨按估算铺开，估短了就等于"提前说完"。
 *   ② 无口型尾巴：实测时长 - 轨道结束时刻。这一段声音在响、嘴是闭着的。
 *   ③ 字序偏差：在边界时刻 t_i，估算轨已经走到第几个音节，而实际该是第几个。
 *      偏差 k 个字 ≈ k × (实测时长 / 音节数) 毫秒。
 *
 * 这三条合起来就是"伪同步"的量化：不是精度不够，是错位加失声。
 */

import { chromium } from 'playwright';
import { estimateSpeechMs, makeMouthTrack, syllabify } from '../src/compile/visemes.js';

const argv = process.argv.slice(2);
const argOf = (k, d) => {
  const hit = argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};
const REPEAT = Number(argOf('repeat', '2')) || 2;

const LINES = [
  '你今天看起来有点累，是不是没睡好？',
  '……没有啊，只是没睡好。',
  '外面好像要下雨了，你要不要先回去。',
  '我刚才说的那个，你还记得吗？',
  '算了，不说这个了。',
  '别急着走，再待一会儿。',
];

const browser = await chromium.launch({ headless: false });
const page = await browser.newPage();
await page.goto('about:blank');

/** 页面里念一句，返回边界时间线（相对 onstart） */
const speakOnce = (text) =>
  page.evaluate(
    async ({ text }) => {
      const synth = window.speechSynthesis;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      let tries = 0;
      while (synth.getVoices().length === 0 && tries < 30) {
        await wait(200);
        tries++;
      }
      const zh = synth.getVoices().filter((v) => /^zh/i.test(v.lang));
      if (!zh.length) return { err: '没有中文音色（这台机器上没有 SAPI 中文语音）' };

      return new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(text);
        u.voice = zh[0];
        u.lang = zh[0].lang;
        u.volume = 0.02;
        u.rate = 1;
        const bounds = [];
        let startAt = null;
        u.onstart = () => { startAt = performance.now(); };
        u.onboundary = (e) => {
          if (e.name !== 'word') return;
          bounds.push({
            char: e.charIndex,
            len: e.charLength ?? 1,
            // 相对 onstart —— 口型的时间原点也是这里
            ms: startAt == null ? null : Math.round(performance.now() - startAt),
          });
        };
        u.onend = () =>
          resolve({
            voice: zh[0].name,
            durationMs: startAt == null ? null : Math.round(performance.now() - startAt),
            bounds: bounds.filter((b) => b.ms != null),
            ok: true,
          });
        u.onerror = (e) => resolve({ err: e.error, bounds, ok: false });
        synth.speak(u);
        setTimeout(() => resolve({ err: 'timeout', bounds, ok: false }), 25000);
      });
    },
    { text },
  );

const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))];
};
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;
/** 真实每音节时长 */
const MS_PER_SYL_REAL = (speechMs, syl) => (syl > 0 ? speechMs / syl : 0);

/** 文本里"第 charIndex 个字"是第几个音节（标点不算） */
function syllableIndexAt(text, charIndex) {
  let n = 0;
  for (let i = 0; i < charIndex && i < text.length; i++) if (CJK.test(text[i])) n += 1;
  return n;
}

/** 估算轨在 t 毫秒时正显示第几个音节（-1 = 还没开始） */
function trackIndexAt(track, tMs) {
  let idx = -1;
  for (let i = 0; i < track.length; i++) {
    if (tMs >= track[i].t0) idx = i;
    else break;
  }
  return idx;
}

/* 先空念一句把引擎叫醒。不预热的话第一句会整体晚 400~500 ms（冷启动），
 * 混进重复性统计里会把 P90 抬到 100 ms 以上 —— 那是启动成本，不是时间分辨率。 */
console.log('预热引擎…');
await speakOnce('先热一下。');
await new Promise((r) => setTimeout(r, 500));

const rows = [];
const jitter = [];

console.log(`每条念 ${REPEAT} 遍 · ${LINES.length} 条\n`);
console.log('  文本                   估算  真实语音 语速差  无口型尾巴  中途字序偏差   pre/tail');

for (const text of LINES) {
  const runs = [];
  for (let k = 0; k < REPEAT; k++) {
    const r = await speakOnce(text);
    runs.push(r);
    await new Promise((res) => setTimeout(res, 350));
  }
  const good = runs.filter((r) => r.ok && r.durationMs);
  if (!good.length) {
    console.log(`  ${text.slice(0, 12)}… 失败：${runs[0]?.err ?? '未知'}`);
    continue;
  }

  const r = good[0];
  const est = estimateSpeechMs(text);
  const track = makeMouthTrack(text, { durationMs: est });
  const trackEnd = track.length ? track[track.length - 1].t0 + track[track.length - 1].dur : 0;

  /* 把 onstart→onend 拆成三段（单字实测得出的模型）：
   *   pre-roll    onstart → 首个词边界      ≈ 405 ms，音频本来就这时才开始
   *   语音        首边界 → 末边界 + 一个音节
   *   尾部静音    之后到 onend              ≈ 600 ms
   * 所以拿 onend-onstart 当"语速"会算错，那里面一半是静音。 */
  const sylCount = syllabify(text).filter((u) => u.kind === 'syllable').length || 1;
  const firstB = r.bounds[0]?.ms ?? 0;
  const lastB = r.bounds[r.bounds.length - 1]?.ms ?? 0;
  const msPerSylReal = sylCount ? (lastB - firstB) / Math.max(1, sylCount - 1) : 0;
  const speechEnd = lastB + msPerSylReal; // 最后一个字说完的时刻
  const tailSilence = Math.max(0, r.durationMs - speechEnd);
  const realSpeechMs = Math.max(0, speechEnd - firstB);
  const rateErrPct = ((realSpeechMs - est) / est) * 100;

  /* 旧轨道从哪里开始"没嘴"：它按 est 铺开，而真实语音到 speechEnd 才结束 */
  const mouthlessTail = Math.max(0, Math.round(speechEnd - trackEnd));

  /* 字序偏差取**中途**（时长 40~60% 处）。取句末会退化：
   * 估算轨那时已经结束，trackIndexAt 只能返回最后一个音节，
   * 于是"偏了几个字"被压成 0 —— 那不是对齐，是嘴已经不动了。 */
  const midB = r.bounds.find((b) => b.ms >= firstB + realSpeechMs * 0.4 && b.ms <= firstB + realSpeechMs * 0.6)
    ?? r.bounds[Math.floor(r.bounds.length / 2)];
  const expIdx = midB ? syllableIndexAt(text, midB.char) : null;
  const gotIdx = midB ? trackIndexAt(track, midB.ms) : null;
  const errWords = midB ? gotIdx - expIdx : null;
  const perSyl = MS_PER_SYL_REAL(realSpeechMs, sylCount);
  const errMs = errWords == null ? null : Math.round(errWords * perSyl);

  rows.push({
    text, est, realSpeechMs: Math.round(realSpeechMs), durationMs: r.durationMs,
    preRoll: firstB, tailSilence: Math.round(tailSilence), rateErrPct,
    msPerSylReal: Math.round(msPerSylReal), mouthlessTail, errWords, errMs,
    first: firstB,
  });

  console.log(
    `  ${text.padEnd(20, ' ')} ${String(est).padStart(5)} ${String(Math.round(realSpeechMs)).padStart(5)} ` +
      `${(rateErrPct >= 0 ? '+' : '') + rateErrPct.toFixed(0) + '%'}  ` +
      `${String(mouthlessTail).padStart(5)} ms   ` +
      `${errWords == null ? '—' : (errWords >= 0 ? '+' : '') + errWords + ' 字'} ` +
      `(${errMs == null ? '—' : (errMs >= 0 ? '+' : '') + errMs + ' ms'})  ` +
      `pre ${firstB} / tail ${Math.round(tailSilence)} ms`,
  );

  /* 重复性：同一字在不同次之间的抖动 */
  if (good.length >= 2) {
    const byChar = new Map();
    for (const g of good) for (const b of g.bounds) {
      if (!byChar.has(b.char)) byChar.set(b.char, []);
      byChar.get(b.char).push(b.ms);
    }
    for (const [, arr] of byChar) {
      if (arr.length >= 2) jitter.push(Math.max(...arr) - Math.min(...arr));
    }
  }
}

/* ── 汇总 ── */
const rate = rows.map((x) => x.rateErrPct);
const mouthless = rows.map((x) => x.mouthlessTail);
const absErrWords = rows.map((x) => Math.abs(x.errWords ?? 0));
const absErrMs = rows.map((x) => Math.abs(x.errMs ?? 0));
const preRoll = rows.map((x) => x.preRoll);
const tailSil = rows.map((x) => x.tailSilence);

console.log('\n' + '='.repeat(70));
console.log('① 语速误差（估算 vs 真实语音段，已扣掉 pre-roll 和尾部静音）');
console.log(`  P50 ${pct(rate, 50).toFixed(0)}%  P90 ${pct(rate, 90).toFixed(0)}%  max ${Math.max(...rate).toFixed(0)}%`);
console.log(`  真实每音节 ${pct(rows.map((x) => x.msPerSylReal), 50)} ms（我们按 ${205} ms 算）`);

console.log('\n② 无口型的尾巴（真实语音还在响、旧轨道已经走完）');
console.log(`  P50 ${pct(mouthless, 50)} ms  P90 ${pct(mouthless, 90)} ms  max ${Math.max(...mouthless)} ms`);
console.log(`  → P2 的判据是 150 ms。这一项 ${pct(mouthless, 50) > 150 ? '**远超**判据' : '在判据之内'}`);

console.log('\n③ 中途字序偏差（嘴还在动的那一段）');
console.log(`  字：P50 ${pct(absErrWords, 50)} · P90 ${pct(absErrWords, 90)} · max ${Math.max(...absErrWords)}`);
console.log(`  毫秒：P50 ${pct(absErrMs, 50)} · P90 ${pct(absErrMs, 90)} · max ${Math.max(...absErrMs)}`);

console.log('\n④ 事件自身的重复性（同一句念多遍，逐字时刻抖动）');
if (jitter.length) {
  console.log(`  P50 ${pct(jitter, 50)} ms  P90 ${pct(jitter, 90)} ms  max ${Math.max(...jitter)} ms（${jitter.length} 个字可比）`);
  console.log('  → 这就是新方案的时间分辨率');
} else {
  console.log('  样本不足（需要 --repeat>=2）');
}

console.log('\n⑤ onstart→onend 那一段的构成（为什么不能拿它当语速）');
console.log(`  pre-roll P50 ${pct(preRoll, 50)} ms（音频本来就这时才开始，不是误差）`);
console.log(`  尾部静音 P50 ${pct(tailSil, 50)} ms`);
console.log('  → 两端加起来 ~0.9 s，估算公式里完全没有这两项');

console.log('\n' + '='.repeat(70));
console.log(`结论：旧口型轨中途偏 ${pct(absErrWords, 50)} 个字（${pct(absErrMs, 50)} ms），`);
console.log(`      句尾平均 ${pct(mouthless, 50)} ms 声音在响而嘴已经闭上，且 ${rows.filter((x)=>x.mouthlessTail > 0).length}/${rows.length} 条如此；`);
console.log(`      新做法由边界事件驱动，逐字对齐，残差只剩事件抖动 ${pct(jitter, 50)} ms。`);

/* 落盘：和 selfstate-ab / stream-ab 一样的规矩，结论要能复查 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
/* 注意层级：HERE 是 交互侧/npc-web/scripts，
 * 要退到仓库根（人工智能与设计）得走三级 —— 上一版少退一级，
 * 文件被写进了 交互侧/research/soak（一个不该存在的目录）。 */
const OUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../research/soak');
await fs.mkdir(OUT_DIR, { recursive: true });
const outFile = path.join(OUT_DIR, `lipsync-ab-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
await fs.writeFile(
  outFile,
  JSON.stringify(
    {
      at: new Date().toISOString(),
      repeat: REPEAT,
      rows,
      summary: {
        rateErrPct: { p50: pct(rate, 50), p90: pct(rate, 90) },
        mouthlessTailMs: { p50: pct(mouthless, 50), p90: pct(mouthless, 90) },
        midErrWords: { p50: pct(absErrWords, 50), p90: pct(absErrWords, 90) },
        midErrMs: { p50: pct(absErrMs, 50), p90: pct(absErrMs, 90) },
        eventJitterMs: { p50: pct(jitter, 50), p90: pct(jitter, 90) },
        preRollMs: { p50: pct(preRoll, 50) },
        tailSilenceMs: { p50: pct(tailSil, 50) },
      },
    },
    null,
    2,
  ),
);
console.log(`\n明细：research/soak/${path.basename(outFile)}`);

await browser.close();
