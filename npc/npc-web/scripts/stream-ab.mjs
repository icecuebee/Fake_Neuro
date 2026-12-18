/**
 * 流式 A/B：决策到底提前了多少
 *
 * 跑：node scripts/stream-ab.mjs [--turns=10]
 *
 * 要回答的问题只有一个：**她什么时候能开口**。
 * 非流式时这个时刻 = 整包可用；流式时 = `utterance` 闭合。
 * 后者是这次改造唯一能拿回来的东西，其余（首声 < 1.5 s）早就被垫音旁路拿到了。
 *
 * 控制变量：
 *   每次调用都新建 brain（空记忆），所以两边的 messages **逐字相同**。
 *   记忆留着会长出不同的历史，测出来的差值就不再是流式的贡献。
 *
 * 输出写到 `research/soak/stream-ab-<时间>.json`，和 selfstate-ab 一致。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrain } from '../src/brain/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, '..');
const OUT_DIR = path.resolve(WEB_ROOT, '../research/soak');

const argv = process.argv.slice(2);
const argOf = (k, d) => {
  const hit = argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};
const TURNS = Number(argOf('turns', '10')) || 10;

const cfg = JSON.parse(await fs.readFile(path.join(WEB_ROOT, '.llm.local.json'), 'utf8'));
const persona = JSON.parse(await fs.readFile(path.join(WEB_ROOT, 'prompts/persona.json'), 'utf8'));

/* 固定词表，避免"这个模型没有某个表情"影响对比 */
const EXPR = new Set([
  'happy', 'angry', 'sad', 'relaxed', 'surprised', 'tired', 'skeptical',
  'neutral', 'aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight',
]);

const LINES = [
  '你怎么在这儿？',
  '我刚才说的那个，你还记得吗',
  '别急着走，再待一会儿',
  '你刚才是不是在看窗外',
  '我有点累',
  '你为什么老是看别处',
  '算了，不说这个了',
  '你叫什么名字来着',
  '外面好像要下雨了',
  '你站这么远干嘛',
  '我昨天跟你说过这件事啊',
  '你今天看起来有点不一样',
];

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))];
};
const ms = (v) => (v == null ? '—' : `${Math.round(v)} ms`);

/** 一次干净的调用：新 brain、空记忆、同一个 turnId */
async function once(text, stream) {
  const brain = createBrain({
    persona,
    mode: 'llm',
    llmConfig: { ...cfg, stream },
    availableExpressions: EXPR,
  });
  let utteranceMs = null;
  let utteranceText = null;
  const t0 = performance.now();
  const r = await brain.think(text, {
    stream,
    onPartial: (p) => {
      utteranceMs = p.atMs;
      utteranceText = p.text;
    },
  });
  return {
    text,
    // 流式：台词闭合时刻；非流式：整包可用时刻（那时才能开口）
    speakableMs: stream ? utteranceMs : Math.round(performance.now() - t0),
    completeMs: r.latencyMs,
    utteranceMs,
    valid: r.validation?.ok !== false,
    source: r.source,
    chars: (r.plan?.utterance?.text ?? '').length,
    sameUtterance: utteranceText == null ? null : utteranceText === r.plan?.utterance?.text,
    timings: r.timings ?? null,
  };
}

console.log(`端点 ${new URL(cfg.endpoint).host} · 模型 ${cfg.model} · ${TURNS} 轮 × 2 组\n`);
console.log('    #  流式 台词        整包       | 非流式 可开口      | 差值');

const A = [];
const B = [];
for (let i = 0; i < TURNS; i++) {
  const line = LINES[i % LINES.length];
  const a = await once(line, true);
  const b = await once(line, false);
  A.push(a);
  B.push(b);
  const gain = b.speakableMs - a.speakableMs;
  console.log(
    `  ${String(i + 1).padStart(3)}  ${ms(a.utteranceMs).padStart(8)}  ${ms(a.completeMs).padStart(8)} ` +
      ` | ${ms(b.speakableMs).padStart(8)}          | ${gain > 0 ? '+' : ''}${ms(gain)}` +
      `${a.valid && b.valid ? '' : '  ✗'}`,
  );
}

/* ── 汇总 ── */
const aSpeak = A.map((r) => r.speakableMs).filter((v) => v != null);
const bSpeak = B.map((r) => r.speakableMs).filter((v) => v != null);
const aFull = A.map((r) => r.completeMs);
const bFull = B.map((r) => r.completeMs);

console.log('\n' + '='.repeat(60));
console.log('可开口时刻（这是 P4/P3 真正关心的那个数）');
console.log(`  流式    P50 ${ms(pct(aSpeak, 50))}   P90 ${ms(pct(aSpeak, 90))}`);
console.log(`  非流式  P50 ${ms(pct(bSpeak, 50))}   P90 ${ms(pct(bSpeak, 90))}`);
const gainP50 = pct(bSpeak, 50) - pct(aSpeak, 50);
console.log(`  提前    ${ms(gainP50)}（${((gainP50 / pct(bSpeak, 50)) * 100).toFixed(0)}%）`);

console.log('\n整包完成（身体能动的时刻）');
console.log(`  流式    P50 ${ms(pct(aFull, 50))}   P90 ${ms(pct(aFull, 90))}`);
console.log(`  非流式  P50 ${ms(pct(bFull, 50))}   P90 ${ms(pct(bFull, 90))}`);

console.log('\n副作用检查');
const same = A.filter((r) => r.sameUtterance === true).length;
const checked = A.filter((r) => r.sameUtterance != null).length;
console.log(`  早播的台词与最终计划一致：${same}/${checked}`);
console.log(`  合法率：流式 ${A.filter((r) => r.valid).length}/${A.length} · 非流式 ${B.filter((r) => r.valid).length}/${B.length}`);
const charsA = A.reduce((s, r) => s + r.chars, 0) / A.length;
const charsB = B.reduce((s, r) => s + r.chars, 0) / B.length;
console.log(`  台词长度：流式 ${charsA.toFixed(1)} 字 · 非流式 ${charsB.toFixed(1)} 字（差太多说明两边不是同一个分布）`);

const verdict = gainP50 > 300 ? '有效' : gainP50 > 120 ? '有限' : '无效';
console.log(`\n结论：${verdict}（提前 ${ms(gainP50)}，P50 从 ${ms(pct(bSpeak, 50))} → ${ms(pct(aSpeak, 50))}）`);
if (pct(aSpeak, 90) < 1500) console.log('  P90 也进了 1.5 s 以内 — 这在非流式下做不到。');
else if (pct(bSpeak, 90) >= 1500) console.log('  P90 仍在 1.5 s 之外：慢回合还是慢，流式只削掉了固定的那段。');

await fs.mkdir(OUT_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.join(OUT_DIR, `stream-ab-${stamp}.json`);
await fs.writeFile(
  out,
  JSON.stringify(
    {
      at: new Date().toISOString(),
      model: cfg.model,
      turns: TURNS,
      stream: A,
      blocking: B,
      summary: {
        speakable: { stream: { p50: pct(aSpeak, 50), p90: pct(aSpeak, 90) }, blocking: { p50: pct(bSpeak, 50), p90: pct(bSpeak, 90) } },
        complete: { stream: { p50: pct(aFull, 50) }, blocking: { p50: pct(bFull, 50) } },
        gainP50,
      },
    },
    null,
    2,
  ),
);
console.log(`\n明细：${path.relative(WEB_ROOT, out)}`);
