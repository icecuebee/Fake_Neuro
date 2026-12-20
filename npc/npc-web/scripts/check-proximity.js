/**
 * 位置类反射自检（纯模块，不启浏览器）
 *
 * 分六节：
 *   A 零回归 —— 看不见时一切复位，且不许有任何反应
 *   B 触发 —— 三条阈值各自只在**跨过**那一帧触发一次
 *   C 滞回 —— 站在阈值附近抖不许连发；退回安全距离才能再触发
 *   D 冷却 —— 3 s 内不连发，但不同种类之间互不干扰
 *   E armed —— 身体被占时不吞掉，空下来立刻动；等待时间算进延迟
 *   F 模板 —— 三条静默计划都合法、可编译、且**真的不出声**
 *
 * 最要紧的是 A 和 E：
 *   A 挂了 = 她开始知道看不见的事（整套具身测试作废）
 *   E 挂了 = 说话时被贴脸，她永远不会后仰（看起来像没反应）
 *
 *   node scripts/check-proximity.js
 */

import { createProximity, PROXIMITY } from '../src/play/proximity.js';
import { reactionPlan, REFLEX_KIND, describeReflex, isSilentKind } from '../src/brain/reflex.js';
import { validatePlan } from '../src/plan/validate.js';
import { compilePlan } from '../src/compile/compile.js';
import { GESTURE_TOKENS } from '../src/compile/gestures.js';

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';

let pass = 0;
const failures = [];
function assert(cond, msg) {
  if (cond) pass += 1;
  else failures.push(msg);
}
function section(t) {
  console.log(`\n${t}`);
}

/** 喂一串观测，返回所有产出的决策 */
function feed(p, list, { armed = true, step = 1 / 12.5 } = {}) {
  const out = [];
  for (const f of list) {
    const d = p.update({
      now: f.now, seen: f.seen, distance: f.distance,
      occludedRatio: f.occludedRatio ?? 0, armed: f.armed ?? armed,
    });
    if (d) out.push(d);
  }
  return out;
}

/* ═════════════ A. 看不见就一条都不许有 ═════════════ */
section('A. 看不见时：沉默 + 复位');
{
  const p = createProximity();
  // 先正常看见、站得很近
  feed(p, [{ now: 1.0, seen: true, distance: 0.6 }]);
  assert(p.state.inClose === true, 'A1 看得见且很近 → 进了"太近"状态');

  // 突然看不见（走到墙后），距离仍然报 0.6（门控照样给距离）
  const hidden = feed(p, [
    { now: 1.1, seen: false, distance: 0.6 },
    { now: 1.2, seen: false, distance: 0.6 },
    { now: 1.3, seen: false, distance: 0.6 },
  ]);
  assert(hidden.length === 0, 'A2 看不见时绝不产出决策', hidden.length);
  assert(p.state.inClose === false, 'A3 看不见时状态复位（不是"记着刚才很近"）');
  assert(p.state.prevDist === null, 'A4 prevDist 也清空');

  /* 从墙后走到她脸前，这是"她第一次看见他，而他就在眼前" —— **该**后仰。
   * 用一个没触发过的新实例：老实例 0.4 s 前刚后仰过，冷却挡住是正确行为，
   * 拿它验这条会把"冷却生效"误判成"复位失效"。 */
  const p3 = createProximity();
  feed(p3, [{ now: 0, seen: true, distance: 2.0 }]);
  feed(p3, [{ now: 0.5, seen: false, distance: 0.6 }]); // 绕到墙后，此刻看不见
  const out = feed(p3, [{ now: 1.0, seen: true, distance: 0.6 }]); // 从墙后贴到脸前
  assert(out.length === 1 && out[0].kind === 'too_close',
    'A5 从遮挡后出现且极近 → 后仰（复位使"第一次看见"被正确判为跨阈值）', JSON.stringify(out));

  // 看不见但很远的也不用管
  const p2 = createProximity();
  const farHidden = feed(p2, [{ now: 1, seen: false, distance: 5.0 }]);
  assert(farHidden.length === 0, 'A6 看不见 + 很远 → 沉默');
}

/* ═════════════ B. 三条阈值各触发一次 ═════════════ */
section('B. 三条阈值：只在跨过那一帧触发一次');
{
  // 太近
  const p = createProximity();
  const seq = [];
  for (let i = 0; i < 20; i++) seq.push({ now: i * 0.08, seen: true, distance: Math.max(0.5, 2.0 - i * 0.1) });
  const out = feed(p, seq);
  assert(out.length === 1, 'B1 一路走近只触发一次（不是每帧）', `实际 ${out.length} 次`);
  assert(out[0]?.kind === 'too_close', 'B2 触发的是 too_close', out[0]?.kind);
  assert(out[0]?.distance <= PROXIMITY.closeDist, 'B3 触发时距离确实过了阈值', out[0]?.distance);

  // 退开
  const p2 = createProximity();
  const seq2 = [];
  for (let i = 0; i < 20; i++) seq2.push({ now: i * 0.08, seen: true, distance: 1.2 + i * 0.1 });
  const out2 = feed(p2, seq2);
  assert(out2.length === 1, 'B4 一路走开只触发一次', `实际 ${out2.length} 次`);
  assert(out2[0]?.kind === 'backed_away', 'B5 触发的是 backed_away', out2[0]?.kind);

  // 看不清
  const p3 = createProximity();
  const out3 = feed(p3, [
    { now: 0, seen: true, distance: 2.0, occludedRatio: 0.0 },
    { now: 0.1, seen: true, distance: 2.0, occludedRatio: 0.2 },
    { now: 0.2, seen: true, distance: 2.0, occludedRatio: 0.45 },
    { now: 0.3, seen: true, distance: 2.0, occludedRatio: 0.6 },
  ]);
  assert(out3.length === 1 && out3[0].kind === 'blocked', 'B6 遮挡比升高触发 blocked', JSON.stringify(out3));

  // 优先级：同帧跨过多个阈值时，"太近"最急
  const p4 = createProximity();
  const out4 = feed(p4, [{ now: 0, seen: true, distance: 0.6, occludedRatio: 0.5 }]);
  assert(out4.length === 1 && out4[0].kind === 'too_close', 'B7 同帧多个阈值 → 太近优先', JSON.stringify(out4));
}

/* ═════════════ C. 滞回 ═════════════ */
section('C. 滞回：站在阈值上抖不许连发');
{
  const p = createProximity();
  // 在 0.9 m 附近来回抖（0.88 / 0.92 交替），每次间隔都超过冷却
  const seq = [];
  for (let i = 0; i < 30; i++) {
    seq.push({ now: i * 1.0, seen: true, distance: i % 2 ? 0.88 : 0.92 });
  }
  const out = feed(p, seq);
  assert(out.length === 1, 'C1 在阈值上抖 30 次只触发一次', `实际 ${out.length} 次`);
  assert(p.state.inClose === true, 'C2 触发后 inClose 保持为 true（还没退回安全距离）');

  // 退回 1.3 m（过了 closeExit 1.25）→ 解除
  feed(p, [{ now: 40, seen: true, distance: 1.3 }]);
  assert(p.state.inClose === false, 'C3 退到 closeExit 以外 → 解除');

  // 再走近 → 能再触发
  const out2 = feed(p, [{ now: 45, seen: true, distance: 0.7 }]);
  assert(out2.length === 1, 'C4 解除之后再走近 → 可以再触发', `实际 ${out2.length}`);

  // 退开方向的滞回
  const p2 = createProximity();
  const seq2 = [];
  for (let i = 0; i < 30; i++) seq2.push({ now: i * 1.0, seen: true, distance: i % 2 ? 2.65 : 2.55 });
  const o2 = feed(p2, seq2);
  assert(o2.length === 1, 'C5 在 awayDist 上抖也只触发一次', `实际 ${o2.length}`);
}

/* ═════════════ D. 冷却 ═════════════ */
section('D. 冷却：短时间内不连发');
{
  const p = createProximity();
  // 走近 → 触发；退回 → 解除；立刻又走近（0.5 s 内）→ 应被冷却挡住
  const out = feed(p, [
    { now: 0.0, seen: true, distance: 0.7 },
    { now: 0.2, seen: true, distance: 1.4 }, // 解除
    { now: 0.4, seen: true, distance: 0.7 }, // 又近，但还在冷却
  ]);
  assert(out.length === 1, 'D1 冷却期内不重复触发', `实际 ${out.length} 次`);

  // 过了冷却就能再触发
  const out2 = feed(p, [
    { now: 0.6, seen: true, distance: 1.4 },
    { now: PROXIMITY.cooldownSec + 0.5, seen: true, distance: 0.7 },
  ]);
  assert(out2.length === 1, 'D2 冷却过后可以再触发', `实际 ${out2.length}`);

  // 不同种类互不干扰（同帧只给一个，但下一个不同种类不该被上一个的冷却挡死）
  const p2 = createProximity();
  const o = feed(p2, [
    { now: 0.0, seen: true, distance: 0.7 },              // too_close
    { now: 0.1, seen: true, distance: 1.4 },              // 解除
    { now: 0.2, seen: true, distance: 1.4, occludedRatio: 0.5 }, // blocked，但冷却中
    { now: 3.5, seen: true, distance: 1.4, occludedRatio: 0.5 }, // 冷却过了
  ]);
  assert(o.length === 2, 'D3 冷却不影响"冷却过后再触发"', `实际 ${o.length}`);
  assert(o[1]?.kind === 'blocked', 'D4 第二条是 blocked', o[1]?.kind);
}

/* ═════════════ E. armed：被占时不吞掉 ═════════════ */
section('E. 身体被占：先记着，空下来立刻动');
{
  const p = createProximity();
  const o = feed(p, [
    { now: 0.0, seen: true, distance: 0.7, armed: false },
    { now: 0.1, seen: true, distance: 0.7, armed: false },
    { now: 0.2, seen: true, distance: 0.7, armed: false },
  ]);
  assert(o.length === 0, 'E1 被占期间不产出决策', `实际 ${o.length}`);
  assert(p.state.inClose === false, 'E2 被占期间**不置** inClose（否则就永远不后仰了）');

  // 空下来 → 立刻触发，且 waitSec 从"第一次跨过阈值"算起
  const o2 = feed(p, [{ now: 2.0, seen: true, distance: 0.7, armed: true }]);
  assert(o2.length === 1, 'E3 空下来的第一帧就触发', `实际 ${o2.length}`);
  assert(o2[0]?.waitSec != null && o2[0].waitSec >= 1.9, 'E4 waitSec 从跨阈值那一刻算（约 2 s）', o2[0]?.waitSec);
  assert(Math.abs(o2[0].waitSec - 2.0) < 0.05, 'E5 waitSec 精确到 2.0 s 左右', o2[0]?.waitSec);

  // 冷却期内被占 → 也该等，而不是吞掉
  const p2 = createProximity();
  feed(p2, [{ now: 0, seen: true, distance: 0.7 }]); // 触发一次
  feed(p2, [{ now: 0.5, seen: true, distance: 1.4 }]); // 解除
  const o3 = feed(p2, [{ now: 0.6, seen: true, distance: 0.7 }]); // 冷却中
  assert(o3.length === 0, 'E6 冷却期不触发');
  const o4 = feed(p2, [{ now: 4.0, seen: true, distance: 0.7 }]);
  assert(o4.length === 1, 'E7 冷却过了再触发', `实际 ${o4.length}`);
}

/* ═════════════ F. 模板：合法、可编译、真的不出声 ═════════════ */
section('F. 三条静默模板');
{
  const kinds = [REFLEX_KIND.TOO_CLOSE, REFLEX_KIND.BACKED_AWAY, REFLEX_KIND.BLOCKED];
  for (const kind of kinds) {
    assert(isSilentKind(kind) === true, `F1 ${kind} 应标记为静默`);
    for (const rnd of [() => 0, () => 0.99]) {
      const { plan, text, silent, label } = reactionPlan({ kind }, 0, rnd);
      assert(text === '', `F2 ${kind} 台词必须是空串`, JSON.stringify(text));
      assert(silent === true, `F3 ${kind} silent 标记为 true`);

      const v = validatePlan(plan);
      assert(v.ok, `F4 ${kind} 校验通过：${v.errors.join('; ')}`);
      /* 只有一条预期的 warning：「text 是空字符串」。这是设计意图，
       * 不是缺陷 —— 空串就是"不出声"的唯一表示法。 */
      assert(v.warnings.length === 1 && /空字符串/.test(v.warnings[0]),
        `F5 ${kind} 只允许"空字符串"那一条 warning`, v.warnings.join('; '));

      const c = compilePlan(v.plan);
      assert(c.warnings.length === 0, `F6 ${kind} 编译零 warning：${c.warnings.join('; ')}`);
      assert(c.gestures.length >= 2, `F7 ${kind} 至少两个动作`, c.gestures.length);
      assert(c.durationMs > 800 && c.durationMs < 2600, `F8 ${kind} 时长在 0.8~2.6 s（短促）`, c.durationMs);
      // 没台词就不该有嘴型轨道（否则她会张嘴不发声）
      assert(c.mouth.length === 0, `F9 ${kind} 不应有嘴型轨道（会张嘴不发声）`, c.mouth.length);
      assert(plan.timeline.every((e) => GESTURE_TOKENS.includes(e.sem)), `F10 ${kind} 动作都在词表里`);
      assert(label && label !== '—', `F11 ${kind} 面板标签不能空`);
    }
  }

  // 三条的动作不能完全一样（否则三种不同的事看起来像同一种）
  const sigs = kinds.map((k) => reactionPlan({ kind: k }, 0, () => 0).plan.timeline.map((e) => e.sem).join(','));
  assert(new Set(sigs).size === 3, 'F12 三条位置反射的动作组合互不相同', sigs.join(' | '));

  // 静默是位置类专属：原来的四条认知反射仍然要出声
  for (const kind of [REFLEX_KIND.UNSURE, REFLEX_KIND.VAGUE, REFLEX_KIND.MISSED_LATE]) {
    const b = reactionPlan({ kind }, 0, () => 0);
    assert(b.text.length > 0, `F13 ${kind} 仍然要出声（那是必须用语言交付的信息）`, JSON.stringify(b.text));
    assert(!b.silent, `F14 ${kind} 不该被标成静默`);
  }
  const rec = reactionPlan({ kind: REFLEX_KIND.RECOGNIZED, sem: 'wave' }, 0, () => 0);
  assert(rec.text.length > 0 && !rec.silent, 'F15 手势回声仍然出声');

  // 面板标签互不相同
  const labels = kinds.map((k) => describeReflex({ kind: k }));
  assert(new Set(labels).size === 3 && labels.every((l) => l !== '—'), 'F16 三条标签互不相同', labels.join(' | '));
}

/* ═════════════ 汇总 ═════════════ */
console.log('');
if (failures.length) {
  console.log(`${RED}${failures.length} 项失败：${RESET}`);
  for (const f of failures) console.log(`  ${RED}✗${RESET} ${f}`);
  console.log(`\n通过 ${pass} 项，失败 ${failures.length} 项`);
  process.exit(1);
}
console.log(`${DIM}通过 ${pass} 项断言${RESET}`);
