/**
 * M2 验收脚本：把"看不见"这件事拍下来
 *
 * 跑：node scripts/m2-shot.js
 * 产出：shots/m2-*.png + 一张控制台表格（位置 → visibility / seen / attended）
 *
 * 为什么不能只靠单测：
 *   check-gate.js 证明了数学成立，check-m2.js 证明了遮挡查询接对了，
 *   但两者都没证明**浏览器里真的跑起来**了 ——
 *   眼睛坐标取没取到、实体喂没喂进去、面板写没写对，只有真跑一遍才知道。
 *
 * 这个脚本用的全是真实输入（键盘走位）+ 真实门控帧（__npc.perception），
 * 只有"站到某个确定位置"用了 teleport —— 按住 W 三秒不可复现。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const OUT_DIR = path.resolve('shots');
const PORT = 5197;

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';

let pass = 0;
const failures = [];
function check(cond, msg) {
  if (cond) pass += 1;
  else failures.push(msg);
  return cond;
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
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-lcd-text'],
  });
  const page = await browser.newPage({ viewport: { width: 1180, height: 780 }, deviceScaleFactor: 1.4 });

  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__npc && window.__npc.rig && window.__npc.perception, null, {
    timeout: 90_000,
  });

  // 打开面板（F2），语音关掉（headless 下 SpeechSynthesis 行为不可控）
  await page.keyboard.press('F2');
  await page.evaluate(() => document.getElementById('tts-toggle')?.click());
  await page.waitForTimeout(900);

  /**
   * ⚠ 这个脚本全程**关掉头颈跟踪**（S1b）。
   *
   * M2 验收的是「视野锥的几何」：站在 34° 是余光、89° 是余光、135° 是视野外 ——
   * 这些数字的前提是锥体朝她的**正前方**。
   *
   * 2026-11-25 之后门控的 `forward` 跟着头颈转（"视野跟着头走"），
   * 默认状态下她会把头转向你，34° / 68° 会真的变成"看清" ——
   * 那是**另一件事**（见 `scripts/gaze-follow-shot.js` 的对照图），
   * 混在一起测，就没有任何一条断言能说明锥体本身是对的了。
   *
   * 一个测几何，一个测行为，分开拍。
   */
  await page.evaluate(() => window.__npc.rig.setHeadTurn(false));
  // 只等固定 300ms 不够：关头颈时 headTurn 立刻归零，但门控读的是
  // `rig.lastYaw`，要等下一帧 `rig.apply` 才写成 0。软渲染帧时间本来就有
  // 300–500ms（地上多了两块扇形之后更慢），固定 sleep 会读到"头还偏着"的
  // 那一帧。和 gaze-follow-shot 同一套判据：等 lastYaw 归零 + 门控跑过两帧。
  async function settleGate() {
    const tick0 = await page.evaluate(() => window.__npc.perception?.tick ?? 0);
    await page
      .waitForFunction(
        ([t]) => window.__npc.rig.headYaw === 0 && (window.__npc.perception?.tick ?? 0) >= t + 2,
        [tick0],
        { timeout: 15000 },
      )
      .catch(() => {});
  }
  await settleGate();
  /**
   * 还要清一次滞回。
   *
   * 门控的精看锥是施密特触发器：进来用 30°、出去要 40°（`exitMarginH`）。
   * 页面刚加载那几秒她会把头转向你，你可能已经"进过"精看锥；关口颈之后
   * 头回到正前方，物理角 32.6° 明明在锥外，`inFov` 却还锁着 —— 于是这一格
   * 读出 `clear`（还会顺带 attended=true）。
   *
   * 这一节要测的是**锥体的几何**:33° 是余光、89° 是余光、135° 是视野外,
   * 前提是"从零开始判一次"。所以清掉滞回再读,不是放宽判据。
   */
  await page.evaluate(() => window.__npc.gate.reset());
  await page.waitForTimeout(300);
  await settleGate();

  /** 读一帧感知结果（同时读面板上的文字，确认 UI 和 gate 一致） */
  async function peek(label) {
    const data = await page.evaluate(() => {
      const f = window.__npc.perception;
      const e = f.entities[0];
      return {
        visibility: e.visibility,
        seen: e.seen,
        attended: e.attended,
        heard: e.heard,
        distance: e.distance,
        h: e.angle.h,
        v: e.angle.v,
        occluded: e.occludedRatio,
        salience: e.salience,
        memory: f.memory.map((m) => ({ id: m.id, age: m.age })),
        tick: f.tick,
        panelText: document.getElementById('perception-entities')?.textContent ?? '',
        eventText: document.getElementById('perception-events')?.textContent ?? '',
      };
    });
    console.log(
      `  ${label.padEnd(16)} ${data.visibility.padEnd(11)} seen=${String(data.seen).padEnd(5)} ` +
        `att=${String(data.attended).padEnd(5)} ${data.distance.toFixed(2)}m ` +
        `h=${data.h.toFixed(1)}° v=${data.v.toFixed(1)}° 挡=${Math.round(data.occluded * 100)}%` +
        (data.heard ? ' ♪' : ''),
    );
    return data;
  }

  async function shot(name) {
    await page.screenshot({ path: path.join(OUT_DIR, name) });
  }

  /**
   * 挪到某个位置，并**等到门控真的算过一帧**。
   *
   * 不能用固定 200ms —— 软件渲染下 rAF 只有 5~6 fps，
   * 固定等待会读到上一帧的结论（这次就抓到了：9 m 外读出了 2.40 m）。
   * 等 tick 增长才是真的同步，否则测的是一段旧数据。
   */
  const place = async (x, z) => {
    const t0 = await page.evaluate(() => window.__npc.perception?.tick ?? 0);
    await page.evaluate(([px, pz]) => window.__npc.body.teleport(px, pz), [x, z]);
    await page.waitForFunction((t) => (window.__npc.perception?.tick ?? 0) > t + 1, t0, { timeout: 5000 });
  };

  /**
   * 先退到背后（视野外）再走到目标 → 每次都用**入口阈值**判定。
   * 不这么做的话，上一站如果刚好在精看锥里，滞回会把 33° 也算成"看清"。
   * 这不是 bug，是设计；测的时候要分开测"连续走"和"从外面进来"。
   */
  const placeFresh = async (x, z) => {
    await place(0, -2.0);
    await place(x, z);
  };

  console.log('\n=== 1. 出生状态（右前 33°）===');
  let s = await peek('出生');
  check(s.visibility === 'peripheral', `出生点应为 peripheral，实际 ${s.visibility}`);
  check(s.seen === true, '出生点应 seen=true（余光里有人）');
  check(s.attended === false, '出生点不应 attended（没被注意）');
  check(s.panelText.includes('余光'), '面板应显示「余光」，实际：' + s.panelText.slice(0, 40));
  await shot('m2-1-spawn.png');

  console.log('\n=== 2. 走位（真键盘，按人物朝向）===');
  {
    const before = await page.evaluate(() => {
      const b = window.__npc.body;
      return { x: b.pos.x, z: b.pos.z, yaw: b.yaw };
    });
    await page.keyboard.down('w');
    await page.waitForTimeout(1500);
    await page.keyboard.up('w');
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => {
      const b = window.__npc.body;
      return { x: b.pos.x, z: b.pos.z, speed: b.speed, yaw: b.yaw };
    });
    const dx = after.x - before.x;
    const dz = after.z - before.z;
    const moved = Math.hypot(dx, dz);
    // 角色相对：W 沿 forwardOf(yaw) = (sin yaw, cos yaw) 走，不再是固定 −Z。
    // 用点积判方向，别写死 z 变小 —— 出生朝向是 75°（面向她的取景值），
    // 按 W 本来就该往 +X 偏 +Z 走。
    const along = dx * Math.sin(before.yaw) + dz * Math.cos(before.yaw);
    console.log(
      `  按 W 1.5s：(${before.x.toFixed(2)}, ${before.z.toFixed(2)}) → (${after.x.toFixed(2)}, ${after.z.toFixed(2)})  ` +
        `位移 ${moved.toFixed(2)}m · 朝向 ${(before.yaw * 180 / Math.PI).toFixed(0)}° · 沿朝向分量 ${along.toFixed(2)}m`,
    );
    // 软件渲染下 rAF 只有 5~6 fps，而每帧 dt 被夹到 0.05s
    //（夹 dt 是为了动作不瞬移），所以位移会明显小于"1.9 m/s × 1.5 s"。
    // 这条断言只证明"按键真的驱动了位移、方向对"，不证明速度数值。
    check(moved > 0.35, `按 W 应走出 >0.35m，实际 ${moved.toFixed(2)}m`);
    check(along > 0.3, `W 应沿人物朝向前进（沿朝向分量 >0.3m），实际 ${along.toFixed(2)}m`);
    check(along / moved > 0.9, `W 不该横着走，实际沿朝向占比 ${(along / moved).toFixed(2)}`);
    check(Math.abs(after.yaw - before.yaw) < 0.01, '单按 W 不该改变朝向（转身只归 A/D）');
  }

  console.log('\n=== 3. 打字时不能走位 / 转身（焦点在输入框）===');
  {
    await page.click('#input');
    const before = await page.evaluate(() => {
      const b = window.__npc.body;
      return { x: b.pos.x, z: b.pos.z, yaw: b.yaw };
    });
    await page.keyboard.down('w');
    await page.keyboard.down('a');
    await page.waitForTimeout(500);
    await page.keyboard.up('w');
    await page.keyboard.up('a');
    const after = await page.evaluate(() => {
      const b = window.__npc.body;
      return { x: b.pos.x, z: b.pos.z, yaw: b.yaw };
    });
    const moved = Math.hypot(after.x - before.x, after.z - before.z);
    console.log(`  输入框聚焦时按 W+A：位移 ${moved.toFixed(3)}m · 朝向变化 ${((after.yaw - before.yaw) * 180 / Math.PI).toFixed(1)}°`);
    check(moved < 0.01, '输入框聚焦时按 W 不应该移动玩家');
    check(Math.abs(after.yaw - before.yaw) < 0.01, '输入框聚焦时按 A 不应该转身');
    await page.fill('#input', '');
    await page.evaluate(() => document.getElementById('input').blur());
    await page.waitForTimeout(150);
  }

  console.log('\n=== 4. 六档可见性（从视野外走进来，用入口阈值）===');
  await placeFresh(0, 1.5);
  s = await peek('正前 1.5m');
  check(s.visibility === 'clear' && s.attended === true, '正前 1.5m 应 clear + attended');
  await shot('m2-2-front.png');

  await placeFresh(0.9, 1.35);
  s = await peek('左前 34°');
  check(s.visibility === 'peripheral' && s.seen === true, `左前 34° 应 peripheral + seen，实际 ${s.visibility}`);

  await placeFresh(1.5, 0.6); // 约 68°
  s = await peek('左前 68°');
  check(s.visibility === 'peripheral', `左前 68° 应 peripheral，实际 ${s.visibility}`);

  await placeFresh(2.2, 0.05); // 约 89°
  s = await peek('正左 89°');
  check(s.visibility === 'peripheral', `正左 89° 应 peripheral，实际 ${s.visibility}`);
  await shot('m2-3-side.png');

  // 89 → 91：连续移动时滞回生效，不该翻脸
  await place(2.4, -0.05); // 约 91.2°
  s = await peek('89→91°');
  check(
    s.visibility === 'peripheral' && s.seen === true,
    `89→91° 应因滞回仍是 peripheral，实际 ${s.visibility}（这条挂了说明 exitMargin 没生效）`,
  );

  // 135° 已经远超"进 90 + 余量 10"，必须出去
  await place(3.0, -3.0);
  s = await peek('左后 135°');
  check(s.visibility === 'out_of_fov', `135° 应 out_of_fov，实际 ${s.visibility}`);

  await place(0, -2.0);
  s = await peek('正后方');
  check(s.visibility === 'out_of_fov' && s.seen === false, '正后方应 out_of_fov');
  await shot('m2-4-behind.png');

  // 从背后（已经判定为 out）直接到 91°：没有"上一帧在内"的状态，
  // 所以用的是 90° 的入口阈值 → 出去。滞回只在连续移动时保护，不会永远放宽。
  await place(2.4, -0.05);
  s = await peek('背后→91°');
  check(s.visibility === 'out_of_fov', `从背后直接到 91° 应 out_of_fov，实际 ${s.visibility}`);

  await place(0.5, 9.0); // 被场地边界夹到 8.6 m，已经超过 maxDist 8
  s = await peek('8.6m 外');
  check(s.visibility === 'too_far' && s.seen === false, `8.6m 外应 too_far，实际 ${s.visibility} ${s.distance}m`);

  await place(0.15, 0.2);
  s = await peek('贴脸 0.27m');
  check(s.visibility === 'too_close', `贴脸应 too_close，实际 ${s.visibility}`);

  console.log('\n=== 5. 听觉穿透视野（背后喊话）===');
  {
    await place(0, -2.0);
    await page.waitForTimeout(300);
    await page.click('#shout');
    await page.waitForTimeout(260);
    s = await peek('背后喊话');
    check(s.visibility === 'out_of_fov', '背后喊话时视觉仍应 out_of_fov（只有耳朵到）');
    check(s.heard === true, '背后喊话应 heard=true');
    check(/听见/.test(s.eventText), '事件栏应出现「听见」，实际：' + s.eventText.slice(-60));
    await shot('m2-5-shout.png');
  }

  console.log('\n=== 6. 遮挡（打开隔断，扫出一个 partial）===');
  {
    await page.check('#wall-toggle');
    await page.waitForTimeout(200);

    await place(2.6, 3.0);
    s = await peek('墙后 4.0m');
    check(
      s.visibility === 'occluded' || s.visibility === 'partial',
      `墙后应 occluded/partial，实际 ${s.visibility}`,
    );
    await shot('m2-6-wall-occluded.png');

    // 沿着墙的边缘扫，找"只挡住一部分"的位置（partial 是这个 demo 里最容易做丢的一档）
    let found = null;
    for (let x = 1.0; x <= 3.2; x += 0.2) {
      await place(x, 3.2);
      const t = await peek(`扫 x=${x.toFixed(1)}`);
      if (t.visibility === 'partial') {
        found = { x, t };
        break;
      }
    }
    if (found) {
      check(true, '');
      await shot('m2-7-wall-partial.png');
      console.log(`  → partial 出现在 x=${found.x.toFixed(1)}，挡 ${Math.round(found.t.occluded * 100)}%`);
    } else {
      failures.push('扫遍墙边没找到 partial（可能挡得太彻底，或探针高度不对）');
      console.log('  → 没扫到 partial');
    }

    // 关掉墙，同一个位置必须恢复成看得见 —— 证明是墙在挡，不是别的
    await place(2.6, 3.0);
    const withWall = await peek('墙开');
    await page.uncheck('#wall-toggle');
    await page.waitForTimeout(250);
    const noWall = await peek('墙关');
    check(
      withWall.visibility !== noWall.visibility,
      `开关墙应改变可见性，实际 ${withWall.visibility} → ${noWall.visibility}`,
    );
    check(noWall.seen === true, '关掉墙后同位置应看得见');
  }

  console.log('\n=== 7. 记忆：走开 5s 还在，9s 不在 ===');
  {
    await place(0, 1.4);
    await page.waitForTimeout(300);
    await place(0, -2.0); // 走到背后（离开视野）
    await page.waitForTimeout(800);
    let m = await peek('刚走开');
    check(m.memory.length === 1, `刚走开应有 1 条记忆，实际 ${m.memory.length}`);

    await page.waitForTimeout(4200); // 累计约 5s
    m = await peek('走开 5s');
    check(m.memory.length === 1 && m.memory[0].age > 4, `5s 时应仍在记忆里，实际 ${JSON.stringify(m.memory)}`);

    await page.waitForTimeout(4500); // 累计约 9.5s，超过 TTL 8s
    m = await peek('走开 9.5s');
    check(m.memory.length === 0, `9.5s 时记忆应过期，实际 ${JSON.stringify(m.memory)}`);
    await shot('m2-8-memory-gone.png');
  }

  console.log('\n=== 8. 面板与门控一致 ===');
  {
    await place(0, 1.4);
    await page.waitForTimeout(250);
    const d = await peek('正前 1.5m');
    check(d.panelText.includes('看清'), '面板应显示「看清」');
    check(d.panelText.includes('seen'), '面板应显示 seen 标记');
    check(d.panelText.includes('attended'), '面板应显示 attended 标记');
  }

  console.log('\n=== 9. 门控节拍：12.5 Hz 与渲染帧率解耦 ===');
  {
    // 关键不变量不是"跑到 12.5 Hz"，而是 **不会比渲染快**：
    // 门控每帧最多推进一次，所以 hz = min(12.5, rAF fps)。
    // 软件渲染下 fps 只有 5~6，这一条能同时证明"解耦"和"没有偷偷每帧跑"。
    const stats = await page.evaluate(async () => {
      const n = window.__npc;
      const tick0 = n.perception.tick;
      let frames = 0;
      const t0 = performance.now();
      await new Promise((resolve) => {
        const step = () => {
          frames += 1;
          if (performance.now() - t0 < 2000) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
      const ms = performance.now() - t0;
      return { frames, ticks: n.perception.tick - tick0, ms };
    });
    const fps = (stats.frames / stats.ms) * 1000;
    const hz = (stats.ticks / stats.ms) * 1000;
    const expect = Math.min(12.5, fps);
    console.log(`  rAF ${fps.toFixed(1)} fps · 门控 ${hz.toFixed(1)} Hz · 期望 ${expect.toFixed(1)} Hz`);
    check(Math.abs(hz - expect) < 1.5, `门控应 = min(12.5, fps) ≈ ${expect.toFixed(1)}Hz，实测 ${hz.toFixed(1)}Hz`);
    check(hz <= 13, `门控不能跑得比 12.5Hz 快，实测 ${hz.toFixed(1)}Hz`);
  }

  await shot('m2-9-panel.png');

  console.log('\n' + '='.repeat(52));
  if (errors.length) {
    console.log(`${RED}页面错误${RESET}`);
    for (const e of errors.slice(0, 6)) console.log('  ' + e);
  } else {
    console.log(`${DIM}页面错误：无${RESET}`);
  }

  if (failures.length) {
    console.log(`${RED}✗ ${failures.length} 项不符${RESET} / 通过 ${pass} 项`);
    for (const f of failures) console.log(`${RED}  · ${f}${RESET}`);
    process.exitCode = 1;
  } else {
    console.log(`${GREEN}✓ 全部符合${RESET}（${pass} 项）`);
  }

  await browser.close();
  await server.close();
}

main().catch(async (e) => {
  console.error('M2 验收失败：', e);
  process.exit(1);
});
