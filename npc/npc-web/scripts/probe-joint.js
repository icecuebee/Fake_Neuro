/**
 * 关节探针：某根骨在某个语义轴上转 N 度，画面到底怎么变？
 *
 * 跑：node scripts/probe-joint.js
 * 产物：research/amp-check/关节探针.png
 *
 * 为什么需要它：
 *   `bend` 轴不是「肘往上折」，而是「前臂绕 T-pose 时的解剖学铰链转」——
 *   在 T-pose 里那是竖直方向，所以 bend 让前臂**往前甩**，不是往上举。
 *   挥手要的是「前臂竖起来」，那是 forward 轴。这两个轴搞混时，
 *   动作在代码里完全合法、角度也变了，但画面上看不出该有的形状。
 *
 * 这个脚本绕过词表，直接给 rig 塞骨骼角度，一次性看清每个轴的手感。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const OUT_DIR = path.resolve(
  '../research/amp-check',
);
const PORT = 5205;

/** 大臂抬到 52°（wave 用的值），再试各种前臂写法 */
const UPPER = { aim: { elev: 52, azim: 14 } };

const CELLS = [
  { label: 'elev40 / fwd-95', elev: 40, azim: 14, fwd: -95 },
  { label: 'elev25 / fwd-100', elev: 25, azim: 14, fwd: -100 },
  { label: 'elev10 / fwd-100', elev: 10, azim: 14, fwd: -100 },
  { label: 'elev25 / fwd-115', elev: 25, azim: 14, fwd: -115 },
  { label: 'elev25 / fwd-100 / azim40', elev: 25, azim: 40, fwd: -100 },
  { label: 'elev25 / fwd-100 / bend35', elev: 25, azim: 14, fwd: -100, bend: 35 },
];

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });

  const server = await createServer({
    server: { port: PORT, strictPort: false, open: false },
    logLevel: 'warn',
  });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${PORT}/`;

  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-lcd-text'],
  });
  const page = await browser.newPage({ viewport: { width: 560, height: 760 }, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => console.error('页面错误：', e.message));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__npc && window.__npc.rig, { timeout: 90_000 });
  await page.evaluate(() => document.getElementById('tts-toggle')?.click());
  await page.waitForTimeout(1500); // 等 stage.frame() 拿到角色尺寸，focus 才有东西可算
  await page.evaluate(() => window.__npc.stage.focus('upper'));
  await page.waitForTimeout(400);

  // 不冻结主循环 —— 冻结会让某些帧不再重绘，截出来的是上一张。
  // 改成「劫持入参」：主循环照常每帧调 rig.apply，我们只替换它拿到的 gestureBones。
  await page.evaluate(() => {
    const rig = window.__npc.rig;
    const orig = rig.apply.bind(rig);
    window.__probeBones = null;
    rig.apply = (p) => orig({ ...p, gestureBones: window.__probeBones ?? p.gestureBones });
  });

  const canvas = page.locator('canvas#view');
  const shots = [];

  for (const cell of CELLS) {
    await page.evaluate((c) => {
      const bones = {
        rightUpperArm: [{ aim: { elev: c.elev, azim: c.azim, twist: c.twist ?? 0 }, amp: 1, w: 1 }],
        rightLowerArm: [],
      };
      if (c.fwd !== undefined) bones.rightLowerArm.push({ axis: 'forward', deg: c.fwd, w: 1 });
      if (c.bend !== undefined) bones.rightLowerArm.push({ axis: 'bend', deg: c.bend, w: 1 });
      window.__probeBones = bones;
    }, cell);
    await page.waitForTimeout(600);
    const file = path.join(OUT_DIR, `probe-${shots.length}.png`);
    await canvas.screenshot({ path: file });
    shots.push({ label: cell.label, file });
    console.log(`已保存 ${path.basename(file)}  ${cell.label}`);
  }

  await browser.close();
  await server.close();

  const tds = shots
    .map(
      (s) =>
        `<td><img src="file:///${s.file.replace(/\\/g, '/')}"><div class="cap">${s.label}</div></td>`,
    )
    .join('');

  const html = `<!doctype html><meta charset="utf-8">
<style>
  body { margin:0; background:#f4f2ee; font: 13px/1.5 "Microsoft YaHei", sans-serif; color:#222; }
  .wrap { padding: 20px; }
  h1 { font-size: 17px; margin: 0 0 4px; }
  .sub { color:#666; font-size: 12px; margin-bottom: 14px; }
  table { border-collapse: collapse; }
  td { padding: 3px 5px; }
  td img { display:block; width:190px; border-radius:5px; }
  .cap { font-size:11px; color:#555; text-align:center; margin-top:2px; }
</style>
<div class="wrap">
  <h1>关节探针：大臂抬到 52° 之后，前臂用哪个轴才对</h1>
  <div class="sub">bend 让前臂往前甩；forward 才让它竖起来。挥手要的是后者。</div>
  <table><tr>${tds}</tr></table>
</div>`;

  const sheet = path.join(OUT_DIR, '关节探针.html');
  await fs.writeFile(sheet, html);
  const b2 = await chromium.launch();
  const p2 = await b2.newPage({ viewport: { width: 1300, height: 760 }, deviceScaleFactor: 1.3 });
  await p2.goto(`file:///${sheet.replace(/\\/g, '/')}`);
  await p2.waitForTimeout(900);
  await p2.screenshot({ path: path.join(OUT_DIR, '关节探针.png'), fullPage: true });
  await b2.close();
  console.log('探针图：关节探针.png');
}

main().catch((e) => {
  console.error('探针失败：', e);
  process.exit(1);
});
