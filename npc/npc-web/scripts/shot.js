/**
 * 自动截图 QA
 *
 * 跑：npm run shot            生成全部动作 + 表情对照表
 *     npm run shot -- --only=wave,nod
 *
 * 为什么需要这个：
 *   H3 保真度（「旁观者能不能看出她想表达什么」）只能看画面判断。
 *   而一个一个手动调动作后再看，一天也就看十几次。
 *   这个脚本一次把 20 个 token 全部摆成同一个角度截下来，
 *   像武术教材的分镜图，一眼就能发现「shake 看着像摇头吗」。
 *
 * 用法要点：
 *   - 起一个真实的 vite 服务，用 Playwright 的 Chromium（SwiftShader 软渲染）
 *   - 每个动作摆到曲线平台期再截图（不是随机时间点）
 *   - 顺手把 console 里的告警和坐标系探测结果打出来
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { GESTURES } from '../src/compile/gestures.js';
import { EMOTIONS } from '../src/compile/emotions.js';

const OUT_DIR = path.resolve('shots');
const PORT = 5199;

const argv = process.argv.slice(2);
const onlyArg = argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg
  ? onlyArg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean)
  : null;

/** 动作平台期大约在曲线的这一段 */
const PLATEAU = 0.55;

/** 这些 token 的手臂细节需要近景才能判断 */
const ARM_TOKENS = new Set([
  'wave', 'wave_left', 'raise_hand', 'palm_up', 'point_forward',
  'hand_chest', 'scratch_head', 'thumbs_up', 'hands_clasp', 'shrug',
]);

function makePlan(token) {
  const def = GESTURES[token];
  return {
    turn_id: 1,
    intent: `单动作对照：${token}`,
    self_check: { want_to_convey: [token] },
    // 台词留空：对照表里不要出现口型，否则判断动作时会被嘴分心
    utterance: { text: '', prosody: { rate: 1, pitch_shift: 0, volume: 0.9 } },
    timeline: [{ t0: 0, dur: 1.6, ch: def.ch, sem: token, amp: 'medium' }],
    gaze: [{ t0: 0, dur: 2.2, target: 'player' }],
    expression: [{ t0: 0, dur: 2.2, emotion: 'neutral', intensity: 0.9 }],
  };
}

function makeEmotionPlan(emotion) {
  return {
    turn_id: 2,
    intent: `表情对照：${emotion}`,
    self_check: { want_to_convey: [emotion] },
    utterance: { text: '', prosody: { rate: 1, pitch_shift: 0, volume: 0.9 } },
    timeline: [],
    gaze: [{ t0: 0, dur: 2.4, target: 'player' }],
    expression: [{ t0: 0, dur: 2.4, emotion, intensity: 1 }],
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
    viewport: { width: 760, height: 1040 },
    deviceScaleFactor: 1.5,
  });

  const logs = [];
  const errors = [];
  page.on('console', (m) => {
    const text = `${m.type()}: ${m.text()}`;
    logs.push(text);
    if (m.type() === 'error') errors.push(text);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  await page.goto(url, { waitUntil: 'domcontentloaded' });

  // 等 VRM 加载完 + rig 建立
  try {
    await page.waitForFunction(() => window.__npc && window.__npc.rig, { timeout: 90_000 });
  } catch (e) {
    await page.screenshot({ path: path.join(OUT_DIR, 'FAILED-load.png') });
    console.error('模型加载超时。截图已保存到 shots/FAILED-load.png');
    console.error('控制台输出：\n' + logs.join('\n'));
    await browser.close();
    await server.close();
    process.exit(1);
  }

  // 关掉语音，让口型走文本时间轴；也避免 headless 下语音 API 的怪行为
  await page.evaluate(() => {
    document.getElementById('tts-toggle')?.click();
  });

  // 收起感知可视化（玩家胶囊 + 视野线框）。
  // 这套图是判断动作保真度用的，画面上多一具人和一个锥只会干扰判断。
  await page.keyboard.press('p');

  await page.waitForTimeout(1200);

  /* ── 诊断信息 ── */
  const diag = await page.evaluate(() => {
    const n = window.__npc;
    return {
      frameSource: n.rig.frame.source,
      forward: n.rig.frame.forward.toArray().map((v) => +v.toFixed(3)),
      right: n.rig.frame.right.toArray().map((v) => +v.toFixed(3)),
      missing: n.rig.frame.missing,
      expressions: [...n.rig.availableExpressions],
      hasMouth: n.rig.hasMouth,
      avatarInfo: document.getElementById('avatar-info')?.textContent?.slice(0, 400),
    };
  });
  console.log('\n=== 坐标系 ===');
  console.log(`  探测来源: ${diag.frameSource}`);
  console.log(`  forward : ${JSON.stringify(diag.forward)}`);
  console.log(`  right   : ${JSON.stringify(diag.right)}`);
  console.log(`  缺骨    : ${diag.missing.length ? diag.missing.join(', ') : '无'}`);
  console.log(`  表情通道: ${diag.expressions.length} 个`);
  console.log(`  口型可用: ${diag.hasMouth ? '是' : '否'}`);

  /* ── T-pose 参考（对照「是我的旋转错了，还是模型本来就这样」） ── */
  await page.evaluate(() => window.__npc.tpose());
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT_DIR, '-1-tpose.png') });
  await page.evaluate(() => {
    window.__npc.setFreeze(false);
    window.__npc.stage.focus('full');
  });
  await page.waitForTimeout(500);
  console.log('已保存 -1-tpose.png');

  /* ── idle 对照 ── */
  await page.screenshot({ path: path.join(OUT_DIR, '00-idle.png') });
  await page.evaluate(() => window.__npc.stage.focus('upper'));
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(OUT_DIR, '00b-idle-upper.png') });
  await page.evaluate(() => window.__npc.stage.focus('face'));
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(OUT_DIR, '00c-idle-face.png') });
  await page.evaluate(() => window.__npc.stage.focus('full'));
  console.log('已保存 00-idle / 00b-idle-upper / 00c-idle-face.png');

  /* ── 动作对照表 ── */
  const tokens = Object.keys(GESTURES).filter((t) => !ONLY || ONLY.includes(t));
  let i = 0;
  for (const token of tokens) {
    i++;
    const plan = makePlan(token);
    await page.evaluate((p) => {
      window.__npc.playPlan(p);
    }, plan);

    // 摆到平台期：dur 1.6s 的 PLATEAU 处
    await page.waitForTimeout(Math.round(1.6 * PLATEAU * 1000));

    const file = path.join(OUT_DIR, `g${String(i).padStart(2, '0')}-${token}.png`);
    await page.screenshot({ path: file });
    console.log(`已保存 ${path.basename(file)}`);

    // 手臂类动作额外补一张上半身近景 —— 全身图上看不清手势细节
    if (ARM_TOKENS.has(token)) {
      await page.evaluate(() => window.__npc.stage.focus('upper'));
      await page.waitForTimeout(200);
      const close = path.join(OUT_DIR, `g${String(i).padStart(2, '0')}-${token}-upper.png`);
      await page.screenshot({ path: close });
      await page.evaluate(() => window.__npc.stage.focus('full'));
      console.log(`已保存 ${path.basename(close)}`);
    }

    // 让动作收完，避免连续截图时残留
    await page.waitForTimeout(900);
  }

  /* ── 表情对照表（用面部近景，全身图看不清脸） ── */
  const emotions = Object.keys(EMOTIONS).filter((e) => !ONLY || ONLY.includes(e));
  if (!ONLY) {
    await page.evaluate(() => window.__npc.stage.focus('face'));
    await page.waitForTimeout(300);

    let j = 0;
    for (const emotion of emotions) {
      j++;
      await page.evaluate((p) => {
        window.__npc.playPlan(p);
      }, makeEmotionPlan(emotion));
      await page.waitForTimeout(900);
      const file = path.join(OUT_DIR, `e${String(j).padStart(2, '0')}-${emotion}.png`);
      await page.screenshot({ path: file });
      console.log(`已保存 ${path.basename(file)}`);
      await page.waitForTimeout(400);
    }
    await page.evaluate(() => window.__npc.stage.focus('full'));
  }

  /* ── 调试面板 ── */
  // F2 打开面板（D 已经让给 WASD 的"右"了），并把感知可视化打开看一帧
  await page.keyboard.press('p');
  await page.keyboard.press('F2');
  await page.waitForTimeout(400);
  await page.fill('#input', '真的吗，你确定？');
  await page.press('#input', 'Enter');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(OUT_DIR, '99-debug.png') });
  console.log('已保存 99-debug.png');

  const planState = await page.evaluate(() => ({
    planErrors: document.getElementById('plan-errors')?.textContent,
    recordCount: document.getElementById('record-count')?.textContent,
    plan: document.getElementById('plan-json')?.textContent?.slice(0, 600),
  }));
  console.log('\n=== 一次真实回合 ===');
  console.log(planState.planErrors);
  console.log(planState.recordCount);

  if (errors.length) {
    console.log('\n=== 页面错误 ===');
    for (const e of errors) console.log('  ' + e);
  } else {
    console.log('\n=== 页面错误 === 无');
  }

  // 挑几条有用的日志
  const interesting = logs.filter((l) =>
    /frame|expressions|selfcheck|compile|vrm|warn/i.test(l),
  );
  if (interesting.length) {
    console.log('\n=== 关键日志 ===');
    for (const l of interesting.slice(0, 20)) console.log('  ' + l);
  }

  await browser.close();
  await server.close();
}

main().catch(async (e) => {
  console.error('截图任务失败：', e);
  process.exit(1);
});
