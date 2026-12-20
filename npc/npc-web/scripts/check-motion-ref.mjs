/**
 * ③ 人形参考对齐：动作的时间-幅度落在「人做得出来、也读得出来」的区间里吗
 *
 * 跑：npm run ref:check
 *     npm run ref:check -- --from 另一个参考.json
 *
 * 为什么需要它：
 *   ② 判"方向对不对"，① 判"看不看得见"，都不管**节奏**。
 *   一个 90ms 就弹到位的点头，方向对、像素也够，但看起来像抽搐；
 *   一个 3 秒才落回原位的摊手，会像慢动作。这两类错误几何断言全过。
 *
 * 量什么（从编译后的曲线直接算，不渲染）：
 *   peakDeg  峰值角度（轴式曲线 |deg × w| 的最大值）
 *   riseMs   5% → 90% 峰值所用的时间（起手）
 *   holdMs   停在 ≥90% 峰值上的时长（保持）
 *   fallMs   90% → 5% 的时间（收回）
 *   cycles   摆动类动作的方向反转次数 / 2
 *   periodMs 摆动类动作的平均周期
 *
 * 参考区间来自 `reference.json`（先验，不是真人实测）：
 *   准备 200–400ms、stroke 200–600ms、收回 200–400ms 是手势研究的常见量级。
 *   换成真人录像后，把这个文件换成实测分位数即可，脚本不用改。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePlan } from '../src/plan/validate.js';
import { compilePlan, sampleCompiled } from '../src/compile/compile.js';
import { GESTURES } from '../src/compile/gestures.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '../../research/amp-check/动作参考.md');
const DEFAULT_REF = path.resolve(HERE, '../../research/amp-check/reference.json');

const STEP_MS = 10;

function argOf(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

/** 单事件计划。不加 gaze / expression：它们的时长会把 compiled.durationMs 撑长 */
function planOf(token, g) {
  return {
    turn_id: 0,
    intent: `ref · ${token}`,
    self_check: { want_to_convey: ['参考'] },
    utterance: { text: '……', prosody: { rate: 1, pitch_shift: 0, volume: 0.95 } },
    timeline: [{ t0: 0, dur: g.dur ?? 1, ch: g.ch, sem: token }],
  };
}

/**
 * 逐帧收集**每条曲线**的值，而不是只留一个最大值。
 *
 * 为什么要按曲线留：挥手的大臂 aim 是恒定的 w=1，如果只取"幅值最大的那条"，
 * 数出来的永远是那条直线，摆动次数恒为 0（第一版就是这么把 wave 判成不动的）。
 * 摆动要在**变化最大的那条曲线**上数。
 */
function seriesOf(compiled) {
  const durMs = compiled.durationMs;
  const curves = new Map(); // key → number[]
  const axisPeak = []; // 每帧：轴式曲线的最大 |deg × w|
  let aimDominant = false;

  for (let t = 0; t <= durMs; t += STEP_MS) {
    const s = sampleCompiled(compiled, t);
    let frameAxis = 0;
    let frameAim = 0;
    for (const [bone, list] of Object.entries(s.bones)) {
      list.forEach((c) => {
        // 稳定标识：不能按下标编号。sampleCompiled 只返回 |w|>1e-4 的曲线，
        // 下标每帧都会错位，两条 forward 曲线（−100° 恒定的 + 20° 摆动的）
        // 会被并成一条 —— 挥手的摆动就是这么被抹平、数成 0 次的。
        const key = `${bone}|${c.aim ? 'aim' : c.axis}|${c.aim ? `${c.aim.elev},${c.aim.azim}` : c.deg}`;
        if (!curves.has(key)) curves.set(key, new Array(axisPeak.length).fill(0));
        curves.get(key).push(c.aim ? c.w : c.deg * c.w);
        if (c.aim) frameAim = Math.max(frameAim, Math.abs(c.w));
        else frameAxis = Math.max(frameAxis, Math.abs(c.deg * c.w));
      });
    }
    // 补齐：这一帧没出现的曲线记 0，保证所有序列等长
    for (const arr of curves.values()) if (arr.length < axisPeak.length + 1) arr.push(0);
    axisPeak.push(frameAxis);
    if (frameAim > frameAxis) aimDominant = true;
  }
  return { durMs, curves, axisPeak, aimDominant };
}

function profileOf(series) {
  const { curves, axisPeak, durMs } = series;
  const all = [...curves.values()];
  const act = [];
  for (let i = 0; i < axisPeak.length; i++) {
    let m = axisPeak[i];
    for (const arr of all) m = Math.max(m, Math.abs(arr[i] ?? 0));
    act.push(m);
  }
  const peak = Math.max(...act);
  const peakDeg = Math.max(...axisPeak);
  if (!(peak > 0)) return { peak: 0, peakDeg: 0 };

  const lo = peak * 0.05;
  const hi = peak * 0.9;
  const first = (thr) => act.findIndex((v) => v >= thr);
  const last = (thr) => {
    for (let i = act.length - 1; i >= 0; i--) if (act[i] >= thr) return i;
    return -1;
  };
  const t5 = first(lo);
  const t90 = first(hi);
  const l90 = last(hi);
  const l5 = last(lo);
  const riseMs = t5 < 0 || t90 < 0 ? null : (t90 - t5) * STEP_MS;
  const holdMs = t90 < 0 || l90 < 0 ? null : (l90 - t90) * STEP_MS;
  const fallMs = l90 < 0 || l5 < 0 ? null : (l5 - l90) * STEP_MS;
  const spanMs = l5 < 0 ? null : (l5 + 1) * STEP_MS;

  // 摆动：逐条曲线数方向反转，取反转最多的那条。
  // 不能按"变化范围最大"选：挥手的小臂同时有 0→−100° 的单调曲线和 ±20° 的摆动曲线，
  // 前者范围大得多，却一次反转都没有。
  let cycles = 0;
  for (const arr of all) {
    const mx = Math.max(...arr.map(Math.abs));
    if (!(mx > 0)) continue;
    const dead = mx * 0.2;
    let flips = 0;
    let sign = 0;
    for (const v of arr) {
      if (Math.abs(v) < dead) continue;
      const s = Math.sign(v);
      if (sign && s !== sign) flips++;
      sign = s;
    }
    cycles = Math.max(cycles, flips / 2);
  }
  const periodMs = cycles > 0 && spanMs ? Math.round(spanMs / cycles) : null;

  return {
    peak,
    peakDeg: peakDeg || null,
    riseMs,
    holdMs,
    fallMs,
    spanMs,
    cycles,
    periodMs,
    aimDominant: series.aimDominant,
  };
}

function inRange(v, range) {
  if (v == null) return true;
  return v >= range[0] && v <= range[1];
}

async function main() {
  const refPath = argOf('from', DEFAULT_REF);
  const ref = JSON.parse(await fs.readFile(refPath, 'utf8'));

  console.log(`参考：${path.basename(refPath)}`);
  console.log('  token            峰值°   上升    保持    回落    周期   判定');

  const rows = [];
  let bad = 0;
  let warned = 0;

  for (const token of Object.keys(GESTURES)) {
    const g = GESTURES[token];
    const spec = { ...ref.默认, ...(ref.组[token] ?? {}) };

    const v = validatePlan(planOf(token, g), { availableExpressions: new Set(['neutral']) });
    if (!v.plan) {
      console.log(`  ✗ ${token} 计划不合法：${JSON.stringify(v.errors)}`);
      bad++;
      continue;
    }
    const compiled = compilePlan(v.plan, { availableExpressions: new Set(['neutral']) });
    const p = profileOf(seriesOf(compiled));

    const issues = [];
    if (spec.peakDeg && p.peakDeg != null && !inRange(p.peakDeg, spec.peakDeg)) {
      issues.push(`峰值 ${p.peakDeg.toFixed(1)}° 不在 ${spec.peakDeg.join('–')}°`);
    }
    if (spec.kind === 'oscillating') {
      if (spec.cycles && !inRange(p.cycles, spec.cycles)) {
        issues.push(`摆动 ${p.cycles.toFixed(1)} 次不在 ${spec.cycles.join('–')}`);
      }
      if (spec.periodMs && !inRange(p.periodMs, spec.periodMs)) {
        issues.push(`周期 ${p.periodMs}ms 不在 ${spec.periodMs.join('–')}ms`);
      }
    } else {
      if (!inRange(p.riseMs, spec.riseMs)) issues.push(`上升 ${p.riseMs}ms 不在 ${spec.riseMs.join('–')}`);
      if (!inRange(p.holdMs, spec.holdMs)) issues.push(`保持 ${p.holdMs}ms 不在 ${spec.holdMs.join('–')}`);
      if (!inRange(p.fallMs, spec.fallMs)) issues.push(`回落 ${p.fallMs}ms 不在 ${spec.fallMs.join('–')}`);
    }
    if (!inRange(p.spanMs, spec.totalMs)) issues.push(`动作时长 ${p.spanMs}ms 不在 ${spec.totalMs.join('–')}`);

    const isWarn = !!spec.warn;
    const ok = issues.length === 0;
    if (!ok) {
      if (isWarn) warned++;
      else bad++;
    }

    rows.push({ token, p, issues, ok, kind: spec.kind, warn: !!spec.warn });
    console.log(
      `  ${ok ? '✓' : isWarn ? '!' : '✗'} ${token.padEnd(15)} ` +
        `${(p.peakDeg ?? 0).toFixed(1).padStart(5)}  ` +
        `${String(p.riseMs ?? '—').padStart(4)}  ${String(p.holdMs ?? '—').padStart(4)}  ` +
        `${String(p.fallMs ?? '—').padStart(4)}  ${String(p.periodMs ?? '—').padStart(4)}  ` +
        (ok ? '' : issues.join('；')),
    );
  }

  console.log('\n=== 判定 ===');
  console.log(`  ${rows.length} 个动作：${rows.length - bad - warned} 个在区间内，${warned} 个建议（warn），${bad} 个超出`);
  if (bad) {
    console.log('  超出不一定是错——先判断是「动作本身怪」还是「参考区间定窄了」：');
    console.log('  · 上升 < 60ms 或回落 < 60ms → 像抽搐，改 gestures.js 的关键帧');
    console.log('  · 周期 > 900ms（挥手）→ 像慢动作打招呼，缩短 dur');
    console.log('  · 只是超一点 → 先别改，等真人数据再说');
  }

  const md = [
    '# 动作时间-幅度参考对齐',
    '',
    `> 生成于 ${new Date().toISOString()} · 参考文件 \`${path.basename(refPath)}\``,
    '> 参考区间是**先验**（手势相位常识 + 设计意图），不是真人实测；换成实测分位数时脚本不用改。',
    '',
    '| token | 峰值° | 上升ms | 保持ms | 回落ms | 周期ms | 摆动 | 结果 |',
    '|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => {
      const s = r.kind === 'oscillating' ? (r.p.cycles ?? 0).toFixed(1) : '—';
      return `| \`${r.token}\` | ${(r.p.peak ?? 0).toFixed(1)} | ${r.p.riseMs ?? '—'} | ${r.p.holdMs ?? '—'} | ${r.p.fallMs ?? '—'} | ${r.p.periodMs ?? '—'} | ${s} | ${r.ok ? '✓' : (r.warn ? '**!** ' : '**✗** ') + r.issues.join('；')} |`;
    }),
    '',
    `共 ${rows.length} 个动作，${rows.length - bad} 个在区间内。`,
    '',
    '## 怎么用',
    '',
    '- **上升 < 60ms**：动作像抽搐。人做一个示意动作，起手通常 150–350ms。',
    '- **回落 < 80ms**：收得太急，像被剪断。',
    '- **保持 > 1.5s**：定格太久，像忘了放下手。',
    '- **挥手周期 > 900ms**：一次摆动太慢，读起来像"举手示意"而不是"挥手"。',
    '- 超出但幅度很小（<10%）时不必动：这些区间本来就是为了抓"明显不对劲"，不是精度指标。',
    '',
    '## 换成真人数据',
    '',
    '录一段真人做同样动作的视频 → 取关节角轨迹 → 算同样的 rise/hold/fall/period 分位数 → 写进 `reference.json` 的同名字段 → `npm run ref:check -- --from 新文件.json`。',
    '',
  ];
  await fs.writeFile(OUT, md.join('\n'));
  console.log(`\n报告 ${OUT}`);

  if (bad) process.exit(2);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
