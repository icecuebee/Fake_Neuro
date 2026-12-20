/**
 * H3 保真度测试：批量渲染盲测素材
 *
 * 跑：npm run h3:render
 *
 * 它做的事：
 *   读 ../research/h3/plans.json 里的 10 个真实计划，
 *   逐个播到「动作进行中」的两个时刻，截全身 + 上半身，
 *   输出到 ../research/h3/frames/。
 *
 * 三个刻意的设计：
 *   1. **只截 3D 画布，不截整个页面**。台词气泡是 DOM，如果截进去，
 *      旁观者读文字就知道答案了 —— 那测的就不是非语言表达，是阅读理解。
 *   2. 每个计划截两个时刻（约 0.55s 全身 / 0.81s 上半身），
 *      因为单帧容易把一个动态动作误读成另一个静态姿势。
 *   3. 播完等播放器自己结束（player.playing === false）再进下一个，
 *      否则上一个动作的释放残留会污染下一张图。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const H3_DIR = path.resolve(HERE, '../../research/h3');
const PLANS_FILE = path.join(H3_DIR, 'plans.json');
const FRAME_DIR = path.join(H3_DIR, 'frames');
const PORT = 5198;

/** 两次截图在同一动作曲线上的相对位置 */
const PHASE_FULL = 0.3;
const PHASE_UPPER = 0.75;

/** 通道的表现力权重：手臂 > 肩 > 躯干 > 头 */
const CH_WEIGHT = { arm_r: 3, arm_l: 3, arms: 3, shoulders: 2, torso: 1, head: 0 };

/**
 * 算出「这张图最该截哪一刻」。
 *
 * 不能固定截 0.5s：动作是瞬时脉冲，多段动作之间有死区
 * （比如 greeting 的 nod 在 0.5s 结束、tilt 在 0.56s 才开始，0.52s 截下来是中立姿势）。
 * 所以按计划自己的时间轴，挑最有表现力的那条事件，在它的曲线上取两个相位：
 *   早期（30%）—— 动作正在起来
 *   后期（75%）—— 动作到位
 * 摆动手势（wave 之类）只有两个相位才看得出位移，单帧会被读成「平举」。
 */
function peakEventOf(plan) {
  const tl = plan.timeline ?? [];
  if (!tl.length) return null;
  let best = tl[0];
  let bestScore = -Infinity;
  for (const ev of tl) {
    const dur = ev.dur ?? 1;
    const score = dur + (CH_WEIGHT[ev.ch] ?? 0) * 0.25;
    if (score > bestScore) {
      bestScore = score;
      best = ev;
    }
  }
  return best;
}

function phasesOf(plan) {
  const ev = peakEventOf(plan);
  if (!ev) return [300, 700];
  const t0 = ev.t0 ?? 0;
  const dur = ev.dur ?? 1;
  return [
    Math.round((t0 + dur * PHASE_FULL) * 1000),
    Math.round((t0 + dur * PHASE_UPPER) * 1000),
  ];
}

/**
 * 等到动画时钟走到 ms。
 * 不用 sleep：截图本身要花 50–150ms，用 sleep 会让第二张图的时刻漂掉。
 */
async function waitElapsed(page, ms) {
  await page
    .waitForFunction((m) => window.__npc.player.elapsedMs >= m, ms, { timeout: 8000 })
    .catch(() => {});
  return page.evaluate(() => Math.round(window.__npc.player.elapsedMs));
}

async function main() {
  const raw = JSON.parse(await fs.readFile(PLANS_FILE, 'utf8'));
  const items = raw.用例;
  if (!items?.length) throw new Error('plans.json 里没有用例');

  await fs.mkdir(FRAME_DIR, { recursive: true });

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
    viewport: { width: 600, height: 820 },
    deviceScaleFactor: 1.2,
  });

  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  await page.goto(url, { waitUntil: 'domcontentloaded' });

  try {
    await page.waitForFunction(() => window.__npc && window.__npc.rig, { timeout: 90_000 });
  } catch {
    await page.screenshot({ path: path.join(FRAME_DIR, 'FAILED-load.png') });
    console.error('模型加载超时，已存 FAILED-load.png');
    await browser.close();
    await server.close();
    process.exit(1);
  }

  // 关语音：headless 下 SpeechSynthesis 行为不稳定，且口型会干扰判断
  await page.evaluate(() => {
    document.getElementById('tts-toggle')?.click();
  });

  // 藏掉所有 DOM 覆盖层（对话栏 / 调试面板 / 加载层）。
  // 台词气泡会盖在画布底部，如果留着，旁观者读文字就知道答案了 ——
  // 那测的就不是非肢体表达，是阅读理解。
  await page.addStyleTag({
    content: '#dock, #debug, #boot, #app > aside { display: none !important; }',
  });

  await page.waitForTimeout(1000);

  const canvas = page.locator('canvas#view');
  const manifest = [];

  for (const item of items) {
    // 复位，避免上一项的姿势残留
    await page.evaluate(() => {
      window.__npc.rig.reset();
      window.__npc.stage.focus('full');
    });
    await page.waitForTimeout(200);

    await page.evaluate((p) => window.__npc.playPlan(p), item.plan);

    const [tA, tB] = phasesOf(item.plan);

    const actualA = await waitElapsed(page, tA);
    const fullFile = path.join(FRAME_DIR, `${item.id}-full.png`);
    await canvas.screenshot({ path: fullFile });

    await page.evaluate(() => window.__npc.stage.focus('upper'));
    const actualB = await waitElapsed(page, tB);
    const upperFile = path.join(FRAME_DIR, `${item.id}-upper.png`);
    await canvas.screenshot({ path: upperFile });

    // 切景别要重算相机，等它稳定再继续
    await page.evaluate(() => window.__npc.stage.focus('full'));

    // 等这一条播完（最多 6s），再给 300ms 让释放残留收干净
    await page
      .waitForFunction(() => !window.__npc.player.playing, { timeout: 6000 })
      .catch(() => {});
    await page.waitForTimeout(300);

    manifest.push({
      id: item.id,
      full: path.basename(fullFile),
      upper: path.basename(upperFile),
      计划时刻ms: [tA, tB],
      实际时刻ms: [actualA, actualB],
    });
    console.log(`已保存 ${item.id}（计划 ${tA}/${tB}ms，实际 ${actualA}/${actualB}ms）`);
  }

  await fs.writeFile(
    path.join(FRAME_DIR, 'manifest.json'),
    JSON.stringify(
      {
        生成时间: new Date().toISOString(),
        相位: { 全身: PHASE_FULL, 上半身: PHASE_UPPER },
        帧: manifest,
      },
      null,
      2,
    ),
  );

  if (errors.length) {
    console.log('\n=== 页面错误 ===');
    for (const e of errors.slice(0, 10)) console.log('  ' + e);
  } else {
    console.log('\n=== 页面错误 === 无');
  }

  await browser.close();
  await server.close();
  console.log(`\n完成：${manifest.length} 组，共 ${manifest.length * 2} 张，输出到 ${FRAME_DIR}`);
}

main().catch((e) => {
  console.error('渲染失败：', e);
  process.exit(1);
});
