/**
 * 身体回灌的 A/B：它到底有没有用？
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么不能只靠单测
 * ══════════════════════════════════════════════════════════════
 * 单测只能证明「这一节真的进了 prompt、措辞没错」。它证明不了
 * **这件事做出来有没有效果** —— 而回灌的整个理由就是修一个观感问题：
 * 没有自己身体的记忆时，LLM 会连续好几轮做同一个动作（`tilt_right`
 * 连着出现四五次），看起来像卡住了。
 *
 * 所以这里跑一个 A/B：同一串话术、同一个模型、同一份 persona，
 * 唯一差别是 `self` 传不传。指标是**相邻两轮的语义重复度**。
 *
 * ══════════════════════════════════════════════════════════════
 * 怎么模拟"她身上还在演"
 * ══════════════════════════════════════════════════════════════
 * 没有真播放器，就按编译结果反推：上一轮的计划编译出来时长 D，
 * 这一轮在她演到 0.9 s（约等于用户打完下一句）时提交。
 * 这和真页面的时序一致 —— LLM 那两秒里上一段动作还在播，
 * 提交那一刻定格的就是这份状态。
 *
 * ══════════════════════════════════════════════════════════════
 * 结果怎么读
 * ══════════════════════════════════════════════════════════════
 *   repeat   相邻两轮 token 集合的 Jaccard。越低越不像卡住
 *   exact    相邻两轮 token 集合**完全相同**的轮次占比（最难看的那种）
 *   valid    校验通过率（回灌不许把输出搞坏，这是副作用指标）
 *
 * 12 轮 × 2 组的样本很小，别拿小数点后一位当结论；看方向。
 *
 *   node scripts/selfstate-ab.mjs                # 用 .llm.local.json
 *   node scripts/selfstate-ab.mjs --turns 8
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrain } from '../src/brain/index.js';
import { compilePlan } from '../src/compile/compile.js';
import { selfLine } from '../src/brain/selfState.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, '..');

function argOf(name, dflt = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const TURNS = Number(argOf('turns', 12));
const PACE = Number(argOf('pace', 0));
const SEED_STATE_AT = 0.9; // 提交时上一段演到第几秒

/* ─────────── 凭据 ─────────── */
let cfg = {};
try {
  cfg = JSON.parse(await fs.readFile(path.join(WEB_ROOT, '.llm.local.json'), 'utf8'));
} catch {
  console.error('✗ 没有 .llm.local.json，这个 A/B 必须用真模型');
  process.exit(1);
}
const llmConfig = {
  endpoint: cfg.endpoint,
  model: cfg.model,
  apiKey: cfg.apiKey ?? cfg.key,
  timeoutMs: 30_000,
};

/* ─────────── 语料 ───────────
 *
 * 刻意选**同一种情绪连续推进**的一段：抱怨累 → 追问 → 表示不信 → 软化。
 * 这是最容易让模型重复动作的场景 —— 每轮都是"安抚 + 不认同"，
 * 语义上确实可以用同一个手势，所以"不重复"才有难度。
 */
const LINES = [
  '我今天特别累，什么都不想干。',
  '你怎么什么都不说。',
  '我不是在怪你。',
  '就是……有点撑不住了。',
  '你说我是不是该休息一阵。',
  '可是休息了事情还是那么多。',
  '算了，不说这个了。',
  '你陪我坐一会儿行吗。',
  '我是不是很烦。',
  '你别安慰我，我不需要。',
  '……其实需要。',
  '谢谢。',
];

const persona = JSON.parse(
  await fs.readFile(path.join(WEB_ROOT, 'prompts/persona.json'), 'utf8'),
);

const jaccard = (a, b) => {
  const A = new Set(a);
  const B = new Set(b);
  if (!A.size && !B.size) return 1;
  const inter = [...A].filter((x) => B.has(x)).length;
  return inter / (A.size + B.size - inter);
};

const tokensOf = (plan) => [...new Set((plan.timeline ?? []).map((e) => e.sem).filter(Boolean))];

/**
 * 跑一组。
 * @param {boolean} withSelf 传不传 self
 */
async function run(withSelf) {
  const brain = createBrain({ persona, mode: 'llm', llmConfig, onStatus: () => {} });
  if (!brain.ready) throw new Error('LLM 未配置');

  const rows = [];
  /** 上一轮编译结果 —— 只有开着回灌时才用它构造 self */
  let prev = null;

  for (let i = 0; i < TURNS; i++) {
    const text = LINES[i % LINES.length];

    let self = null;
    if (withSelf && prev) {
      const elapsed = Math.min(SEED_STATE_AT, prev.durationSec * 0.8);
      self = {
        playing: elapsed < prev.durationSec,
        tokens: prev.tokens,
        active: prev.tokens,
        elapsedSec: elapsed,
        durationSec: prev.durationSec,
        source: 'dialogue',
        last: prev.tokens.length
          ? { tokens: prev.tokens, outcome: 'cut', playedSec: elapsed, durationSec: prev.durationSec, agoSec: 0 }
          : null,
      };
    }

    const r = await brain.think(text, { gesture: null, presence: null, self });
    const tokens = tokensOf(r.plan);

    // 编译一次，拿到真实时长给下一轮当"正在演多久"
    let durationSec = 2;
    try {
      const c = compilePlan(r.plan, {});
      durationSec = c.durationMs / 1000;
    } catch { /* 编译失败就按 2 s 算，不影响 A/B */ }

    rows.push({
      i: i + 1,
      text,
      tokens,
      valid: r.validation.ok,
      source: r.source,
      selfLine: self ? selfLine(self) : null,
    });
    prev = { tokens, durationSec };

    process.stdout.write(
      `  ${String(i + 1).padStart(2)}. ${r.validation.ok ? '✓' : '✗'} [${tokens.join(',') || '—'}]` +
        `${self ? `  ${selfLine(self)?.slice(0, 30) ?? ''}` : ''}\n`,
    );
    if (PACE) await new Promise((s) => setTimeout(s, PACE));
  }
  return rows;
}

/* ─────────── 跑两组 ─────────── */
console.log(`\nA 组：不回灌（对照组）· ${TURNS} 轮`);
const A = await run(false);
console.log(`\nB 组：回灌（实验组）· ${TURNS} 轮`);
const B = await run(true);

/* ─────────── 统计 ─────────── */
/** 单个动作的占有率 —— 比 Jaccard 更贴近"看起来卡住" */
function topToken(rows) {
  const m = new Map();
  for (const row of rows) for (const t of row.tokens) m.set(t, (m.get(t) || 0) + 1);
  const arr = [...m.entries()].sort((a, b) => b[1] - a[1]);
  if (!arr.length) return { token: '—', count: 0, rate: 0 };
  return { token: arr[0][0], count: arr[0][1], rate: +(arr[0][1] / rows.length).toFixed(3) };
}

function stats(rows) {
  const reps = [];
  let exact = 0;
  for (let i = 1; i < rows.length; i++) {
    const r = jaccard(rows[i - 1].tokens, rows[i].tokens);
    reps.push(r);
    if (r === 1 && rows[i].tokens.length) exact += 1;
  }
  const valid = rows.filter((r) => r.valid).length;
  const n = reps.length || 1;
  const mean = reps.reduce((s, x) => s + x, 0) / n;
  const sorted = [...reps].sort((x, y) => x - y);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  return {
    mean: +mean.toFixed(3),
    median: +median.toFixed(3),
    exact,
    exactRate: +(exact / n).toFixed(3),
    valid,
    validRate: +(valid / rows.length).toFixed(3),
    top: topToken(rows),
    n: rows.length,
  };
}

const sa = stats(A);
const sb = stats(B);

const pad = (s, n) => String(s).padEnd(n);
console.log('\n────────────────────────────────────────────────────────────');
console.log(`${pad('', 12)}${pad('不回灌', 14)}${pad('回灌', 14)}说明`);
console.log('────────────────────────────────────────────────────────────');
console.log(`${pad('相邻重复度', 12)}${pad(sa.mean, 14)}${pad(sb.mean, 14)}0 = 每轮全换，1 = 完全一样`);
console.log(`${pad('中位数', 12)}${pad(sa.median, 14)}${pad(sb.median, 14)}少数轮次极端值的影响`);
console.log(`${pad('最高频动作', 12)}${pad(`${sa.top.token} ${(sa.top.rate * 100).toFixed(0)}%`, 14)}${pad(`${sb.top.token} ${(sb.top.rate * 100).toFixed(0)}%`, 14)}单个动作铺满多少轮（最像卡住的那个）`);
console.log(`${pad('原样重复轮数', 12)}${pad(`${sa.exact}/${sa.n - 1}`, 14)}${pad(`${sb.exact}/${sb.n - 1}`, 14)}连着两轮 token 集合完全相同`);
console.log(`${pad('计划合法率', 12)}${pad(`${(sa.validRate * 100).toFixed(0)}%`, 14)}${pad(`${(sb.validRate * 100).toFixed(0)}%`, 14)}回灌不该把输出搞坏`);
console.log('────────────────────────────────────────────────────────────');

const better = sb.mean < sa.mean;
const topBetter = sb.top.rate < sa.top.rate;
console.log(
  better
    ? `\n方向上有效：重复度 ${sa.mean} → ${sb.mean}（降 ${(((sa.mean - sb.mean) / (sa.mean || 1)) * 100).toFixed(0)}%）`
    : `\n方向无效：重复度 ${sa.mean} → ${sb.mean}。${sb.validRate < sa.validRate ? '而且合法率也掉了，要回滚。' : '回灌没解决重复问题，得换思路。'}`,
);
console.log(
  topBetter
    ? `最高频动作的占有率 ${(sa.top.rate * 100).toFixed(0)}% → ${(sb.top.rate * 100).toFixed(0)}%（${sa.top.token} → ${sb.top.token}）`
    : `⚠ 最高频动作没有变少（${(sa.top.rate * 100).toFixed(0)}% → ${(sb.top.rate * 100).toFixed(0)}%），"卡住"的观感可能没修掉`,
);
console.log('样本只有几十轮，别当显著性结论 —— 看方向，以及看具体是哪几轮在重复。');

/* 落盘 */
const outDir = path.resolve(WEB_ROOT, '../research/soak');
await fs.mkdir(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const report = {
  at: new Date().toISOString(),
  turns: TURNS,
  model: cfg.model,
  baseline: { stats: sa, rows: A },
  withSelf: { stats: sb, rows: B },
};
await fs.writeFile(path.join(outDir, `selfstate-ab-${stamp}.json`), JSON.stringify(report, null, 2));
console.log(`\n报告：research/soak/selfstate-ab-${stamp}.json`);
