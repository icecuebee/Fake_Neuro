/**
 * S4 · T2 2AFC 刺激渲染
 *
 * 跑：npm run t2:render
 *
 * 读 ../research/h3/t2/pairs.json，为每一组的 A/B 两版各截三帧，
 * 输出到 ../research/h3/t2/frames-t2/。
 *
 * 四条刻意的设计：
 *   1. **关掉头颈跟踪**（rig.setHeadTurn(false)）。否则「视线追玩家」会盖掉
 *      timeline 里的 head 通道（look_away / tilt / shake），两版的差别被吃掉，
 *      测的就不是动作词表了。这里要的是"这个动作本身长什么样"。
 *   2. **两版用同一组绝对时刻**（400 / 900 / 1400 ms）。按各自峰值取样会让
 *      两版采到不同的瞬间，比较就不公平了。
 *   3. **只截 3D 画布**。台词气泡、面板都是 DOM，截进去等于把答案写脸上。
 *   4. **只截上半身**。态度差别主要在肩/臂/头，全身景别人太小，60 px 高的
 *      手臂位移在缩略图里看不出来。
 *
 * 三帧而不是一帧：单帧会把"正在抬手"截成"平举"，把"摇头中间"截成"偏头"。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const T2_DIR = path.resolve(HERE, '../../research/h3/t2');
const PAIRS_FILE = path.join(T2_DIR, 'pairs.json');
const FRAME_DIR = path.join(T2_DIR, 'frames-t2');
const PORT = 5197;

/** 与 viewpoint 无关的常量：截图上肢，四帧 */
const VIEW = 'upper';

/**
 * 软渲染下主循环约 3–8 fps，`player.elapsedMs` 是按帧累加的，
 * 所以"模拟时间"比墙上时间慢，而 canvas.screenshot() 又要 200ms 左右。
 * 实测：在 elapsed >= t 之后立刻按快门，画面落在 t + 100~150ms。
 * 这不是可以靠减常量修掉的（减多了就落到动作起手前），
 * 所以做法是**把采样点选在动作保持段**，让 ±150ms 的漂移落在平台里，
 * 并把实测时刻一起写进 manifest，让读数据的人知道每一帧到底是什么时候。
 */
const CAPTURE_LAG_MS = 0;

async function waitElapsed(page, ms) {
  const target = Math.max(0, ms - CAPTURE_LAG_MS);
  await page
    .waitForFunction((m) => window.__npc.player.elapsedMs >= m, target, { timeout: 12000 })
    .catch(() => {});
  return page.evaluate(() => Math.round(window.__npc.player.elapsedMs));
}

/** 把 pairs.json 的一组 + 版本拼成一份合法计划（共享字段逐字相同） */
function planOf(group, ver, shared) {
  return {
    turn_id: 0,
    intent: `T2 · ${group.id} · ${ver}`,
    self_check: { want_to_convey: group.态度对 },
    utterance: { text: group.台词, prosody: shared.prosody },
    timeline: group.版本[ver].timeline,
    gaze: shared.gaze,
    expression: shared.expression,
  };
}

function gitHash() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: HERE, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'unknown';
  }
}

async function main() {
  const lib = JSON.parse(await fs.readFile(PAIRS_FILE, 'utf8'));
  const groups = lib.组 ?? [];
  if (!groups.length) throw new Error('pairs.json 里没有「组」');

  const times = lib.采样?.时刻ms ?? [400, 900, 1400];
  const shared = lib.共享 ?? {};
  const view = lib.采样?.景别 ?? VIEW;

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

  // 横屏画幅：upper 景别的 dist 取 max(高度约束, 宽度约束)。
  // 竖屏时宽度约束会把相机推远，结果"上半身"变成了全身照 —— 14° 偏头根本看不见。
  const page = await browser.newPage({
    viewport: { width: 900, height: 620 },
    deviceScaleFactor: 1.2,
  });

  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  await page.goto(url, { waitUntil: 'domcontentloaded' });

  try {
    await page.waitForFunction(() => window.__npc && window.__npc.rig, { timeout: 120_000 });
  } catch {
    await page.screenshot({ path: path.join(FRAME_DIR, 'FAILED-load.png') });
    console.error('模型加载超时，已存 FAILED-load.png');
    await browser.close();
    await server.close();
    process.exit(1);
  }

  // 关语音；藏掉所有 DOM 覆盖层
  await page.evaluate(() => document.getElementById('tts-toggle')?.click());
  await page.addStyleTag({
    content: '#dock, #debug, #boot, #app > aside { display: none !important; }',
  });

  // 关键：关掉头颈跟踪，让 timeline 的 head 通道原样呈现
  // 同时藏掉玩家角色 —— 两具等身人形同框会让被试分不清在看谁
  await page.evaluate(() => {
    window.__npc.rig.setHeadTurn(false);
    window.__npc.setAttentionGate(false);
    window.__npc.setHuman(false);
    // idle 也冻住：呼吸/眨眼/微跳的相位跟着绝对时钟走，两次录制必然不同步。
    // 那不是态度差异，是噪声，还会给被试一个与问题无关的线索（"眼睛闭着"）。
    window.__npc.setIdle(false);
    // 地面视野扇形是调试图层：一块蓝色地面会压在剪影上，也会让被试以为
    // 地上的线和"她能不能看见你"有关（其实那是运行时状态，不是刺激的一部分）。
    window.__npc.setFovFan(false);
  });
  await page.waitForTimeout(800);

  const canvas = page.locator('canvas#view');
  const manifest = [];

  for (const group of groups) {
    for (const ver of ['A', 'B']) {
      const spec = group.版本?.[ver];
      if (!spec) throw new Error(`${group.id} 缺版本 ${ver}`);

      await page.evaluate((v) => {
        window.__npc.rig.reset();
        window.__npc.rig.setHeadTurn(false);
      }, view);
      await page.waitForTimeout(180);

      const res = await page.evaluate((p) => window.__npc.playPlan(p), planOf(group, ver, shared));
      if (res && res.plan === null) {
        throw new Error(`${group.id}/${ver} 计划不合法：${JSON.stringify(res.errors)}`);
      }

      // 景别必须在 playPlan 之后再说一次：启动时 applyViz 会把它推回 wide/full，
      // 而 wide 是"两具人形"的远景，人只占画高一半，14° 偏头根本看不见。
      await page.evaluate((v) => window.__npc.stage.focus(v), view);
      await page.waitForTimeout(220);

      const files = [];
      const actual = [];
      for (let i = 0; i < times.length; i++) {
        const t = await waitElapsed(page, times[i]);
        // 每次截图前再钉一次景别，防止中途被 UI 刷新推回去
        await page.evaluate((v) => window.__npc.stage.focus(v), view);
        await page.waitForTimeout(60);
        const file = path.join(FRAME_DIR, `${group.id}-${ver}-${i + 1}.png`);
        await canvas.screenshot({ path: file });
        files.push(path.basename(file));
        actual.push(t);
      }

      // 等这一条播完再进下一条，避免释放残留
      await page
        .waitForFunction(() => !window.__npc.player.playing, { timeout: 8000 })
        .catch(() => {});
      await page.waitForTimeout(260);

      manifest.push({
        pair: group.id,
        version: ver,
        label: spec.标签,
        files,
        计划时刻ms: times,
        实际时刻ms: actual,
      });
      console.log(`  ${group.id}/${ver}（${spec.标签}）→ ${actual.join('/')}ms`);
    }
  }

  await page.evaluate(() => window.__npc.rig.setHeadTurn(true)).catch(() => {});

  await fs.writeFile(
    path.join(FRAME_DIR, 'manifest.json'),
    JSON.stringify(
      {
        生成时间: new Date().toISOString(),
        git: gitHash(),
        协议: lib.协议,
        版本: lib.版本,
        景别: view,
        相位: times,
        帧: manifest,
      },
      null,
      2,
    ),
  );

  if (errors.length) {
    console.log('\n=== 页面错误 ===');
    for (const e of errors.slice(0, 10)) console.log(' ', e);
  }

  await browser.close();
  await server.close();
  console.log(`\n完成：${manifest.length} 个版本 → ${FRAME_DIR}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
