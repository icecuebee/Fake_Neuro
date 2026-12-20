/**
 * 视野跟着头走：对照图 + 断言
 *
 * 跑：npm run gaze:shot
 * 产出：shots/m2-gaze-follow.png（2 列 × 4 行）+ 控制台表格
 *
 * ══════════════════════════════════════════════════════════════
 * 它要证明的一件事
 * ══════════════════════════════════════════════════════════════
 * 在 2026-11-25 之前，门控的 `forward` 取的是 `rig.frame.forward` ——
 * 那是 VRM 加载时**一次性探测**到的身体朝向。她头颈转了 44°，门控完全不知道：
 * 你把头转过去对着人，视野锥还钉在正前方，于是"看"和"她的视野"是两套坐标。
 *
 * 现在的 `forward` = 身体朝向绕 up 轴转过 `neckYaw + headYaw`，
 * 也就是**这一帧真正写进骨骼的那个角**（不是从四元数反推，避免 VRM 的
 * head 骨局部朝向约定带来的歧义）。
 *
 * 对照方式：同一个位置拍两次 —— 左格关头颈（纯几何），右格开头颈（默认）。
 * 小地图画的就是 `frame.self.forward`，所以锥体转没转，一眼能看出来。
 *
 * 为什么挑这四个角度：
 *   34°  余光 → 转头 24° 之后看清（"余光会转过去看清"最典型的例子）
 *   68°  余光 → 转头 45°（顶到上限）之后看清
 *   89°  余光 → 转了 45° **仍然**是余光（h≈44）—— 反例，证明不是"一转头什么都看得见"
 *   120° 视野外 → 转头之后进了检测锥（她的有效视野真的变宽了，这是物理事实）
 *
 *   npm run gaze:shot
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const OUT_DIR = path.resolve('shots');
const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';

let pass = 0;
const failures = [];
const check = (cond, msg) => {
  if (cond) pass += 1;
  else failures.push(msg);
};

/** 要拍的角度（相对她的身体朝向，度）与人距（m） */
const SPOTS = [34, 68, 89, 120];
const RADIUS = 1.5;

const server = await createServer({ server: { port: 5202, strictPort: false }, logLevel: 'warn' });
await server.listen();

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-lcd-text'],
});
const page = await browser.newPage({
  viewport: { width: 1180, height: 780 },
  deviceScaleFactor: 2, // 小地图是 canvas，2 倍才不糊
});

const errors = [];
page.on('pageerror', (e) => errors.push(String(e.message ?? e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 120000 });
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.keyboard.press('F2'); // 面板：小地图在这里
await page.waitForTimeout(900);

/** 等"门控 + 意愿 + 头颈"三件事都收敛到同一个状态 */
async function settle(timeout = 12000) {
  return page.evaluate(
    (budget) =>
      new Promise((resolve) => {
        const n = window.__npc;
        const t0 = performance.now();
        let pw = null;
        let pt = null;
        const tick = () => {
          const s = n.rig.headTurn.state;
          const w = n.rig.headWant;
          const att = n.attention.state;
          const e = n.perception?.entities?.find((x) => x.id === 'player_1');
          // 三件事必须同时成立，否则读到的是过渡值：
          //   1. 意愿追上 target（tauDown 的指数平尾巴会被误判成收敛）
          //   2. 注意力与门控**同一帧**（attention 故意落后门控一帧，3fps 下是 0.33s）
          //   3. 头颈输出不再动
          const ok =
            pw !== null &&
            Math.abs(w - att.target) < 0.02 &&
            e?.visibility === att.visibility &&
            Math.abs(s.totalYaw - pt) < 0.3;
          if (ok || performance.now() - t0 > budget) return resolve();
          pw = w;
          pt = s.totalYaw;
          requestAnimationFrame(tick);
        };
        tick();
      }),
    timeout,
  );
}

/** 读一帧：档位 + 相对**头**的方位角 + 头转了多少 */
async function read() {
  return page.evaluate(() => {
    const n = window.__npc;
    const e = n.perception.entities.find((x) => x.id === 'player_1');
    return {
      vis: e.visibility,
      seen: e.seen,
      attended: e.attended,
      h: +e.angle.h.toFixed(1),
      headYaw: +n.rig.headYaw.toFixed(1),
      order: e.distance.toFixed(2),
    };
  });
}

const cells = [];

for (const deg of SPOTS) {
  const rad = (deg * Math.PI) / 180;
  const x = Math.sin(rad) * RADIUS;
  const z = Math.cos(rad) * RADIUS;

  /* ── 左格：关头颈（纯几何）── */
  await page.evaluate(() => window.__npc.rig.setHeadTurn(false));
  await page.evaluate(([px, pz]) => window.__npc.body.teleport(px, pz), [x, z]);
  // 关头颈时 headTurn.reset() 会立刻把 state.totalYaw 归 0，但门控读的是
  // rig.lastYaw —— 它要等下一帧 rig.apply 才被写成 0。只靠 settle() 的
  // 「输出稳定」会提前返回，读到门控仍拿着上一格偏角算出的角度
  // （实测 34° 会被算成 clear）。等 lastYaw 真的归零 + 门控至少跑过两帧。
  const tick0 = await page.evaluate(() => window.__npc.perception?.tick ?? 0);
  await page.waitForFunction(
    ([t]) => window.__npc.rig.headYaw === 0 && (window.__npc.perception?.tick ?? 0) >= t + 2,
    [tick0],
    { timeout: 10000 },
  );
  await page.waitForTimeout(300);
  await settle();
  const body = await read();
  const shotBody = path.join(OUT_DIR, `m2-gaze-${deg}-body.png`);
  await page.locator('#minimap').screenshot({ path: shotBody });

  /* ── 右格：开头颈（默认行为）── */
  await page.evaluate(() => window.__npc.rig.setHeadTurn(true));
  await settle();
  const head = await read();
  const shotHead = path.join(OUT_DIR, `m2-gaze-${deg}-head.png`);
  await page.locator('#minimap').screenshot({ path: shotHead });

  console.log(
    `  ${String(deg).padStart(3)}°  头回正 → ${body.vis.padEnd(10)} h=${String(body.h).padStart(6)}°` +
      `　│　转头 ${String(head.headYaw).padStart(5)}° → ${head.vis.padEnd(10)} h=${String(head.h).padStart(6)}°`,
  );

  cells.push({ deg, body, head, shotBody, shotHead });
}

/* ── 断言：转头必须改变档位，而且是按几何该变的那个方向 ── */
const at = (d) => cells.find((c) => c.deg === d);

check(at(34).body.vis === 'peripheral', `34° 头回正应 peripheral，实际 ${at(34).body.vis}`);
check(at(34).head.vis === 'clear', `34° 转头后应 clear，实际 ${at(34).head.vis}`);
check(at(34).head.headYaw > 15, `34° 头应真的转过去（>15°），实际 ${at(34).head.headYaw}°`);

check(at(68).body.vis === 'peripheral', `68° 头回正应 peripheral，实际 ${at(68).body.vis}`);
check(at(68).head.vis === 'clear', `68° 转头后应 clear，实际 ${at(68).head.vis}`);
check(Math.abs(at(68).head.headYaw - 45) < 3, `68° 应顶到 45° 上限，实际 ${at(68).head.headYaw}°`);

// 反例：转满 45° 也够不到精看锥。这条比正向更重要 ——
// 少了它，"转头就能看清一切"会变成一个不需要视野锥的世界
check(at(89).body.vis === 'peripheral', `89° 头回正应 peripheral，实际 ${at(89).body.vis}`);
check(at(89).head.vis === 'peripheral', `89° 转满 45° 后**仍应**是 peripheral，实际 ${at(89).head.vis}`);
check(at(89).head.h > 40, `89° 转满后残差应 >40°，实际 ${at(89).head.h}°`);

// 反证：视野跟着头走**不等于**背后长眼睛。
// 120° 站在她身体后方 → 门控判 out_of_fov → 意愿 0 → 头根本不转
// → 转了也还是 out_of_fov。这一条必须钉住：少了它，
// 「视野跟头」会被误读成「她连侧后方都看得见」。
check(at(120).body.vis === 'out_of_fov', `120° 头回正应 out_of_fov，实际 ${at(120).body.vis}`);
check(at(120).head.vis === 'out_of_fov', `120° 看不见就不转，仍应 out_of_fov，实际 ${at(120).head.vis}`);
check(Math.abs(at(120).head.headYaw) < 3, `120° 头不该动（意愿 0），实际 ${at(120).head.headYaw}°`);

/* ── 拼图：2 列（头回正 / 转头）× 4 行 ── */
const toB64 = async (p) => (await fs.readFile(p)).toString('base64');

const VIS_CN = {
  clear: '看清',
  partial: '部分遮挡',
  peripheral: '余光',
  occluded: '被挡住',
  out_of_fov: '视野外',
  too_far: '太远',
  too_close: '太近',
};
const VIS_COLOR = {
  clear: '#4ade80',
  partial: '#fbbf24',
  peripheral: '#7cc4ff',
  out_of_fov: '#f87171',
};

const rows = [];
for (const c of cells) {
  const b64a = await toB64(c.shotBody);
  const b64b = await toB64(c.shotHead);
  rows.push(`<div class="row">
    <div class="tag">${c.deg}°</div>
    <figure>
      <img src="data:image/png;base64,${b64a}">
      <figcaption>头回正 · <b style="color:${VIS_COLOR[c.body.vis] ?? '#aaa'}">${VIS_CN[c.body.vis] ?? c.body.vis}</b> · h=${c.body.h}°</figcaption>
    </figure>
    <div class="arrow">→</div>
    <figure>
      <img src="data:image/png;base64,${b64b}">
      <figcaption>转头 ${c.head.headYaw}° · <b style="color:${VIS_COLOR[c.head.vis] ?? '#aaa'}">${VIS_CN[c.head.vis] ?? c.head.vis}</b> · h=${c.head.h}°</figcaption>
    </figure>
  </div>`);
}

const html = `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;background:#0d1016;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:#dfe4ec}
  .head{padding:16px 18px 10px}
  .head b{color:#7cc4ff;font-size:17px}
  .head span{color:#8b95a7}
  .head em{color:#fbbf24;font-style:normal}
  .row{display:flex;align-items:center;gap:10px;padding:0 18px 10px}
  .tag{width:46px;text-align:right;font-weight:700;color:#9fd0ff;font-size:15px}
  .arrow{color:#556;font-size:18px}
  figure{margin:0;background:#000;border-radius:6px;overflow:hidden;border:1px solid #1d2430}
  figure img{display:block;width:210px;height:210px;object-fit:contain}
  figcaption{padding:5px 8px;font-size:12.5px;color:#9aa6b8;text-align:center;border-top:1px solid #1d2430}
  .foot{padding:2px 18px 16px;color:#6b7688;font-size:12.5px}
</style>
<div class="head"><b>视野跟着头走</b> <span>玩家固定 1.5 m　·　左＝关头颈（纯几何视野）　右＝开头颈（默认）</span><br>
<em>锥体画的是 frame.self.forward，也就是她这一帧真正朝的方向。</em></div>
${rows.join('')}
<div class="foot">
  89° 是反例①：转满 45° 仍然够不到精看锥 —— 转头扩大视野，但不能让它变成全知。<br>
  120° 是反例②：看不见 → 意愿 0 → 头根本不转，所以左右两格一样。<b>「视野跟头」不等于背后长眼睛。</b>
</div>`;

// 拼图前先关掉应用页：swiftshader 下同时挂着一个跑 WebGL 的页面时，
// 新页面的 screenshot 会稳定报 "Unable to capture screenshot"（实测两次）。
// 应用页这时已经没用了，关掉它，让 GPU 只剩拼图这一页。
await page.close();

const grid = await browser.newPage({ viewport: { width: 620, height: 400 }, deviceScaleFactor: 1 });
await grid.setContent(html);
// 等两帧真的画出来再截 —— 只 waitForTimeout 会截到空白
await grid.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
await grid.waitForTimeout(400);
// 不用 fullPage：Chromium 的 fullPage 会临时改视口再拼，在这个环境里同样不稳。
// 先量高度再 setViewportSize 是稳的。
const hgt = await grid.evaluate(() => document.body.scrollHeight);
await grid.setViewportSize({ width: 620, height: Math.min(4000, Math.ceil(hgt)) });
await grid.waitForTimeout(250);
const outPng = path.join(OUT_DIR, 'm2-gaze-follow.png');
await grid.screenshot({ path: outPng });
await grid.close();

// 中间图删掉，只留拼图。删除失败不该让整次扫描作废（沙箱的删除拦截器偶尔超时）
for (const c of cells) {
  for (const p of [c.shotBody, c.shotHead]) {
    try {
      await fs.unlink(p);
    } catch {
      /* 留几张中间图不影响结论 */
    }
  }
}

console.log(`\n${'─'.repeat(60)}`);
if (failures.length) {
  console.log(`${RED}✗ ${failures.length} 项不通过${RESET}\n  ${failures.join('\n  ')}`);
} else {
  console.log(`${GREEN}✓ 视野跟着头走：34/68 余光→看清 · 89 仍余光 · 120 看不见就不转${RESET}  ${pass} 项断言`);
}
if (errors.length) console.log(`${RED}页面报错 ${errors.length} 条${RESET}：${errors.slice(0, 3).join(' | ')}`);
console.log(`${DIM}→ ${outPng}${RESET}`);

await browser.close();
await server.close();
if (failures.length) process.exitCode = 1;
