/**
 * 眼骨行程扫描：把"多少度开始翻白眼"拍成一张可复现的对照图。
 *
 * 为什么要做成脚本而不是留几张截图：
 *   2026-11-25 把行程设到 25°，实测直接翻白眼（虹膜被推出眼眶、只剩眼白）。
 *   这个结论如果只留在对话里，下一个人（或三周后的自己）一定会想
 *   "人眼极限不是 45° 吗？再调大点试试" —— 然后重跑一遍同样的弯路。
 *   一张每次都长得一样的对照图 + 一条命令，比任何一段文字都难被绕过。
 *
 * 注意：这里**故意绕过 setEyeRange 的 clamp**，直接写 outputScale。
 * 因为要看的正是"越界之后长什么样"。正常运行时 `src/play/eyeRange.js`
 * 会把上限压在 20°，不会到 25°。
 *
 *   node scripts/eye-range-scan.js
 *   → shots/eye-range-ladder.png
 */

import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

/** 扫描档位。0 = 完全不驱动（眼球回 rest，当基准） */
const STEPS = [0, 8, 10, 15, 20, 25];

/** 玩家固定在右侧 89° —— 行程吃得最满的位置，差异最明显 */
const PLAYER = { x: 2.2, z: 0.05 };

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

// 面部景别：眼睛在画面里够大，才看得出虹膜边界
await page.evaluate(() => window.__npc.stage.focus('face'));
await page.waitForTimeout(1200);

// 关掉头颈跟踪：这张图回答的是"眼球转多少度好看"，
// 头一偏，视角就变了（S1b 之后她会侧头 45°，头发正好盖住眼睛），
// 而且量到的就不再是"同一视角下只改行程"的对照。
await page.evaluate(() => window.__npc.rig.setHeadTurn(false));

await page.evaluate(([x, z]) => window.__npc.body.teleport(x, z), [PLAYER.x, PLAYER.z]);
await page.waitForTimeout(1400);

/** 等一个"没有在眨眼"的时刻再截图，否则会把闭眼当成翻白眼 */
async function waitEyesOpen() {
  for (let i = 0; i < 20; i++) {
    const blink = await page.evaluate(() => window.__npc.vrm.expressionManager?.getValue('blink') ?? 0);
    if (blink < 0.05) return true;
    await page.waitForTimeout(150);
  }
  return false;
}

const shots = [];

for (const deg of STEPS) {
  // 绕过 clamp：这是反证脚本，要看到越界的现场
  await page.evaluate((d) => {
    const a = window.__npc.vrm.lookAt.applier;
    a.rangeMapHorizontalInner.outputScale = d;
    a.rangeMapHorizontalOuter.outputScale = d;
  }, deg);

  await page.waitForTimeout(700);
  const open = await waitEyesOpen();
  const p = path.resolve(`shots/_scan-${String(deg).padStart(2, '0')}.png`);
  await page.screenshot({ path: p });
  shots.push({ deg, p, open });
  console.log(`  ${String(deg).padStart(2)}°  ${open ? '眼睛睁开' : '⚠ 没等到睁眼'}`);
}

/* 把它们拼成一张：横向 3 列 × 2 行，每格只裁眼睛那一条 */
const fs = await import('node:fs');
const cells = shots
  .map(({ deg, p }) => {
    const b64 = fs.readFileSync(p).toString('base64');
    return `<figure>
      <div class="win"><img src="data:image/png;base64,${b64}"></div>
      <figcaption>${deg}°${deg === 10 ? ' ← 生效值' : deg === 25 ? ' ← 翻白眼' : ''}</figcaption>
    </figure>`;
  })
  .join('');

const html = `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;background:#0d1016;font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:#dfe4ec}
  .head{padding:14px 16px 8px}
  .head b{color:#7cc4ff;font-size:16px}
  .head span{color:#8b95a7}
  .row{display:flex;flex-wrap:wrap;gap:8px;padding:0 16px 16px}
  figure{margin:0;position:relative;background:#000;border-radius:4px;overflow:hidden}
  .win{width:360px;height:200px;overflow:hidden;position:relative}
  /* 原图 1400×1400（700 视口 × 2 倍），眼睛在 y≈500、x≈700 附近 */
  .win img{position:absolute;width:1400px;left:-520px;top:-400px}
  figcaption{position:absolute;left:0;top:0;background:#000c;padding:3px 8px;font-size:15px;font-weight:600;color:#9fd0ff}
</style>
<div class="head"><b>眼骨行程扫描</b> <span>玩家固定在右侧 89°　·　每格是同一帧位置，只改 outputScale</span></div>
<div class="row">${cells}</div>`;

const grid = await browser.newPage({ viewport: { width: 1160, height: 520 }, deviceScaleFactor: 2 });
await grid.setContent(html);
await grid.waitForTimeout(400);
await grid.screenshot({ path: path.resolve('shots/eye-range-ladder.png'), fullPage: true });

// 原图删掉，只留拼图 —— 6 张中间产物会把 shots/ 淹掉。
// 必须 try/catch：这个沙箱的删除拦截器偶尔会在 checkBulkDeleteGuard 上超时，
// 一旦它抛出来，后面的 browser.close() / server.close() 全都不执行，
// 反而留下一个 Chromium 和 vite 进程。清理失败不该让整次扫描作废。
for (const { p } of shots) {
  try {
    fs.unlinkSync(p);
  } catch {
    /* 留几张中间图，不影响结论 */
  }
}

await browser.close();
await server.close();

console.log('\n→ shots/eye-range-ladder.png');
