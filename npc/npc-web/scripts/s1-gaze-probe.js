/**
 * S1 实测：她到底是转头了，还是只转了眼球。
 *
 * 为什么要单独量，而不只是截图：
 *   ① three-vrm 的 lookAt applier 只写 eye 骨，头不会动；
 *   ② 截图上"她好像在看这边"可能只是眼球被夹到了极限；
 *   ③ **转向反方向也会显示"头转了 45°"** —— 所以这里量的是
 *      «她的脸现在朝着哪个方位»（带符号），不是"转角大小"。
 *
 * 输出三列必须同时对得上，缺一列就会误判：
 *   目标方位  —— 玩家在她哪一侧（几何角，+ = 她的右手边）
 *   头朝向    —— 脸实际朝哪个方位（基线为正前方）
 *   眼转      —— 眼球相对**头部**转了多少（不是相对世界，否则会被头带着走）
 *
 * 2026-11-25 S1b：头颈已接上。期望是"目标 ≤55° 时头朝向追平目标，
 * 超过 55° 停在 45°，且绝不随着目标继续增长"。
 *
 *   npm run s1:probe
 */

import path from 'node:path';
import fs from 'node:fs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
// 纯函数模块不依赖 three，可以对它做端到端对账：
// 「模块算出来的角度」必须等于「骨头上实际发生的角度」，否则中间某一层接错了。
import { splitHeadTurn, boneYawFromGeometric } from '../src/play/headTurn.js';

const OUT = path.resolve('shots');
fs.mkdirSync(OUT, { recursive: true });

const server = await createServer({ server: { port: 5197, strictPort: false }, logLevel: 'warn' });
await server.listen();
const url = server.resolvedUrls?.local?.[0];

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });

const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 120000 });

// 关掉浏览器语音：headless 下 speechSynthesis 有怪行为，且与本次无关
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(1500);

const failures = [];
function check(cond, msg) {
  if (!cond) failures.push(msg);
}

/* 在页面里装采样器。四元数不能跨进程传（会被序列化成 {_x,_y,...}），
   所以一律在页面内算成数字再返回。 */
await page.evaluate(() => {
  const n = window.__npc;
  const h = n.vrm.humanoid;
  const Q = n.vrm.scene.quaternion.constructor;
  const V = n.vrm.scene.position.constructor;
  const D2R = Math.PI / 180;

  const node = (name) => h.getNormalizedBoneNode(name);
  const headBone = node('head');
  const neckBone = node('neck');
  const eyeBone = node('leftEye');

  const qOf = (b) => (b ? b.getWorldQuaternion(new Q()) : null);
  const qLocal = (b) => (b ? b.quaternion.clone() : null);
  const ang = (a, b) => {
    if (!a || !b) return null;
    const d = Math.min(1, Math.abs(a.dot(b)));
    return +((2 * Math.acos(d) * 180) / Math.PI).toFixed(1);
  };

  window.__s1 = {
    base: null,

    /** 取当前状态快照（不含基线比较） */
    sample() {
      const hp = headBone ? headBone.getWorldPosition(new V()) : new V();
      const fwd = n.rig.frame.forward;
      const right = n.rig.frame.right;
      const bp = n.body.pos;
      const bh = n.body.height;
      const e = n.perception.entities.find((x) => x.id === 'player_1');

      // 目标方位：从**头部**指向玩家脸部（与 rig 内部同一套算法）
      const dx = bp.x - hp.x;
      const dy = bh * 0.85 - hp.y;
      const dz = bp.z - hp.z;
      const f = dx * fwd.x + dz * fwd.z;
      const r = dx * right.x + dz * right.z;
      const targetYaw = +((Math.atan2(r, f) * 180) / Math.PI).toFixed(1);
      const targetPitch = +((Math.atan2(dy, Math.hypot(r, f)) * 180) / Math.PI).toFixed(1);

      return {
        vis: e?.visibility ?? '—',
        seen: e?.seen ?? null,
        dist: e ? +e.distance.toFixed(2) : null,
        targetYaw,
        targetPitch,
        // S1c：门控给的意愿。期望的头朝向 = 目标 × want，不乘它就对不上账
        want: n.rig.headWant,
        qHead: qOf(headBone)?.toArray() ?? null,
        qNeckLocal: qLocal(neckBone)?.toArray() ?? null,
        qEyeLocal: qLocal(eyeBone)?.toArray() ?? null,
        state: n.rig.headTurn?.state ?? null,
      };
    },

    setBase() {
      this.base = this.sample();
      return { vis: this.base.vis, targetYaw: this.base.targetYaw };
    },

    /**
     * 相对基线的偏转。头/眼分开算：
     *   头朝向 —— 基线朝向经 delta 旋转后的**世界方向**，投影到身体系取带符号角
     *   眼转   —— 眼骨相对父骨（head）的**局部**旋转增量，不会被头带着走
     */
    diff(s) {
      const b = this.base;
      const out = { headYaw: null, headPitch: null, neck: null, eye: null };

      if (b.qHead && s.qHead) {
        const dq = new Q().fromArray(s.qHead).multiply(new Q().fromArray(b.qHead).invert());
        const f = n.rig.frame.forward.clone().applyQuaternion(dq).normalize();
        const fwd = n.rig.frame.forward;
        const right = n.rig.frame.right;
        out.headYaw = +((Math.atan2(f.dot(right), f.dot(fwd)) * 180) / Math.PI).toFixed(1);
        out.headPitch = +((Math.atan2(f.y, Math.hypot(f.dot(right), f.dot(fwd))) * 180) / Math.PI).toFixed(1);
      }

      out.neck = ang(
        b.qNeckLocal && new Q().fromArray(b.qNeckLocal),
        s.qNeckLocal && new Q().fromArray(s.qNeckLocal),
      );
      out.eye = ang(
        b.qEyeLocal && new Q().fromArray(b.qEyeLocal),
        s.qEyeLocal && new Q().fromArray(s.qEyeLocal),
      );
      return out;
    },

    setHeadTurn(on) {
      return n.rig.setHeadTurn(on);
    },
  };
});

/** 等门控真的跑过几帧（固定等时间在软渲染下会读到旧数据） */
async function waitTick(n = 2) {
  const t0 = await page.evaluate(() => window.__npc.perception.tick);
  await page.waitForFunction((t) => window.__npc.perception.tick >= t, t0 + n, { timeout: 20000 });
}

async function place(x, z) {
  await page.evaluate(([px, pz]) => window.__npc.body.teleport(px, pz), [x, z]);
  await waitTick(3);
  // S1c 之后目标角不再等于玩家方位，而是 方位 × 意愿。
  // 意愿自己也有 0.6s 的下降常数，必须等它稳下来，否则量到的是过渡态。
  await settleWant();
  const aim = await page.evaluate(() => {
    const s = window.__s1.sample();
    return { yaw: s.targetYaw, want: s.want };
  });
  await settleTo(aim.yaw * (aim.want > 0 ? aim.want : 0));
  await waitTick(1);
}

/**
 * 等意愿收敛。
 *
 * 判据不能用「相邻两帧差值 < 0.004」：tauDown 的指数尾巴非常平
 * （0.03 → 0.029），会被误判成收敛，读到的是**衰减途中的 6%**而不是
 * 它即将稳定到的 0。表现是正后方那一行残差 5~8°、眼还封顶在 11.1°，
 * 于是「残差 ≈ 眼转」这条断言偶发挂掉（同一份代码两次跑数值还不一样）。
 *
 * 真正的收敛是「意愿追上目标」；另外 attention 故意落后门控一帧，
 * 3fps 下就是 0.33s，所以还要等两者读的是同一帧可见性。
 * 这个判据和 circle:check 用的是同一套。
 */
async function settleWant(maxMs = 16000) {
  return page.evaluate(
    (budget) =>
      new Promise((resolve) => {
        const t0 = performance.now();
        let stable = 0;
        const tick = () => {
          const n = window.__npc;
          const w = n.rig.headWant;
          const st = n.attention.state;
          const e = n.perception?.entities?.find((x) => x.id === 'player_1');
          const atTarget = Math.abs(w - st.target) < 0.02;
          const sameFrame = e?.visibility === st.visibility;
          if (atTarget && sameFrame) stable += 1;
          else stable = 0;
          if (stable >= 3 || performance.now() - t0 > budget) return resolve(w);
          requestAnimationFrame(tick);
        };
        tick();
      }),
    maxMs,
  );
}

/**
 * 等头颈真的到目标角，而不是固定等一段时间。
 *
 * 为什么这个非做不可：软渲染只有 6–9 fps，而主循环把 dt 夹在 0.05，
 * 于是 1 秒真实时间只推进约 0.35 秒仿真。固定等 1 秒会量到"正在路上"的中间值 ——
 * 第一版就是这么把「她正从 +45° 转向 −45°、刚好路过 0°」误判成「转反了」的。
 *
 * 为什么这段循环必须**写在页面里**：从外面每 200ms 轮询一次，
 * 而一帧就要 167ms，两次读数经常落在同一帧上，Δ=0 会被当成"已收敛"→ 立刻返回。
 * 用 rAF 递归则每帧只判一次，读的就是当帧的值。
 */
async function settleTo(targetYaw, maxMs = 25000) {
  return page.evaluate(
    ([target, budget]) =>
      new Promise((resolve) => {
        const rest = () => window.__npc.rig.headTurn.state;
        const t0 = performance.now();
        const near = (s) => {
          const d = ((((s.geoYaw - target) % 360) + 540) % 360) - 180;
          return Math.abs(d) < 1.5;
        };
        const tick = () => {
          const s = rest();
          if (near(s) || performance.now() - t0 > budget) return resolve(s);
          requestAnimationFrame(tick);
        };
        tick();
      }),
    [targetYaw, maxMs],
  );
}

console.log('\n═══ S1 实测：她看的是人，还是镜头 ═══\n');

/* 先报行程与开关。放在最前面：如果 EyeRange ok=false 或头颈被关掉，
   后面所有"头没动"的结论都会指向错误的方向。 */
/** 眼转上界：眼骨行程(10°) + idle 呼吸微摆 / saccade 的余量。换模型/调行程时自动跟着走 */
let eyeCapDeg = 16;
{
  const info = await page.evaluate(() => {
    const n = window.__npc;
    const r = n.rig.eyeRange;
    return {
      eyeOk: r?.ok ?? false,
      eyeBefore: r?.before?.scale?.hIn ?? null,
      eyeAfter: r?.after?.scale?.hIn ?? null,
      inBefore: r?.before?.inputMax?.hIn ?? null,
      inAfter: r?.after?.inputMax?.hIn ?? null,
      headTurnOn: n.rig.headTurnOn,
      maxYaw: n.rig.headTurn?.state?.maxYaw ?? null,
    };
  });
  // 行程与饱和角必须一起报：只报行程会让人以为"增益没变"，而增益才是
  // "小角度看不看得见侧视"的决定因素（10/90 = 1/9，10/10 = 1:1）。
  console.log(
    `眼骨行程：水平 ${info.eyeBefore?.toFixed?.(0) ?? '—'}° → ${info.eyeAfter?.toFixed?.(0) ?? '—'}°，` +
      `饱和角 ${info.inBefore?.toFixed?.(0) ?? '—'}° → ${info.inAfter?.toFixed?.(0) ?? '—'}°` +
      `（增益 ${info.inAfter ? (info.eyeAfter / info.inAfter).toFixed(2) : '—'}:1）` +
      `${info.eyeOk ? '' : '  ✗ 未生效'}`,
  );
  console.log(`头颈跟踪：${info.headTurnOn ? '开' : '关'}，水平总行程 ${info.maxYaw ?? '—'}°`);
  // r.eye 量的是眼骨相对 head 的局部增量，除 lookAt 的 10° 行程外还会叠上
  // idle 呼吸微摆与 saccade（实测看不见那档稳定在 14.5° 左右）。
  // 旧判据硬写 <=12° 是 ±10° 时代留下的，会稳定误报；这里按真实行程 + 6° 余量算。
  if (Number.isFinite(info.eyeAfter)) eyeCapDeg = info.eyeAfter + 6;
}

// 基线：正前方。此时"看人"与"看镜头"几乎重合，当作零点
await place(0, 1.6);
const b0 = await page.evaluate(() => window.__s1.setBase());
console.log(`\n基线：正前 1.6m，visibility=${b0.vis}，目标方位 ${b0.targetYaw}°`);
await page.screenshot({ path: path.join(OUT, 's1-1-front.png') });

const cases = [
  { label: '右侧 33°', x: -0.75, z: 1.15, shot: 's1-2-glance.png' },
  { label: '右侧 68°', x: -1.5, z: 0.6, shot: 's1-3-side.png' },
  { label: '左侧 89°', x: 2.2, z: 0.05, shot: 's1-4-side2.png' },
  { label: '正后方', x: 0, z: -1.6, shot: 's1-5-behind.png' },
];

const rows = [];
for (const c of cases) {
  await place(c.x, c.z);
  const r = await page.evaluate(() => {
    const s = window.__s1;
    const cur = s.sample();
    return { ...s.diff(cur), vis: cur.vis, targetYaw: cur.targetYaw, targetPitch: cur.targetPitch, want: cur.want, state: cur.state };
  });

  // 期望值由**模块自己**算，再和骨头上实际发生的角度对账。
  // 这一步才真正验证了 "main.js → rig → headTurn" 整条链没接错，
  // 而不是只验证模块在 node 里自洽。
  //
  // S1c 之后必须乘 want：目标是「玩家方位 × 意愿」。
  // 不乘就会把「她按门控决定不转」误判成「头颈算错了」—— 这两种失败长得一模一样。
  const w = r.want > 0 ? r.want : 0;
  const aim = r.targetYaw * w;
  const want = splitHeadTurn(boneYawFromGeometric(aim), 0);
  const wantHead = +(-(want.neckYaw + want.headYaw)).toFixed(1);

  rows.push({
    位置: c.label,
    门控: r.vis,
    意愿: `${Math.round(w * 100)}%`,
    目标: `${r.targetYaw}°`,
    期望: `${wantHead}°`,
    头朝向: `${r.headYaw}°`,
    颈: `${r.neck}°`,
    眼: `${r.eye}°`,
    残差: `${r.state?.residualYaw ?? '—'}°`,
  });

  check(
    Math.abs(r.headYaw - wantHead) < 6,
    `${c.label}：头朝向 ${r.headYaw}° 与期望 ${wantHead}°（= 目标 ${r.targetYaw}° × 意愿 ${w.toFixed(2)}）差太多`,
  );

  // 头朝向必须与目标同号（转向反方向也"看起来在动"，只能靠符号抓）。
  // 期望本来就是 0 的位置（门控判定不转）不适用。
  if (Math.abs(wantHead) > 3) {
    check(
      Math.sign(r.headYaw) === Math.sign(wantHead),
      `${c.label}：头朝向 ${r.headYaw}° 与期望 ${wantHead}° 符号相反 —— 转反了`,
    );
  }
  check(
    Math.abs(r.headYaw) <= 50,
    `${c.label}：头朝向 ${r.headYaw}° 超过 50°（颈25+头20=45，留 5° 余量给 idle）`,
  );

  // 增益检查：残差 ≤ 行程时眼睛应当一比一跟随；超过就封顶。
  // 这条是 2026-11-25 修 1/9 增益的直接验收 —— 修之前残差 8° 只转 0.9°。
  //
  // ⚠ 只在**看得见**的位置成立。看不见时 rig.js §2 是刻意把两件事分开的：
  //   头颈 want=0 → 回正；但 lookAt 的 lookTarget 仍指向玩家（哪怕在 180° 外），
  //   眼珠会尽力往那个方向偏并封顶。这时眼睛看的根本不是"头颈没转完的残差"，
//   拿 resid 去要求它 1:1 是拿错了前提 —— 表现为正后方那行偶发挂
//   （残差 2~7°、眼 14~15°），而头明明已经回正了。眼转上界见 eyeCapDeg：
//   lookAt 行程 10° 之外还叠着 idle 微摆与 saccade，不算越界。
  const resid = Math.abs(r.state?.residualYaw ?? 0);
  const seen = r.seen === true;
  if (seen && resid > 1.5 && resid <= 9.5) {
    check(
      Math.abs(Math.abs(r.eye) - resid) < 3,
      `${c.label}：残差 ${resid}° 时眼睛应转 ≈${resid}°（1:1），实际 ${r.eye}°`,
    );
  } else if (seen && resid > 12) {
    check(
      Math.abs(r.eye) >= 8,
      `${c.label}：残差 ${resid}° 时眼睛应已封顶在 10°，实际 ${r.eye}°`,
    );
  } else if (!seen) {
    // 看不见：头回正由下面 S1c 那节验；这里只钉住"眼睛还留着方向感但没越界"
    check(
      Math.abs(r.eye) <= eyeCapDeg,
      `${c.label}：看不见时头颈不转，眼球仍朝那个方向但不该超出 ${eyeCapDeg.toFixed(0)}° 上界` +
        `（眼骨行程 + 微摆余量），实际 ${r.eye}°`,
    );
  }

  await page.screenshot({ path: path.join(OUT, c.shot) });
}

console.table(rows);

/* ── S1c 的验收：看不见就不转 ── */
{
  const behind = rows.find((r) => r.位置 === '正后方');
  const side = rows.find((r) => r.位置 === '左侧 89°');
  if (behind && side) {
    const b = parseFloat(behind.头朝向);
    const s = parseFloat(side.头朝向);
    check(
      behind.门控 === 'out_of_fov',
      `正后方应判 out_of_fov，实际 ${behind.门控}`,
    );
    check(
      Math.abs(b) < 6,
      `正后方头应回正（${b}°），实际没回 —— 说明门控没接进头颈，还是 S1b 的无条件转`,
    );
    check(
      Math.abs(s) > 30,
      `侧面 89° 仍然该转（peripheral 是看得见的），实际 ${s}° —— 转不起来了说明门控过于保守`,
    );
    console.log(
      `\nS1c 验收：89° 转 ${s}°（余光里有人 → 转过去看） / 正后方 ${b}°（看不见 → 回正）`,
    );
  }
}

/* ── 反证：关掉头颈，同样的位置头必须不动 ── */
await place(-1.5, 0.6);
await page.evaluate(() => window.__s1.setHeadTurn(false));
await waitTick(3);
await page.waitForTimeout(800);
const off = await page.evaluate(() => {
  const s = window.__s1;
  const cur = s.sample();
  return { ...s.diff(cur), on: window.__npc.rig.headTurnOn };
});
await page.evaluate(() => window.__s1.setHeadTurn(true));
console.log(
  `\n反证（68° 位置关掉头颈）：头朝向 ${off.headYaw}°，颈 ${off.neck}°` +
    `（应当接近 0；不接近说明这几度是 idle 的呼吸微摆，或还有别的层在写头）`,
);
check(Math.abs(off.headYaw) < 6, `关掉头颈后头仍转了 ${off.headYaw}° —— 说明有别的层在驱动头部`);
check(off.on === false, 'setHeadTurn(false) 未生效');

/* ── 结论 ── */
const maxHead = Math.max(...rows.map((r) => Math.abs(parseFloat(r.头朝向))));
console.log(`\n最大头朝向偏差 ${maxHead}°`);

if (maxHead < 8) {
  console.log('→ 头基本没动：优先查 rig.headTurnOn 与 rig.apply 里的 track 是否进了 allBones');
} else if (maxHead > 55) {
  console.log('→ 转头幅度超过 55°：分段上限没生效，检查 HEAD_TURN 的 eye/neck/head');
} else {
  console.log('→ 头在动，且停在 45° —— 这就是 S1b 要的"有限制的注视"');
}

console.log(errors.length ? `\n页面报错 ${errors.length} 条：\n  ` + errors.slice(0, 5).join('\n  ') : '\n页面无报错');
if (failures.length) {
  console.log(`\n✗ ${failures.length} 项不通过：\n  ` + failures.join('\n  '));
} else {
  console.log('\n✓ 全部检查通过');
}

await browser.close();
await server.close();
process.exit(failures.length ? 1 : 0);
