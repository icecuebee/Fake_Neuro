/**
 * 现场控制的延迟验收：n 上到 30+ 之后，p90 还守不守得住 500 ms
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么单独立一个脚本
 * ══════════════════════════════════════════════════════════════
 * 之前的延迟数字是 4 次按键来的（n=3）。3 个样本算不出 p90 —— 那个"p90 383 ms"
 * 其实就是最大值。反射表扩到 8 条之后事件密度上来了，这里跑够 30+ 次，
 * 才知道这个指标是真稳还是碰运气。
 *
 * 两条通道分开跑、分开报：
 *   手势反射  按键 1–5 反复触发（含识别器的 ~362 ms 稳定确认）
 *   位置反射  前后走近再退开（阈值一跨就知道，理论上只差一帧）
 *
 * 判据：p90 ≤ 500 ms。手势那条的 p50 天生在 350 附近，这是识别缓冲的
 * 成本，不是 bug —— 要压它得改识别器，不是改这里。
 *
 *   node scripts/latency-sweep.mjs              # 默认各 20 次
 *   node scripts/latency-sweep.mjs --n 40
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const argN = () => {
  const i = process.argv.indexOf('--n');
  return i >= 0 ? Number(process.argv[i + 1]) : 20;
};
const TARGET = Math.max(5, argN());

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const BOLD = '\x1b[1m';

let pass = 0;
const failures = [];
function check(cond, msg, detail) {
  if (cond) { pass += 1; console.log(`  ${GREEN}✓${RESET} ${msg}`); }
  else {
    failures.push(detail ? `${msg}（${detail}）` : msg);
    console.log(`  ${RED}✗${RESET} ${msg}${detail ? `  ${DIM}${detail}${RESET}` : ''}`);
  }
}

const server = await createServer({
  root,
  server: { port: 5195, strictPort: false, open: false },
  logLevel: 'error',
});
await server.listen();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

await page.addInitScript(() => {
  const s = JSON.parse(localStorage.getItem('npc-web.settings.v1') || '{}');
  s.mode = 'mock';
  s.tts = false;
  localStorage.setItem('npc-web.settings.v1', JSON.stringify(s));
});

await page.goto(server.resolvedUrls.local[0], { waitUntil: 'load' });
await page.waitForFunction(() => !!window.__npc?.send, null, { timeout: 30_000 });
await page.waitForTimeout(1500);
// 站到正前方，确保看得见
await page.evaluate(() => window.__npc.body.teleport(0, 1.6));
await page.waitForTimeout(1200);

/* ─────────── A. 手势反射 ─────────── */
console.log(`\n${BOLD}手势反射${RESET}（按键 1–5，目标 ${TARGET} 次）`);
{
  await page.evaluate(() => window.__npc.latency && null);
  const keys = ['1', '2', '3', '4', '5', '1', '2']; // 1/2 的动作最稳，混着来
  let i = 0;
  /* 两个计数要分开：`i` 是真正按下的次数，`guard` 是循环总转数。
   * 混用一个会把"等她身上空下来"的那些轮次也算成尝试，
   * 于是目标 20 次时按到第 3 次就把预算烧完了。 */
  let guard = 0;
  while (i < TARGET && guard < TARGET * 20) {
    guard += 1;
    // 等她身上空了再按，否则反射会被仲裁拒掉（那是正确行为，只是不产生样本）
    const idle = await page.evaluate(() => !window.__npc.player.playing);
    if (!idle) { await page.waitForTimeout(150); continue; }

    await page.keyboard.press(keys[i % keys.length]);
    i += 1;
    // 一次起播 ~1.5 s + 确认 0.36 s + 结算余量
    await page.waitForTimeout(2800);
    process.stdout.write(`\r  已按 ${i}/${TARGET} 次…`);
  }
  console.log('');

  const st = await page.evaluate(() => window.__npc.latency().bySource.reflex);
  console.log(`  n=${st.n} · p50=${st.p50} · p90=${st.p90} · max=${st.max} · ≤500ms ${st.ok}/${st.n}`);

  /* 阈值按目标次数算，不是写死 15 —— 否则文案会说"12 ≥ 15"这种自相矛盾的话。
   * headless 软渲染 3 fps 下识别率只有六成左右，按键不一定都产生样本。 */
  const need = Math.min(15, Math.max(6, Math.round(TARGET * 0.6)));
  check(st.n >= need, `手势样本够（${st.n} ≥ ${need}）`, `实际 ${st.n}`);
  check(st.p90 != null && st.p90 <= 500, `p90 ≤ 500 ms（实际 ${st.p90}）`);
  check(st.okRate >= 0.8, `达标率 ≥ 80%（实际 ${(st.okRate * 100).toFixed(0)}%）`);
}

/* ─────────── B. 位置反射 ─────────── */
console.log(`\n${BOLD}位置反射${RESET}（走近/退开，目标 ${TARGET} 次）`);
{
  let i = 0;
  let guard = 0;
  while (i < TARGET && guard < TARGET * 3) {
    guard += 1;
    // 贴近（触发 too_close），冷却 3 s 靠 waitFor 覆盖
    await page.evaluate(() => window.__npc.body.teleport(0, 0.6));
    await page.waitForTimeout(1200);
    // 退回（触发 backed_away 需要 >= 2.6 m）
    await page.evaluate(() => window.__npc.body.teleport(0, 2.9));
    await page.waitForTimeout(1200);
    // 回到中间，等冷却
    await page.evaluate(() => window.__npc.body.teleport(0, 1.6));
    await page.waitForTimeout(1000);
    i += 1;
    process.stdout.write(`\r  已往返 ${i}/${TARGET} 次…`);
  }
  console.log('');

  const st = await page.evaluate(() => window.__npc.latency().bySource.proximity);
  console.log(`  n=${st.n} · p50=${st.p50} · p90=${st.p90} · max=${st.max} · ≤500ms ${st.ok}/${st.n}`);

  const needP = Math.min(15, Math.max(6, Math.round(TARGET * 0.5)));
  check(st.n >= needP, `位置样本够（${st.n} ≥ ${needP}）`, `实际 ${st.n}`);
  check(st.p90 != null && st.p90 <= 500, `p90 ≤ 500 ms（实际 ${st.p90}）`);
  // 位置反射理论上只差一帧，p90 应该很低；不达标说明链路有问题
  check(st.p90 != null && st.p90 < 200, `位置反射 p90 < 200 ms（一帧级，实际 ${st.p90}）`);
}

/* ─────────── C. 总览 ─────────── */
console.log(`\n${BOLD}合计${RESET}`);
{
  const all = await page.evaluate(() => window.__npc.latency());
  const total = (all.bySource.reflex?.n ?? 0) + (all.bySource.proximity?.n ?? 0);
  console.log(`  现场控制样本总数：${total}（手势 ${all.bySource.reflex?.n ?? 0} + 位置 ${all.bySource.proximity?.n ?? 0}）`);
  check(total >= 30, `总样本 ≥ 30（这是"n 上到 30+"那条验收）`, `实际 ${total}`);
  check(pageErrors.length === 0, '页面全程无报错', pageErrors.slice(0, 2).join(' | '));

  // 面板两格都要有数
  const panel = await page.evaluate(() => {
    const el = document.getElementById('channels');
    if (!el) return {};
    const out = {};
    for (let i = 0; i < el.children.length; i += 2) out[el.children[i].textContent] = el.children[i + 1]?.textContent;
    return out;
  });
  // 面板只在调试面板展开时刷，这里不强求
  if (Object.keys(panel).length) {
    console.log(`  面板：${JSON.stringify(panel)}`);
  }
}

await browser.close();
await server.close();

console.log('');
if (failures.length) {
  console.log(`${RED}${failures.length} 项失败：${RESET}`);
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`${DIM}通过 ${pass} 项${RESET}`);
