/**
 * 头颈扫描：把"她到底转了多少、转到哪停"拍成一张可复现的对照图。
 *
 * 为什么必须看图：
 *   数值只能证明"颈转了 24.6°"，证明不了"看起来像个人"。
 *   把头拧到 45° 有两种可能：一种是侧头听人说话，一种是脖子断了。
 *   这两者在骨架数值上完全一致。
 *
 * 为什么最后加一格"关掉门控"：
 *   它是**反证**。S1c 之后"走到背后不转头"可能有两个原因：门控真的判了看不见，
 *   或者头颈恰好坏了。只在同一位置把门控关掉（退回 S1b 的无条件转），
 *   头立刻又转到 45° —— 这样才能证明那个 0° 是决策，不是失效。
 *   （S1b 时候这一格关的是头颈，验的是"这 45° 是我改出来的"；现在验的是
 *    "这 0° 是我判断出来的"。同一个位置，反证的东西换了。）
 *
 *   npm run head:scan
 *   → shots/head-turn-ladder.png
 */

import path from 'node:path';
import fs from 'node:fs';
import { createServer } from 'vite';
import { chromium } from 'playwright';

/** 位置：正前 / 侧前 / 侧面 / 越过视野 / 正后方 */
const CASES = [
  { label: '正前 0°', x: 0, z: 1.6 },
  { label: '右前 33°', x: -0.75, z: 1.15 },
  { label: '右侧 68°', x: -1.5, z: 0.6 },
  { label: '左侧 89°', x: 2.2, z: 0.05 },
  { label: '左后 150°', x: 0.8, z: -1.39 },
  { label: '正后方 180°', x: 0, z: -1.6 },
];

const server = await createServer({ server: { port: 5196, strictPort: false }, logLevel: 'warn' });
await server.listen();
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 700, height: 700 }, deviceScaleFactor: 2 });

await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 120000 });

// 语音与本次无关，headless 下还有怪行为
await page.evaluate(() => document.getElementById('tts-toggle')?.click());

// 上半身景别（不是面部特写）：必须看得见脖子和肩，
// 否则"颈转了没有"这个 S1b 的核心问题在画面上根本无法判断 ——
// 第一版用 face 景别，结果只剩两只眼睛，看不出来是转头还是眼球在动。
await page.evaluate(() => window.__npc.stage.focus('upper'));
await page.waitForTimeout(1200);

/**
 * 等头颈到位。必须写在页面里用 rAF：软渲染 6–9 fps，
 * 从外面轮询会读到同一帧的重复值，误判成"已经停了"。
 */
/**
 * 等到真的稳下来。
 *
 * S1c 之后"目标角"不再等于玩家方位（要乘意愿），而意愿自己还有 0.6s 的
 * 下降常数 —— 从外面按玩家方位算一个期望角去等，会永远等不到。
 * 所以这里改成判"两个量都不再变"：意愿和头颈输出。
 */
async function settleTo(_ignored, maxMs = 25000) {
  return page.evaluate(
    (budget) =>
      new Promise((resolve) => {
        const t0 = performance.now();
        let pw = null;
        let pt = null;
        const tick = () => {
          const s = window.__npc.rig.headTurn.state;
          const w = window.__npc.rig.headWant;
          const stable = pw !== null && Math.abs(w - pw) < 0.004 && Math.abs(s.totalYaw - pt) < 0.3;
          if (stable || performance.now() - t0 > budget) return resolve({ ...s, want: w });
          pw = w;
          pt = s.totalYaw;
          requestAnimationFrame(tick);
        };
        tick();
      }),
    maxMs,
  );
}

/** 等一个"没在眨眼"的时刻，否则会把闭眼当成表情诡异 */
async function waitEyesOpen() {
  for (let i = 0; i < 20; i++) {
    const blink = await page.evaluate(() => window.__npc.vrm.expressionManager?.getValue('blink') ?? 0);
    if (blink < 0.05) return true;
    await page.waitForTimeout(150);
  }
  return false;
}

/** 目标方位：从头部指向玩家脸（与 rig 内部同一套算法） */
async function targetYawOf() {
  return page.evaluate(() => {
    const n = window.__npc;
    const V = n.vrm.scene.position.constructor;
    const head = n.vrm.humanoid.getNormalizedBoneNode('head').getWorldPosition(new V());
    const fwd = n.rig.frame.forward;
    const right = n.rig.frame.right;
    const dx = n.body.pos.x - head.x;
    const dz = n.body.pos.z - head.z;
    return +((Math.atan2(dx * right.x + dz * right.z, dx * fwd.x + dz * fwd.z) * 180) / Math.PI).toFixed(0);
  });
}

const cells = [];

for (const c of CASES) {
  await page.evaluate(([x, z]) => window.__npc.body.teleport(x, z), [c.x, c.z]);
  await page.waitForTimeout(400);
  const target = await targetYawOf();
  const st = await settleTo(target);
  await waitEyesOpen();
  await page.waitForTimeout(120);

  const p = path.resolve(`shots/_head-${cells.length}.png`);
  await page.screenshot({ path: p });

  const headFacing = +(-(st.neckYaw + st.headYaw)).toFixed(0);
  const want = st.want ?? 0;
  cells.push({
    label: c.label,
    p,
    target,
    headFacing,
    note: `${c.label} → 意愿 ${Math.round(want * 100)}% · 头 ${headFacing}°`,
  });
  console.log(
    `  ${c.label.padEnd(12)} 目标 ${String(target).padStart(4)}°  意愿 ${String(Math.round(want * 100)).padStart(3)}%  头朝向 ${String(headFacing).padStart(4)}°`,
  );
}

/* 反证：同一位置（正后方）关掉门控 → 退回 S1b 的无条件转 */
{
  await page.evaluate(([x, z]) => window.__npc.body.teleport(x, z), [0, -1.6]);
  await page.evaluate(() => window.__npc.setAttentionGate(false));
  await settleTo();
  await waitEyesOpen();
  const p = path.resolve(`shots/_head-ab.png`);
  await page.screenshot({ path: p });
  const st = await page.evaluate(() => window.__npc.rig.headTurn.state);
  const facing = +(-(st.neckYaw + st.headYaw)).toFixed(0);
  cells.push({ label: '反证：关掉门控', p, target: 180, headFacing: facing, note: `同位置 · 关掉门控 → 头 ${facing}°` });
  await page.evaluate(() => window.__npc.setAttentionGate(true));
  console.log(`  反证（背后关掉门控）：头 ${facing}°（应当又转回 45°）`);
}

/* 拼图：横向 3 列，每格裁到「头 + 肩」 */
const figures = cells
  .map(
    ({ p, note }) => `
    <figure>
      <div class="win"><img src="data:image/png;base64,${fs.readFileSync(p).toString('base64')}"></div>
      <figcaption>${note}</figcaption>
    </figure>`,
  )
  .join('');

const html = `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;background:#0d1016;font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:#dfe4ec}
  .head{padding:14px 16px 8px}
  .head b{color:#7cc4ff;font-size:16px}
  .head span{color:#8b95a7}
  /* justify-content:center —— 7 格排 3 列会剩 1 格，靠左会留一大片空白 */
  .row{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;padding:0 16px 16px}
  figure{margin:0;position:relative;background:#000;border-radius:4px;overflow:hidden}
  .win{width:400px;height:400px;overflow:hidden;position:relative}
  /* 上半身景别的整幅画面（700 视口 × 2 倍 → 1400×1400），等比缩进格子。
     不裁：裁紧了会把肩和颈切掉，而"她只有这么大一点转头余量"正是要看的。 */
  .win img{width:400px;display:block}
  figcaption{position:absolute;left:0;top:0;background:#000c;padding:3px 8px;font-size:14px;font-weight:600;color:#9fd0ff}
</style>
<div class="head"><b>看得见才转头</b> <span>　·　眼 10° + 颈 25° + 头 20°　·　锥外（150/180）回正　·　最后一格：同位置关掉门控</span></div>
<div class="row">${figures}</div>`;

const grid = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
await grid.setContent(html);
await grid.waitForTimeout(400);
await grid.screenshot({ path: path.resolve('shots/head-turn-ladder.png'), fullPage: true });

// 中间产物删掉，只留拼图（同 eye-range-scan：清理失败不能连累收尾）
for (const { p } of cells) {
  try {
    fs.unlinkSync(p);
  } catch {
    /* 忽略 */
  }
}

await browser.close();
await server.close();

console.log('\n→ shots/head-turn-ladder.png');
