/**
 * 真按键探针：按数字键 1–5，把这条链上每一环都摊开看
 *
 * 为什么不直接用 s2-check：那个脚本调 `__npc.playGesture()`，**绕过了 keydown**。
 * "模块测试全绿、真按键没反应"这种 bug 只可能长在真实的键盘路径上，
 * 所以这里用 page.keyboard.press，而不是页面内函数调用。
 *
 * 每一帧记一行：
 *   gesture  玩家动作源当前 token（null = 没起播 / 已经播完）
 *   buf      管线缓冲里有几帧（0 = 一帧都没喂进去）
 *   vis/seen 门控的结论
 *   sem      识别结果（none = "看了但没动"）
 *
 *   npm run probe:key
 */

import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 5201, strictPort: false }, logLevel: 'warn' });
await server.listen();

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1300, height: 820 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 120000 });
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(1500);

/** 开始逐帧记录（页面内 rAF，外面读数组） */
async function startTrace() {
  await page.evaluate(() => {
    window.__trace = [];
    const t0 = performance.now();
    const tick = () => {
      const n = window.__npc;
      const ent = n.perception?.entities?.find((e) => e.id === 'player_1');
      const r = n.recognition;
      window.__trace.push({
        ms: Math.round(performance.now() - t0),
        gesture: n.playerGesture.token,
        buf: n.pipeline.frames,
        vis: ent?.visibility ?? '-',
        seen: ent?.seen ?? null,
        sem: r?.sem ?? null,
        reason: r?.reason ?? '-',
        rframes: r?.frames ?? 0,
        age: r?.ageMs ?? null,
        hit: n.lastHit ? `${n.lastHit.sem}@${n.lastHit.ageSec.toFixed(1)}s` : '—',
      });
      window.__traceRAF = requestAnimationFrame(tick);
    };
    tick();
  });
}

async function stopTrace() {
  const rows = await page.evaluate(() => {
    cancelAnimationFrame(window.__traceRAF);
    return window.__trace;
  });
  // 只留变化点，别刷三百行
  const slim = [];
  for (const r of rows) {
    const key = `${r.gesture}|${r.buf}|${r.vis}|${r.sem}|${r.reason}|${r.hit}`;
    if (!slim.length || slim[slim.length - 1].key !== key) slim.push({ key, ...r });
  }
  return { total: rows.length, slim };
}

const results = [];

/** 真按一个键 */
async function pressKey(key, label, { before } = {}) {
  if (before) {
    await page.evaluate((fn) => window.__npc[fn[0]][fn[1]](...fn[2]), before);
    await page.waitForTimeout(700);
  }
  await page.evaluate(() => document.activeElement?.blur?.());
  await startTrace();
  await page.keyboard.press(key);
  await page.waitForTimeout(3000);
  const t = await stopTrace();
  results.push({ label, key, ...t });
  await page.waitForTimeout(600);
}

console.log('\n═══ 数字键 1–5 逐帧追踪 ═══');
console.log(`玩家位置：(${await page.evaluate(() => window.__npc.body.pos.x.toFixed(2))}, ` +
  `${await page.evaluate(() => window.__npc.body.pos.z.toFixed(2))})  ` +
  `（出生点，她面前偏左约 1.4 m）\n`);

await pressKey('1', '键盘 1 → wave');
await pressKey('2', '键盘 2 → nod');
await pressKey('3', '键盘 3 → thumbs_up');
await pressKey('4', '键盘 4 → raise_hand');
await pressKey('5', '键盘 5 → shrug');

for (const r of results) {
  console.log(`【${r.label}】采样 ${r.total} 帧，变化 ${r.slim.length} 段`);
  for (const s of r.slim.slice(0, 12)) {
    console.log(
      `  ${String(s.ms).padStart(5)}ms  gesture=${(s.gesture ?? '—').padEnd(11)} buf=${String(s.buf).padStart(2)}  ` +
        `vis=${String(s.vis).padEnd(10)} seen=${s.seen}  sem=${(s.sem ?? 'null').padEnd(11)} (${s.reason}) frames=${s.rframes} age=${s.age} hit=${s.hit}`,
    );
  }
  console.log('');
}

/* 对照组：绕过键盘，直接调 playGesture */
console.log('── 对照：绕过键盘直接 playGesture("wave") ──');
await page.evaluate(() => document.activeElement?.blur?.());
await startTrace();
await page.evaluate(() => window.__npc.playGesture('wave'));
await page.waitForTimeout(3000);
const ctrl = await stopTrace();
for (const s of ctrl.slim.slice(0, 10)) {
  console.log(
    `  ${String(s.ms).padStart(5)}ms  gesture=${(s.gesture ?? '—').padEnd(11)} buf=${String(s.buf).padStart(2)}  ` +
      `vis=${String(s.vis).padEnd(10)} seen=${s.seen}  sem=${(s.sem ?? 'null').padEnd(11)} (${s.reason}) frames=${s.rframes} age=${s.age} hit=${s.hit}`,
  );
}

if (errors.length) console.log(`\n页面报错 ${errors.length} 条：\n  ${errors.slice(0, 3).join('\n  ')}`);
await browser.close();
await server.close();
