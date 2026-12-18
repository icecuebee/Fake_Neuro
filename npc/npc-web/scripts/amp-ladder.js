/**
 * amp 三档对照表
 *
 * 跑：node scripts/amp-ladder.js
 * 产物：research/amp-check/对照表.png（一张图看完 small / medium / large）
 *
 * 为什么需要它：
 *   amp 的语义错误（把「姿势到位度」当成「幅度」一起缩）在代码里看不出来，
 *   在 JSON 里也看不出来 —— 只有把同一动作摆成三档并排看，才知道
 *   「小声挥手」到底是挥手还是指向旁边。
 *
 * 截图只取 #view canvas，不带界面控件；每个动作摆到自己的平台期（55%）再截。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { GESTURES } from '../src/compile/gestures.js';

const OUT_DIR = path.resolve(
  '../research/amp-check',
);
const PORT = 5203;
const PLATEAU = 0.55;
const DUR = 1.6;

/** 要看的动作 + 机位。挥手是这次修正的直接证据，其余是回归用 */
const ROWS = [
  { token: 'wave', focus: 'upper', label: '挥手 wave · 上半身' },
  { token: 'wave_left', focus: 'upper', label: '左手挥 wave_left' },
];

const AMPS = ['small', 'medium', 'large'];
const AMP_CN = { small: 'small 小幅', medium: 'medium 中幅', large: 'large 大幅' };

function makePlan(token, amp) {
  return {
    turn_id: 1,
    intent: `amp 对照：${token}/${amp}`,
    self_check: { want_to_convey: [token] },
    utterance: { text: '', prosody: { rate: 1, pitch_shift: 0, volume: 0.9 } },
    timeline: [{ t0: 0, dur: DUR, ch: GESTURES[token].ch, sem: token, amp }],
    gaze: [{ t0: 0, dur: 2.2, target: 'player' }],
    expression: [{ t0: 0, dur: 2.2, emotion: 'neutral', intensity: 0.9 }],
  };
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });

  const server = await createServer({
    server: { port: PORT, strictPort: false, open: false },
    logLevel: 'warn',
  });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${PORT}/`;
  console.log(`dev server: ${url}`);

  const browser = await chromium.launch({
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--disable-lcd-text',
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 620, height: 840 },
    deviceScaleFactor: 2,
  });

  page.on('pageerror', (e) => console.error('页面错误：', e.message));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__npc && window.__npc.rig, { timeout: 90_000 });

  await page.evaluate(() => document.getElementById('tts-toggle')?.click());
  // 藏掉对话栏和按钮：它们会盖在画布上，干扰判断
  await page.addStyleTag({ content: '#dock, #debug, #boot, #app > aside { display: none !important; }' });
  await page.waitForTimeout(1500);

  const canvas = page.locator('canvas#view');
  const cells = [];

  for (const row of ROWS) {
    for (const amp of AMPS) {
      await page.evaluate((f) => window.__npc.stage.focus(f), row.focus);
      await page.waitForTimeout(250);
      await page.evaluate((p) => window.__npc.playPlan(p), makePlan(row.token, amp));
      await page.waitForTimeout(Math.round(DUR * PLATEAU * 1000));
      const file = path.join(OUT_DIR, `${row.token}-${row.focus}-${amp}.png`);
      await canvas.screenshot({ path: file });
      cells.push({ row: row.label, amp, file });
      console.log(`已保存 ${path.basename(file)}`);
      await page.waitForTimeout(900);
    }
  }

  await browser.close();
  await server.close();

  /* ── 拼一张对照表 ── */
  const rows = [...new Set(cells.map((c) => c.row))];
  const tbl = rows
    .map((r) => {
      const tds = AMPS.map((amp) => {
        const cell = cells.find((c) => c.row === r && c.amp === amp);
        const src = `file:///${cell.file.replace(/\\/g, '/')}`;
        return `<td><img src="${src}"><div class="cap">${AMP_CN[amp]}</div></td>`;
      }).join('');
      return `<tr><th>${r}</th>${tds}</tr>`;
    })
    .join('\n');

  const html = `<!doctype html><meta charset="utf-8">
<style>
  body { margin:0; background:#f4f2ee; font: 14px/1.5 "Microsoft YaHei", sans-serif; color:#222; }
  .wrap { padding: 22px 22px 30px; }
  h1 { font-size: 19px; margin: 0 0 4px; }
  .sub { color:#666; font-size: 12.5px; margin-bottom: 16px; }
  table { border-collapse: collapse; }
  th { text-align:left; font-size:13px; color:#444; padding-right:14px; white-space:nowrap; vertical-align:middle; width:150px; }
  td { padding: 4px 6px; }
  td img { display:block; width:200px; border-radius:6px; background:#e8e5df; }
  .cap { font-size:11px; color:#777; text-align:center; margin-top:3px; }
</style>
<div class="wrap">
  <h1>amp 三档对照：姿势到位度 vs 摆动幅度</h1>
  <div class="sub">同一动作，只改 amp。修正后 small 不再把姿势压扁 —— 挥手仍然是「手举起来」，只是摆得小。</div>
  <table>${tbl}</table>
</div>`;

  const sheetPath = path.join(OUT_DIR, '对照表.html');
  await fs.writeFile(sheetPath, html);

  const b2 = await chromium.launch();
  const p2 = await b2.newPage({ viewport: { width: 940, height: 900 }, deviceScaleFactor: 1.4 });
  await p2.goto(`file:///${sheetPath.replace(/\\/g, '/')}`);
  await p2.waitForTimeout(1200);
  const png = path.join(OUT_DIR, '对照表.png');
  await p2.screenshot({ path: png, fullPage: true });
  await b2.close();

  console.log(`对照表：${png}`);
}

main().catch((e) => {
  console.error('对照渲染失败：', e);
  process.exit(1);
});
