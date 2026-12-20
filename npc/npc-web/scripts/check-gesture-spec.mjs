/**
 * ② 几何规格断言：动作在**世界坐标**里是不是朝它名字说的方向去了
 *
 * 跑：npm run spec:check
 *
 * 为什么不用参数自证：
 *   `gestures.js` 里写着 tilt_left = head roll −14°，如果断言也读这张表，
 *   那只是"数据等于数据"。真正的问题（符号写反、骨头写错、通道串了）
 *   恰恰是表本身错了。所以这里量的是**动完之后世界坐标怎么变**。
 *
 * 两个量，分工明确：
 *   · 旋转类（点头/摇头/偏头/倾身）→ 骨骼相对静息的**世界旋转增量**，
 *     投影到角色自身的 right / up / forward 三轴。绕轴旋转不会移动骨头原点，
 *     所以不能用"骨头跑哪去了"来判（第一版就是这么把 shake 判成 0 的）。
 *   · 位移类（抬手/摊手/挠头/合掌）→ 关键点的世界坐标位移与落点距离。
 *
 * 已知缺陷单独记（`known`），不混进红绿统计 —— `thumbs_up` 渲成"手放胸前"
 * 是 03-使用手册写明的老问题，这里用"手不该贴在胸口 + 拇指尖朝上"钉住。
 */

import { graphicsArgs } from './graphics-args.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '../../research/amp-check/姿态规格.md');
const PORT = 5189;

let pass = 0;
let fail = 0;
let known = 0;
const failures = [];

function check(ok, token, msg, detail) {
  // 已知项单独计数：它既不算通过，也不算失败
  if (SPEC[token]?.known) {
    known++;
    if (!ok) failures.push({ token, msg, detail, known: true });
    return;
  }
  if (ok) {
    pass++;
    return;
  }
  fail++;
  failures.push({ token, msg, detail, known: false });
}

/**
 * 期望表。方向词来自 token 的中文名，与 `gestures.js` 顶部的约定对齐：
 *   +pitch = 抬头/后仰，−pitch = 低头/前倾
 *   +yaw   = 转向角色自己的左边
 *   +roll  = 向角色自己的右边歪
 *
 * rot: 断言某根骨的**世界旋转增量**（度，绕角色自身轴）
 * dir: 断言关键点的世界位移（米，投影到角色自身轴）
 */
const SPEC = {
  nod: { rot: ['head', 'pitch', '<', -8], why: '低头 → 头部 pitch 为负' },
  shake: { rotBoth: ['head', 'yaw', 6], why: '摇头 → yaw 在正负两侧都出现' },
  tilt_left: { rot: ['head', 'roll', '<', -8], why: '向左歪 → roll 为负' },
  tilt_right: { rot: ['head', 'roll', '>', 8], why: '向右歪 → roll 为正' },
  look_up: { rot: ['head', 'pitch', '>', 6], why: '抬头 → pitch 为正' },
  look_down: { rot: ['head', 'pitch', '<', -6], why: '低头 → pitch 为负' },
  look_away: { rot: ['head', 'yaw', '>', 10], why: '移开视线 → yaw 明显偏离' },

  lean_forward: { rot: ['spine', 'pitch', '<', -4], why: '前倾 → spine pitch 为负' },
  lean_back: { rot: ['spine', 'pitch', '>', 5], why: '后仰 → spine pitch 为正' },
  lean_left: { rot: ['spine', 'roll', '<', -4], why: '左倾 → spine roll 为负' },
  lean_right: { rot: ['spine', 'roll', '>', 4], why: '右倾 → spine roll 为正' },

  // 耸肩：肩骨自转不会移动原点，看大臂根（肩骨的子节点）有没有抬高
  shrug: { lift: ['leftUpperArm', 'rightUpperArm', 0.008], why: '耸肩 → 两侧大臂根抬高' },

  wave: {
    hand: ['rightHand', 'up', 0.08, '挥手 → 右手抬到肩以上'],
    travel: 0.05,
    why: '挥手 → 手在动（相邻采样点的累计位移）',
  },
  wave_left: { hand: ['leftHand', 'up', 0.08, '左手挥手 → 左手抬到肩以上'] },
  raise_hand: { hand: ['rightHand', 'up', 0.15, '举手 → 右手明显高过肩'] },
  point_forward: { hand: ['rightHand', 'forward', 0.10, '指向前方 → 右手伸到身前'] },
  palm_up: {
    hand: ['rightHand', 'forward', 0.06, '摊手 → 手在身前'],
    between: ['rightHand', 'hips', 'chest'],
    why: '摊手 → 手的高度落在腰与胸之间',
  },
  hand_chest: { near: ['rightHand', 'chest', 0.30, '放胸口 → 右手靠近胸口'] },
  scratch_head: { near: ['rightHand', 'head', 0.32, '挠头 → 右手靠近头'] },
  hands_clasp: { pair: ['leftHand', 'rightHand', 0.22, '合掌 → 两手靠近'] },
  thumbs_up: {
    near: ['rightHand', 'chest', 0.22, '竖拇指 → 手不该贴在胸口'],
    thumb: 0.03,
    known: 'thumbs_up 渲成「张开的手横在体侧」，不是握拳竖拇指；指骨姿态不在关节几何的判定范围',
  },
};

/** 页面内：关键点世界坐标 + 关键骨世界四元数 */
const LANDMARKS = `(() => {
  const vrm = window.__npc.vrm;
  const h = vrm.humanoid;
  const pick = (names) => { for (const n of names) { const b = h.getNormalizedBoneNode(n); if (b) return b; } return null; };
  const nodes = {
    head: pick(['head']), neck: pick(['neck']), chest: pick(['chest', 'upperChest']),
    spine: pick(['spine']), hips: pick(['hips']),
    leftShoulder: pick(['leftShoulder']), rightShoulder: pick(['rightShoulder']),
    leftUpperArm: pick(['leftUpperArm']), rightUpperArm: pick(['rightUpperArm']),
    leftHand: pick(['leftHand']), rightHand: pick(['rightHand']),
    thumbDistal: pick(['rightThumbDistal', 'rightThumbProximal', 'rightThumbMetacarpal']),
  };
  const pts = {}, quats = {};
  for (const [k, n] of Object.entries(nodes)) {
    if (!n) { pts[k] = null; continue; }
    const v = n.position.clone();
    n.getWorldPosition(v);
    pts[k] = [v.x, v.y, v.z];
    quats[k] = n.getWorldQuaternion(n.quaternion.clone()).toArray();
  }
  if (nodes.head) {
    const t = nodes.head.position.clone().set(0, 0.12, 0);
    nodes.head.localToWorld(t);
    pts.headTip = [t.x, t.y, t.z];
  }
  if (nodes.thumbDistal) {
    const t = nodes.thumbDistal.position.clone().set(0, 0.035, 0);
    nodes.thumbDistal.localToWorld(t);
    pts.thumbTip = [t.x, t.y, t.z];
    pts.thumbWrist = pts.rightHand;
  }
  const f = window.__npc.rig.frame;
  return { pts, quats, axes: { right: f.right.toArray(), up: f.up.toArray(), forward: f.forward.toArray() } };
})()`;

function planOf(token, G) {
  return {
    turn_id: 0,
    intent: `spec · ${token}`,
    self_check: { want_to_convey: ['规格'] },
    utterance: { text: '……', prosody: { rate: 1, pitch_shift: 0, volume: 0.95 } },
    timeline: [{ t0: 0, dur: G.dur ?? 1, ch: G.ch, sem: token }],
    gaze: [{ t0: 0, dur: 2, target: 'player' }],
    expression: [{ t0: 0, dur: 2, emotion: 'neutral', intensity: 0 }],
  };
}

/* ── 四元数（Node 侧，避免把 three 拖进来） ── */
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dist = (a, b) => Math.hypot(...sub(a, b));

/** 语义轴 → 角色轴：pitch 绕右轴、yaw 绕上轴、roll 绕前轴 */
const AXIS_OF = { pitch: 'right', yaw: 'up', roll: 'forward' };

/** 相对静息的旋转，投影到三根角色轴，返回带符号角度（度），键是 pitch/yaw/roll */
function rotOf(qNow, qRest, axes) {
  if (!qNow || !qRest) return null;
  const dq = qmul(qNow, qinv(qRest));
  const w = Math.max(-1, Math.min(1, dq[3]));
  const ang = 2 * Math.acos(w);
  const s = Math.sqrt(Math.max(1e-12, 1 - w * w));
  if (ang < 1e-6) return { pitch: 0, yaw: 0, roll: 0 };
  const axis = [dq[0] / s, dq[1] / s, dq[2] / s];
  const v = axis.map((c) => (c * ang * 180) / Math.PI);
  return { pitch: dot(v, axes.right), yaw: dot(v, axes.up), roll: dot(v, axes.forward) };
}

async function main() {
  const { GESTURES } = await import('../src/compile/gestures.js');

  const server = await createServer({
    server: { port: PORT, strictPort: false, open: false },
    logLevel: 'warn',
  });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0];
  const browser = await chromium.launch({
    args: [...graphicsArgs],
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 620 } });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__npc && window.__npc.rig, { timeout: 120_000 });
  await page.evaluate(() => {
    document.getElementById('tts-toggle')?.click();
    window.__npc.setIdle(false);
    window.__npc.rig.setHeadTurn(false);
    window.__npc.setAttentionGate(false);
    window.__npc.setHuman(false);
  });
  await page.waitForTimeout(800);

  const reset = async () => {
    await page.evaluate(() => {
      window.__npc.player.stop();
      window.__npc.rig.reset();
      window.__npc.vrm.springBoneManager?.reset();
    });
    await page.waitForTimeout(240);
  };

  await reset();
  await page.waitForTimeout(800);
  await page.evaluate(`window.readSpecPose = () => ${LANDMARKS}; void 0`);
  const base = await page.evaluate(LANDMARKS);

  const rows = [];
  for (const token of Object.keys(SPEC)) {
    const G = GESTURES[token];
    if (!G) continue;
    const spec = SPEC[token];
    await reset();
    // 在页面内逐帧读骨骼，避免 Node 与浏览器来回通信时错过短动作的峰值。
    // 只有相邻位移需要固定间隔，仍按原来的四个相位计算。
    const { samples, spaced } = await page.evaluate(async ({ plan, duration }) => {
      const n = window.__npc;
      const start = performance.now();
      const samples = [], spaced = [];
      const phases = [0.25, 0.45, 0.65, 0.85];
      n.playPlan(plan);
      do {
        await new Promise(requestAnimationFrame);
        if (performance.now() - start > 12000) throw new Error('动作采样超时');
        const frame = window.readSpecPose();
        samples.push(frame);
        while (phases.length && n.player.elapsedMs >= phases[0] * duration) {
          spaced.push(frame);
          phases.shift();
        }
      } while (n.player.elapsedMs < duration);
      n.player.stop();
      return { samples, spaced };
    }, { plan: planOf(token, G), duration: (G.dur ?? 1) * 1000 });

    const ax = base.axes;
    const row = { token, note: '', ok: true };
    const failIf = (ok) => {
      if (!ok) row.ok = false;
    };

    /* 旋转类 */
    if (spec.rot) {
      const [bone, axis, op, thr] = spec.rot;
      const vals = samples.map((s) => rotOf(s.quats[bone], base.quats[bone], ax)?.[axis] ?? 0);
      const best = op === '>' ? Math.max(...vals) : Math.min(...vals);
      const ok = op === '>' ? best > thr : best < thr;
      row.note += `${bone}.${axis}${op}${thr}=${best.toFixed(1)}° `;
      check(ok, token, `${token}: ${spec.why}`, `${bone}.${axis} 极值 ${best.toFixed(1)}°（阈值 ${op}${thr}）`);
      failIf(ok);
    }

    if (spec.rotBoth) {
      const [bone, axis, thr] = spec.rotBoth;
      const vals = samples.map((s) => rotOf(s.quats[bone], base.quats[bone], ax)?.[axis] ?? 0);
      const mx = Math.max(...vals);
      const mn = Math.min(...vals);
      const ok = mx > thr && mn < -thr;
      row.note += `${bone}.${axis}∈[${mn.toFixed(1)},${mx.toFixed(1)}]° `;
      check(ok, token, `${token}: ${spec.why}`, `范围 [${mn.toFixed(1)}, ${mx.toFixed(1)}]°`);
      failIf(ok);
    }

    /* 位移类 */
    if (spec.hand) {
      const [pt, axis, thr, why] = spec.hand;
      const vals = samples.map((s) =>
        base.pts[pt] && s.pts[pt] ? dot(sub(s.pts[pt], base.pts[pt]), ax[axis]) : 0,
      );
      const best = Math.max(...vals);
      const ok = best > thr;
      row.note += `${pt}.${axis}↑${best.toFixed(3)} `;
      check(ok, token, `${token}: ${why}`, `${pt} 沿 ${axis} ${best.toFixed(3)} m（阈值 ${thr}）`);
      failIf(ok);
    }

    if (spec.travel !== undefined) {
      let best = 0;
      for (let i = 1; i < spaced.length; i++) {
        if (!spaced[i].pts[spec.hand[0]] || !spaced[i - 1].pts[spec.hand[0]]) continue;
        best = Math.max(best, dist(spaced[i].pts[spec.hand[0]], spaced[i - 1].pts[spec.hand[0]]));
      }
      const ok = best > spec.travel;
      row.note += `步移${best.toFixed(3)} `;
      check(ok, token, `${token}: ${spec.why}`, `相邻采样最大位移 ${best.toFixed(3)} m`);
      failIf(ok);
    }

    if (spec.lift) {
      const [a, b, thr] = spec.lift;
      const up = (pt) =>
        Math.max(
          ...samples.map((s) =>
            base.pts[pt] && s.pts[pt] ? dot(sub(s.pts[pt], base.pts[pt]), ax.up) : 0,
          ),
        );
      const la = up(a);
      const lb = up(b);
      const ok = la > thr && lb > thr;
      row.note += `↑${a}=${la.toFixed(3)}/${b}=${lb.toFixed(3)} `;
      check(ok, token, `${token}: ${spec.why}`, `${a} ${la.toFixed(3)} / ${b} ${lb.toFixed(3)} m`);
      failIf(ok);
    }

    if (spec.between) {
      const [pt, lo, hi] = spec.between;
      const best = samples
        .map((s) => {
          if (!s.pts[pt] || !s.pts[lo] || !s.pts[hi]) return 0;
          const h = dot(sub(s.pts[pt], s.pts[lo]), ax.up);
          const span = dot(sub(s.pts[hi], s.pts[lo]), ax.up);
          return span ? h / span : 0;
        })
        .sort((x, y) => Math.abs(x - 0.5) - Math.abs(y - 0.5))[0];
      const ok = best > 0.2 && best < 1.15;
      row.note += `手高比${best.toFixed(2)} `;
      check(ok, token, `${token}: ${spec.why ?? '手的高度'}`, `相对腰→胸 ${best.toFixed(2)}`);
      failIf(ok);
    }

    if (spec.near) {
      const [a, b, thr, why] = spec.near;
      const best = Math.min(
        ...samples.map((s) => (s.pts[a] && s.pts[b] ? dist(s.pts[a], s.pts[b]) : 99)),
      );
      // thumbs_up 用的是"不该太近"，其余是"应该很近"
      const ok = token === 'thumbs_up' ? best > thr : best < thr;
      row.note += `d(${a},${b})=${best.toFixed(3)} `;
      check(ok, token, `${token}: ${why}`, `最近 ${best.toFixed(3)} m（阈值 ${thr}）`);
      failIf(ok);
    }

    if (spec.pair) {
      const [a, b, thr, why] = spec.pair;
      const best = Math.min(
        ...samples.map((s) => (s.pts[a] && s.pts[b] ? dist(s.pts[a], s.pts[b]) : 99)),
      );
      const ok = best < thr;
      row.note += `d(L,R)=${best.toFixed(3)} `;
      check(ok, token, `${token}: ${why}`, `最近 ${best.toFixed(3)} m（阈值 ${thr}）`);
      failIf(ok);
    }

    if (spec.thumb !== undefined) {
      const best = Math.max(
        ...samples.map((s) =>
          s.pts.thumbTip && s.pts.thumbWrist
            ? dot(sub(s.pts.thumbTip, s.pts.thumbWrist), ax.up)
            : -99,
        ),
      );
      const ok = best > spec.thumb;
      row.note += `拇指↑${best.toFixed(3)} `;
      check(ok, token, 'thumbs_up: 拇指尖应高于手腕', `拇指尖相对手腕 ${best.toFixed(3)} m`);
      failIf(ok);
    }

    rows.push(row);
    const mark = spec.known ? (row.ok ? '·' : '!') : row.ok ? '✓' : '✗';
    console.log(`  ${mark} ${token.padEnd(15)} ${row.note}`);
  }

  console.log('\n=== 判定 ===');
  console.log(`  通过 ${pass} ｜ 失败 ${fail} ｜ 已知项 ${known}`);
  for (const f of failures) console.log(`  ${f.known ? '!' : '✗'} ${f.msg} — ${f.detail}`);

  const md = [
    '# 动作几何规格（世界坐标）',
    '',
    `> 生成于 ${new Date().toISOString()}`,
    '> 旋转类：骨骼相对静息的**世界旋转增量**投影到角色自身 right/up/forward。',
    '> 位移类：关键点世界位移与落点距离。方向词来自 token 名字，不读 `gestures.js` 参数。',
    '',
    '| token | 测量 | 结果 |',
    '|---|---|---|',
    ...rows.map((r) => {
      const s = SPEC[r.token];
      const verdict = s.known
        ? r.ok
          ? '已知项（几何通过，语义未验）'
          : '**已知缺陷**'
        : r.ok
          ? '✓'
          : '**✗**';
      return `| \`${r.token}\` | ${r.note.trim()} | ${verdict} |`;
    }),
    '',
    `通过 ${pass} ｜ 失败 ${fail} ｜ 已知项 ${known}`,
    '',
  ];
  if (failures.length) {
    md.push('## 未通过', '');
    for (const f of failures) md.push(`- ${f.known ? '（已知）' : ''} **${f.msg}** — ${f.detail}`);
    md.push('');
  }
  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, md.join('\n'));

  await browser.close();
  await server.close();
  console.log(`\n报告 ${OUT}`);
  if (fail) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
