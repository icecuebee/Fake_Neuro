/**
 * 绕圈＋定点回归。
 *
 * 这个脚本有两段，测的是两件不同的事，别混在一起看：
 *
 *   【第一段 连续绕圈】测**几何**有没有坏
 *     绕一整圈回到正面，头必须回正。
 *     曾经在这里踩过：`unwrapDeg` 让 phi 每圈累加 360，而它被直接拿去拆颈和头，
 *     于是绕几圈就卡几圈，必须反着绕回来才恢复（commit f4a5350 修的就是这个）。
 *     这一段**不再**记录途中的头角度 —— 那些是过渡态，量它只会得到噪声。
 *
 *   【第二段 定点】测**门控**有没有真的接进行为（S1c）
 *     停在 0 / 90 / 180 / 270 各等收敛，看「意愿 want」与「头颈合计」对不对得上：
 *       看得见（peripheral）→ want 高 → 头转过去
 *       看不见（out_of_fov）→ want ≈ 0 → 头回正
 *     这一段才是 S1c 的验收。第一段只能证明"几何没坏"。
 *
 *   npm run circle:check
 */

import { createServer } from 'vite';
import { chromium } from 'playwright';

const R = 1.6; // 绕行半径（米）
const STEP = 5; // 每帧转几度。取 5 是为了能精确踩到 90 / 180 / 270（4 的倍数踩不到）

const server = await createServer({ server: { port: 5198, strictPort: false }, logLevel: 'warn' });
await server.listen();

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 120000 });
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(800);
// S3 的回想会播一个带 gaze / 动作的计划，那是**另一条通道**。本脚本只验
// 头颈 → 门控 → 意愿这条纯几何链，显式关掉回想，免得绕圈时头被别的计划
// 拨走（实测 270° 会卡在 out_of_fov）。和 m2:shot 关掉头颈测纯几何同理。
await page.evaluate(() => window.__npc.setRecall(false));

console.log('\n═══ 绕圈回归 ═══\n');

/* ── 第一段：连续绕一圈 ── */
console.log('【1】连续绕一圈（只测几何：能不能回正）');
const loop = await page.evaluate(
  ([radius, step]) =>
    new Promise((resolve) => {
      const n = window.__npc;
      let a = 0;
      let maxAbs = 0;

      n.body.teleport(0, radius);
      requestAnimationFrame(function tick() {
        a += step;
        const rad = (a * Math.PI) / 180;
        n.body.teleport(Math.sin(rad) * radius, Math.cos(rad) * radius);
        const s = n.rig.headTurn.state;
        maxAbs = Math.max(maxAbs, Math.abs(s.totalYaw));
        if (a < 360) return requestAnimationFrame(tick);

        // 回到正面，等头颈真的收敛
        const t0 = performance.now();
          requestAnimationFrame(function settle() {
            n.body.teleport(0, radius);
            const st = n.rig.headTurn.state;
            // 需求与输出都要收敛才算完 —— 只看输出会读到"输出先到、需求还在往回走"的瞬间
            const wantOk = Math.abs(n.rig.headWant - n.attention.state.target) < 0.02;
            if ((wantOk && Math.abs(st.totalYaw) < 3 && Math.abs(st.geoYaw) < 3) || performance.now() - t0 > 15000) {
              return resolve({ maxAbs: +maxAbs.toFixed(1), endTotal: st.totalYaw, endGeo: st.geoYaw });
            }
            requestAnimationFrame(settle);
          });
      });
    }),
  [R, STEP],
);
console.log(`  途中最大偏转 ${loop.maxAbs}°　·　回到正面 ${loop.endTotal}°\n`);

/* ── 第二段：定点，等收敛 ── */
console.log('【2】定点：意愿 want 与头颈合计对不对得上（S1c 验收）');
const spots = await page.evaluate(
  (radius) =>
    (async () => {
      const n = window.__npc;
      const at = (deg) =>
        new Promise((resolve) => {
          const rad = (deg * Math.PI) / 180;
          n.body.teleport(Math.sin(rad) * radius, Math.cos(rad) * radius);
          const t0 = performance.now();
          let prevW = null;
          let prevT = null;
          requestAnimationFrame(function tick() {
            const w = n.rig.headWant;
            const s = n.rig.headTurn.state;
            const att = n.attention.state;
            const e = n.perception?.entities?.find((x) => x.id === 'player_1');
            // 判"稳"要三件事同时成立，少一件就会读到过渡值：
            //   1. 意愿已经**追上目标**。只看相邻帧变化量的话，tauDown 的指数尾巴
            //      （0.03 → 0.029）差值 < 0.004 会被误判成收敛，实测读到 3% 而不是 85%。
            //   2. 注意力用的可见性与门控**同一帧**。attention 永远落后门控一帧（设计如此），
            //      在 3 fps 的软渲染下这一帧就是 0.33 s —— 不等齐就会得到
            //      "门控说 out_of_fov、意愿却是 87%"这种自相矛盾的读数。
            //   3. 头颈输出也收敛。
            const stable =
              prevW !== null &&
              Math.abs(w - att.target) < 0.02 &&
              e?.visibility === att.visibility &&
              Math.abs(s.totalYaw - prevT) < 0.3;
            if (stable || performance.now() - t0 > 15000) {
              return resolve({
                deg,
                want: +w.toFixed(2),
                vis: e?.visibility ?? '—',
                seen: e?.seen ?? null,
                total: s.totalYaw,
                geo: s.geoYaw,
              });
            }
            prevW = w;
            prevT = s.totalYaw;
            requestAnimationFrame(tick);
          });
        });

      const out = [];
      // 90 / 270 是正右和正左，正好压在 90° 检测锥的边界上（peripheral）；
      // 150 / 210 才是真正在锥外。只测 180 会误以为"只有正后方看不见"。
      for (const d of [0, 90, 150, 180, 210, 270, 0]) out.push(await at(d));
      return out;
    })(),
  R,
);

console.table(
  spots.map((s) => ({
    位置: `${s.deg}°`,
    门控: s.vis,
    看见: s.seen,
    意愿: `${Math.round(s.want * 100)}%`,
    需求方位: `${s.geo}°`,
    头颈合计: `${s.total}°`,
  })),
);

/* ── 断言 ── */
const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

// 第一段
check(loop.maxAbs >= 40, `绕行途中头颈应到过 45°，实测最大 ${loop.maxAbs}°（门控没接错的话，两侧看得见时就该到顶）`);
check(
  Math.abs(loop.endTotal) < 4,
  `绕一圈回到正面后头必须回正，实测 ${loop.endTotal}°（历史 bug：卡在 ±45°，必须反着绕才恢复）`,
);

// 第二段
const at = (d) => spots.find((s) => s.deg === d);
const front = spots[0];

check(front.vis === 'clear', `正前方应 clear，实际 ${front.vis}`);
check(Math.abs(front.total) < 4, `正前方不用转头，实际 ${front.total}°`);

// 两侧：看得见 → 转
const right = at(90);
check(right.vis === 'peripheral', `90°（正右）应 peripheral，实际 ${right.vis}`);
check(right.want > 0.7, `90° 看得见，意愿应 >0.7，实际 ${right.want}`);
check(Math.abs(right.total) >= 35, `90° 应转过去（≥35°），实际 ${right.total}°`);

const left = at(270);
check(left.vis === 'peripheral', `270°（正左）应 peripheral，实际 ${left.vis}`);
check(left.want > 0.7, `270° 看得见，意愿应 >0.7，实际 ${left.want}`);
check(left.total <= -35, `270° 应朝另一侧转（≤−35°），实际 ${left.total}°`);

// 背后半圆：看不见 → 回正。150 / 180 / 210 三点都要成立，
// 只测 180 的话"只有正后那一瞬间不转"也能通过
for (const d of [150, 180, 210]) {
  const s = at(d);
  check(s.vis === 'out_of_fov', `${d}° 应 out_of_fov，实际 ${s.vis}`);
  check(s.want < 0.1, `${d}° 看不见，意愿应 ≈0，实际 ${s.want}`);
  check(
    Math.abs(s.total) < 6,
    `${d}° 头必须回正，实际 ${s.total}° —— 这就是 S1c：看不见就不转`,
  );
}

const last = spots[spots.length - 1];
check(Math.abs(last.total) < 4, `走完一圈再回正面，头应回正，实际 ${last.total}°`);

/* ── 听觉：看不见也要能听见 ── */
const shout = await page.evaluate(
  (radius) =>
    new Promise((resolve) => {
      const n = window.__npc;
      const settle = (cb, expectTarget = null) => {
        const t0 = performance.now();
        let pw = null;
        let pt = null;
        const tick = () => {
          const s = n.rig.headTurn.state;
          const w = n.rig.headWant;
          const att = n.attention.state;
          const e = n.perception?.entities?.find((x) => x.id === 'player_1');
          // 同 spots 的 at()：追上目标 + 同一帧的可见性，别被 tauDown 的平尾巴骗了。
          // expectTarget 用来钉住"喊话前"和"喊话后"两段不同的稳态 ——
          // 不给它的话，markSpeaking 还没进门的那个 tick 就已经"稳定"了，
          // 两次 settle 都读到喊话前的 2%。
          const wantOk = Math.abs(w - att.target) < 0.02 &&
            (expectTarget === null || Math.abs(att.target - expectTarget) < 0.05) &&
            e?.visibility === att.visibility;
          const stable = pw !== null && wantOk && Math.abs(s.totalYaw - pt) < 0.3;
          if (stable || performance.now() - t0 > 15000) return cb({ total: s.totalYaw, want: +w.toFixed(2) });
          pw = w;
          pt = s.totalYaw;
          requestAnimationFrame(tick);
        };
        tick();
      };

      n.body.teleport(0, -radius);
      settle((before) => {
        // 说话状态给足时间：软渲染下一轮 settle 可能要 2–3 秒
        n.body.markSpeaking(6);
        // 0.6 = heardWant。钉住它，等门控真的把 heard 送进来
        settle((after) => resolve({ before, after }), 0.6);
      }, 0);
    }),
  R,
);
console.log(
  `\n听觉（背后喊一声）：喊之前 意愿 ${Math.round(shout.before.want * 100)}% 头 ${shout.before.total}°` +
    `　→　喊之后 意愿 ${Math.round(shout.after.want * 100)}% 头 ${shout.after.total}°`,
);
check(shout.before.want < 0.1, `喊之前站在背后，意愿应 ≈0，实际 ${shout.before.want}`);
check(
  shout.after.want > 0.4,
  `喊一声之后意愿应抬起来（听觉穿透视野），实际 ${shout.after.want} —— 否则听到声音也不回头`,
);
check(
  Math.abs(shout.after.total) >= 20,
  `背后喊一声她应偏过头去（≥20°），实际 ${shout.after.total}°`,
);

/* ── 反证：关掉门控，同样站在背后她就会转 ── */
const proof = await page.evaluate(
  (radius) =>
    new Promise((resolve) => {
      const n = window.__npc;
      n.setAttentionGate(false);
      n.body.teleport(0, -radius);
      const t0 = performance.now();
      requestAnimationFrame(function tick() {
        const s = n.rig.headTurn.state;
        if (Math.abs(s.totalYaw) > 40 || performance.now() - t0 > 12000) {
          const out = { total: s.totalYaw, want: n.rig.headWant, gate: n.attentionGateOn };
          n.setAttentionGate(true);
          return resolve(out);
        }
        requestAnimationFrame(tick);
      });
    }),
  R,
);
console.log(
  `\n反证（正后方 + 关门控）：头颈 ${proof.total}°（应当到 45°，说明那 0° 确实是门控决定的，不是头颈不会转）`,
);
check(Math.abs(proof.total) > 40, `关掉门控后应在背后转满 45°，实际 ${proof.total}° —— 否则说明回正是别的原因造成的`);

console.log(errors.length ? `\n页面报错 ${errors.length} 条：\n  ${errors.slice(0, 3).join('\n  ')}` : '\n页面无报错');

if (failures.length) {
  console.log(`\n✗ ${failures.length} 项不通过：\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
} else {
  console.log('\n✓ 绕圈与门控回归通过');
}

await browser.close();
await server.close();
