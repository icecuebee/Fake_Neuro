/**
 * S4 · T2 2AFC 计分
 *
 * 跑：node t2-score.mjs 结果-t2/
 *     node t2-score.mjs 结果-t2/s01.json 结果-t2/s02.json
 *
 * 输入：问卷-t2.html 导出的 json（可以给目录，自动收里面所有 .json）
 * 依赖：答案-t2.json（评分密钥）
 *
 * 判读口径（见 08-S4-2AFC测试协议.md）：
 *   随机水平 50%（强制二选一）
 *   通过  ≥75%
 *   边缘  65–75%（看最低的两组）
 *   失败  <65%（动作映射问题，不是模型）
 *   别动 prompt  <60%
 *
 * 除了主指标，还会算：
 *   · 精确二项检验 + Wilson 95% 置信区间（样本小的时候比正态近似诚实）
 *   · d'（2AFC，等方差假设）
 *   · 位置偏差（目标在左 / 在右的命中率是否不同）
 *   · 被试间一致性（Fleiss κ）—— 低 κ 说明题目本身歧义，不是动作不行
 *   · 抽检题（答错 = 没在看，该被试整份作废）
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KEY_FILE = path.join(HERE, '答案-t2.json');

const PASS = 0.75;
const MARGINAL = 0.65;
const NO_PROMPT = 0.6;
const MIN_SUBJECTS = 3;
const MIN_MS_PER_ITEM = 2500; // 低于这个 = 没看图就点了
const ALPHA = 0.05;

/* ───────────── 统计工具 ───────────── */

function logFact(n) {
  let s = 0;
  for (let i = 2; i <= n; i++) s += Math.log(i);
  return s;
}

const _lf = [0];
function lf(n) {
  for (let i = _lf.length; i <= n; i++) _lf[i] = _lf[i - 1] + Math.log(i);
  return _lf[n];
}

function binomPmf(k, n, p) {
  if (k < 0 || k > n) return 0;
  return Math.exp(lf(n) - lf(k) - lf(n - k) + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

/** 单侧：P(X ≥ k | n, p) */
function binomTailGE(k, n, p = 0.5) {
  let s = 0;
  for (let i = k; i <= n; i++) s += binomPmf(i, n, p);
  return Math.min(1, s);
}

/** 达到 α 显著所需的最小命中数 */
function criticalCount(n, alpha = ALPHA, p = 0.5) {
  for (let k = 0; k <= n; k++) if (binomTailGE(k, n, p) <= alpha) return k;
  return n + 1;
}

/** 检验功效：真值 p，n 次，临界 k，单侧 */
function power(n, pTrue, k) {
  if (k > n) return 0;
  return binomTailGE(k, n, pTrue);
}

/** Wilson 置信区间 */
function wilson(k, n, z = 1.959963984540054) {
  if (!n) return [0, 1];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - m) / d, (c + m) / d];
}

/** 标准正态分位数（Acklam 近似，误差 < 1.2e-9） */
function zInv(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  let q, r;
  if (p < pl) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  q = p - 0.5;
  r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** 2AFC 的 d'：等方差假设下 d' = √2 · z(p) */
function dprime(hit, n) {
  if (!n) return null;
  const p = (hit + 0.5) / (n + 1); // log-linear 校正，避免 0/1 打出 ±∞
  return Math.SQRT2 * zInv(p);
}

/** 两比例 z 检验（双侧） */
function twoPropZ(k1, n1, k2, n2) {
  if (!n1 || !n2) return { z: null, p: null };
  const p1 = k1 / n1;
  const p2 = k2 / n2;
  const pp = (k1 + k2) / (n1 + n2);
  const se = Math.sqrt(pp * (1 - pp) * (1 / n1 + 1 / n2));
  if (!se) return { z: 0, p: 1 };
  const z = (p1 - p2) / se;
  // 双侧 p，用正态近似
  const p = 2 * (1 - normCdf(Math.abs(z)));
  return { z, p };
}

function normCdf(x) {
  // erf 近似（Abramowitz-Stegun 7.1.26）
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** Fleiss κ：每题的评分者间一致性（两个类别：选中目标 / 未选中） */
function fleissKappa(rows) {
  // rows: [{ n, x }]  n=评分人数, x=选中目标的人数
  const usable = rows.filter((r) => r.n >= 2);
  if (!usable.length) return null;
  let sumP = 0;
  let total = 0;
  let totalX = 0;
  for (const r of usable) {
    const n = r.n;
    const x = r.x;
    sumP += (x * x + (n - x) * (n - x) - n) / (n * (n - 1));
    total += n;
    totalX += x;
  }
  const Pbar = sumP / usable.length;
  const p1 = totalX / total;
  const Pe = p1 * p1 + (1 - p1) * (1 - p1);
  if (Pe >= 1) return null;
  return (Pbar - Pe) / (1 - Pe);
}

/* ───────────── 读入 ───────────── */

async function collectFiles(args) {
  const files = [];
  for (const a of args) {
    const st = await fs.stat(a).catch(() => null);
    if (!st) continue;
    if (st.isDirectory()) {
      for (const f of await fs.readdir(a)) {
        if (f.toLowerCase().endsWith('.json')) files.push(path.join(a, f));
      }
    } else {
      files.push(a);
    }
  }
  return files;
}

const pct = (x) => `${(x * 100).toFixed(0)}%`;
const pct1 = (x) => `${(x * 100).toFixed(1)}%`;
const num = (x, d = 2) => (x == null || Number.isNaN(x) ? '—' : x.toFixed(d));

/**
 * 侧别归一化。页面现在用「上 / 下」（四帧一组横排，左右并排会把每帧挤到 120px），
 * 早期版本用过 L / R，这里一并兼容，免得旧数据读不进来。
 */
function sideLabel(v) {
  const s = String(v ?? '').toUpperCase();
  if (s.startsWith('L')) return '左';
  if (s.startsWith('R')) return '右';
  if (s.startsWith('T')) return '上';
  if (s.startsWith('B')) return '下';
  return '?';
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.log('用法：node t2-score.mjs <结果文件或目录> [...]');
    process.exit(1);
  }

  const key = JSON.parse(await fs.readFile(KEY_FILE, 'utf8'));
  const keyByCode = new Map(key.题目.map((t) => [t.题号, t]));

  const files = await collectFiles(args);
  if (!files.length) {
    console.log('没找到结果文件。');
    process.exit(1);
  }

  /* ── 逐份读入、抽检与速答筛查 ── */
  const subjects = [];
  for (const f of files) {
    let data;
    try {
      data = JSON.parse(await fs.readFile(f, 'utf8'));
    } catch {
      console.log(`跳过（不是合法 json）：${path.basename(f)}`);
      continue;
    }
    const rows = data.answers ?? data.答案;
    if (!Array.isArray(rows)) {
      console.log(`跳过（没有 answers 字段）：${path.basename(f)}`);
      continue;
    }

    const elapsed = data.elapsedSec ?? null;
    const perMs = elapsed != null && rows.length ? (elapsed * 1000) / rows.length : null;

    // 抽检：找 key 里标记为抽检的题
    const chk = key.题目.find((t) => t.抽检);
    let chkOk = null;
    if (chk) {
      const a = rows.find((r) => r.code === chk.题号);
      if (a) {
        const side = sideLabel(a.side);
        chkOk = side === chk.目标侧;
      }
    }

    const tooFast = perMs != null && perMs < MIN_MS_PER_ITEM;

    subjects.push({
      name: data.subject ?? data.被试 ?? path.basename(f, '.json'),
      file: path.basename(f),
      seed: data.seed ?? null,
      elapsed,
      perMs,
      rows,
      chkOk,
      tooFast,
      excluded: chkOk === false || tooFast,
      excludeReason: [chkOk === false ? '抽检答错' : null, tooFast ? '速答' : null].filter(Boolean).join(' / '),
    });
  }

  if (!subjects.length) {
    console.log('没有可用的结果文件。');
    process.exit(1);
  }

  /* ── 逐人 ── */
  console.log('=== 逐人命中率（2AFC，随机 50%）===');
  console.log('  被试              命中/总   命中率   位置(上/下)   抽检   用时   状态');
  const kept = [];
  for (const s of subjects) {
    let hit = 0;
    let n = 0;
    let lN = 0;
    let lH = 0;
    let rN = 0;
    let rH = 0;
    for (const a of s.rows) {
      const k = keyByCode.get(a.code);
      if (!k || k.抽检) continue;
      n++;
      const side = sideLabel(a.side);
      const ok = side === k.目标侧;
      if (ok) hit++;
      if (k.目标侧 === '左' || k.目标侧 === '上') { lN++; if (ok) lH++; } else { rN++; if (ok) rH++; }
    }
    s.hit = hit;
    s.n = n;
    s.rate = n ? hit / n : 0;
    s.lH = lH;
    s.lN = lN;
    s.rH = rH;
    s.rN = rN;

    const t = s.elapsed != null ? `${Math.round(s.elapsed / 60)}分${s.elapsed % 60}秒` : '—';
    const pos = `${lH}/${lN} · ${rH}/${rN}`;
    const chk = s.chkOk == null ? '—' : s.chkOk ? '✓' : '✗';
    const st = s.excluded ? `作废（${s.excludeReason}）` : '计入';
    console.log(
      `  ${String(s.name).padEnd(16, '　')} ${String(hit).padStart(2)}/${String(n).padStart(2)}    ` +
        `${pct(s.rate).padStart(4)}     ${pos.padEnd(11)}  ${chk}     ${t}   ${st}`,
    );
    if (!s.excluded) kept.push(s);
  }

  if (!kept.length) {
    console.log('\n所有被试都被剔除（抽检答错或速答）。先检查页面图片是否正常显示。');
    process.exit(1);
  }

  /* ── 逐组（跨被试聚合） ── */
  const byPair = new Map();
  for (const t of key.题目) {
    if (t.抽检) continue;
    byPair.set(t.题号, { ...t, hit: 0, n: 0, reasons: [] });
  }
  for (const s of kept) {
    for (const a of s.rows) {
      const row = byPair.get(a.code);
      if (!row) continue;
      row.n++;
      const side = sideLabel(a.side);
      if (side === row.目标侧) row.hit++;
      else if (a.reason) row.reasons.push(`${s.name}：${a.reason}`);
    }
  }

  console.log('\n=== 逐组可分性（跨所有计入被试）===');
  console.log('  题号  组id    目标态度        命中    命中率   d′     ← 低分组就是该改的动作');
  const rows = [...byPair.values()].sort((a, b) => a.hit / (a.n || 1) - b.hit / (b.n || 1));
  for (const r of rows) {
    const rate = r.n ? r.hit / r.n : 0;
    const dp = dprime(r.hit, r.n);
    const flag =
      rate < 0.5 ? '  ← 低于随机：这一组动作在反向误导' :
      rate < 0.65 ? '  ← 不可用' :
      rate < 0.75 ? '  ← 边缘' : '';
    console.log(
      `  ${r.题号}  ${r.组id.padEnd(6)}  ${(r.目标版本 === 'A' ? r.态度对[0] : r.态度对[1]).padEnd(12, '　')} ` +
        `${String(r.hit).padStart(2)}/${String(r.n).padStart(2)}    ${pct(rate).padStart(4)}   ${num(dp).padStart(5)}${flag}`,
    );
  }

  /* ── 总评 ── */
  const totalHit = kept.reduce((s, o) => s + o.hit, 0);
  const totalN = kept.reduce((s, o) => s + o.n, 0);
  const overall = totalN ? totalHit / totalN : 0;
  const [lo, hi] = wilson(totalHit, totalN);
  const crit = criticalCount(totalN);
  const pw = power(totalN, PASS, crit);
  const dpAll = dprime(totalHit, totalN);

  // 位置偏差
  const lH = kept.reduce((s, o) => s + o.lH, 0);
  const lN = kept.reduce((s, o) => s + o.lN, 0);
  const rH = kept.reduce((s, o) => s + o.rH, 0);
  const rN = kept.reduce((s, o) => s + o.rN, 0);
  const posTest = twoPropZ(lH, lN, rH, rN);

  // 被试间一致性
  const kappa = fleissKappa(
    [...byPair.values()].map((r) => ({ n: r.n, x: r.hit })),
  );

  console.log('\n=== 总评 ===');
  console.log(`  计入被试    ${kept.length} 人（作废 ${subjects.length - kept.length} 人）`);
  console.log(`  trial 数    ${totalN}（${kept.length} 人 × ${(totalN / kept.length).toFixed(1)} 题）`);
  console.log(`  总命中      ${totalHit}/${totalN} = ${pct1(overall)}`);
  console.log(`  Wilson 95%  [${pct1(lo)}, ${pct1(hi)}]`);
  console.log(`  随机水平    50%`);
  console.log(`  精确二项     单侧 p = ${binomTailGE(totalHit, totalN).toFixed(4)}（α=${ALPHA} 的临界命中 = ${crit}/${totalN} = ${pct(crit / totalN)}）`);
  console.log(`  检验功效     若真值为 ${pct(PASS)}，本样本能测出来的概率 ≈ ${pct(pw)}`);
  console.log(`  2AFC d′     ${num(dpAll)}`);
  console.log(`  位置偏差     目标在上 ${lH}/${lN} = ${pct(lN ? lH / lN : 0)} ｜ 目标在下 ${rH}/${rN} = ${pct(rN ? rH / rN : 0)} ｜ 差检验 p = ${posTest.p == null ? '—' : posTest.p.toFixed(3)}`);
  console.log(`  被试间一致   Fleiss κ = ${num(kappa)}`);

  /* ── 结论 ── */
  const problems = [];
  let verdict;
  if (kept.length < MIN_SUBJECTS) {
    verdict = `样本不足（${kept.length}/${MIN_SUBJECTS} 人），现在下结论不可靠。`;
  } else if (overall >= PASS) {
    verdict = '通过：动作通道能在台词不变的前提下承载态度差异，可以往 P2（时序对齐）推进。';
  } else if (overall >= MARGINAL) {
    verdict = '边缘：整体有信号但没到 75%。先修下面命中最低的组，不要动 prompt。';
  } else if (overall >= NO_PROMPT) {
    verdict = '未通过：动作区分度不够。按项目口径，问题在动作词表 / 映射器（gestures.js），不是模型。';
  } else {
    verdict = '未通过且低于 60%：这套动作在游戏里等于没做。别去调 prompt，回到 gestures.js 的幅度与通道。';
  }

  if (posTest.p != null && posTest.p < ALPHA) {
    problems.push(`位置偏差显著（p=${posTest.p.toFixed(3)}）：目标是上下平衡的，命中率却偏向一侧 —— 先查页面是否把上下画反了。`);
  }
  if (kappa != null && kappa < 0.2) {
    problems.push(`被试间一致性低（κ=${num(kappa)}）：同一题不同人选的都不一样，更可能是题面有歧义，而不是动作不可读。`);
  }
  if (pw < 0.8 && overall >= PASS) {
    problems.push(`本样本对 ${pct(PASS)} 的功效只有 ${pct(pw)}：结论方向可信，但别写成"证实"，扩到 8–10 人更稳。`);
  }

  console.log(`\n  结论：${verdict}`);
  if (problems.length) {
    console.log('\n=== 需要先处理的解读风险 ===');
    for (const p of problems) console.log(`  · ${p}`);
  }

  /* ── 低分组的自由描述（最有用的定性线索） ── */
  const low = rows.filter((r) => r.n && r.hit / r.n < MARGINAL && r.reasons.length);
  if (low.length) {
    console.log('\n=== 低分组的理由（最有用的定性线索）===');
    for (const r of low) {
      const tgt = r.目标版本 === 'A' ? r.态度对[0] : r.态度对[1];
      console.log(`  ${r.题号} ${r.组id}（想表达「${tgt}」）`);
      for (const n of r.reasons.slice(0, 8)) console.log(`      ${n}`);
    }
  }

  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
