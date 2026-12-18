/**
 * 玩家人形端到端验收：把胶囊换成第二具 VRM 之后，画面里真的有两个人在动
 *
 * 验的不是"场景里多了一个模型"（那看一眼截图就行），而是四件容易悄悄坏掉的事：
 *   ① 两具 VRM 是**独立实例**，骨骼互相不串（clone(scene) 的经典坑）
 *   ② 按 1 时玩家人形的骨骼真的偏离了静息姿态 —— 用逐帧监视器量角度，
 *      而不是靠截图"看着像挥手"。软渲染 3fps 下截图很容易落在动作空档。
 *   ③ 玩家人形挥手的同时，她认出来并回声挥手（两个模型都在做动作、都在反应）
 *   ④ 背后按 1：玩家**照样做动作**，但她完全沉默 —— 「她没看见」不等于
 *      「你没做」，这是具身契约最容易掺假的地方
 * 另外验：位置/朝向跟着 body 走、关掉人形能退回胶囊时代、页面无报错。
 * 2026-11-25 起朝向不再从位置反推（A/D 转身、W 沿人物面向走），
 * 【1】改成验「位置与朝向解耦 + 人形读同一个 yaw」，另加【1.5】真键盘移动段。
 *
 *   npm run avatar:e2e
 */

import { settlePlayer } from './settle-player.mjs';
import { graphicsArgs } from './graphics-args.mjs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 5204, strictPort: false }, logLevel: 'warn' });
await server.listen();

const browser = await chromium.launch({
  args: [...graphicsArgs],
});
const page = await browser.newPage({ viewport: { width: 1300, height: 820 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 120000 });
// headless 下 SpeechSynthesis 不可控，关掉；气泡和动作照常验
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(1400);

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

const read = (fn, arg) => page.evaluate(fn, arg);

/** 把玩家挪到某处，等门控把新位置吸收进去（页面内按帧判稳） */
function settleAt(x, z, expectSeen) {
  return settlePlayer(page, x, z, expectSeen, true);
}

/**
 * 逐帧监视玩家人形的骨骼角度。
 *
 * 为什么不用截图判定"动没动"：软渲染 3fps 时，1.5s 的 wave 只有 4~5 帧，
 * 截图几乎必然落在空档或收手阶段。这里在**按键之前**就挂上 rAF 监视器，
 * 记下静止基线，然后逐帧量每根骨相对基线的最大偏差。
 */
async function startWatcher() {
  await page.evaluate(() => {
    const n = window.__npc;
    const w = {
      alive: true,
      samples: 0,
      framesWithBones: 0,
      maxBones: 0,
      maxDelta: 0,
      maxBone: '',
      baseline: {},
    };
    for (const [b, axes] of Object.entries(n.playerAvatar.rig.lastApplied ?? {})) {
      for (const [a, d] of Object.entries(axes)) {
        if (typeof d === 'number') w.baseline[`${b}|${a}`] = d;
      }
    }
    const tick = () => {
      if (!w.alive) return;
      const lb = n.playerAvatar.lastBones ?? {};
      const la = n.playerAvatar.rig.lastApplied ?? {};
      w.samples += 1;
      const keys = Object.keys(lb);
      w.maxBones = Math.max(w.maxBones, keys.length);
      if (keys.length) w.framesWithBones += 1;
      for (const [b, axes] of Object.entries(la)) {
        for (const [a, d] of Object.entries(axes)) {
          if (typeof d !== 'number') continue;
          const key = `${b}|${a}`;
          const delta = Math.abs(d - (w.baseline[key] ?? 0));
          if (delta > w.maxDelta) { w.maxDelta = delta; w.maxBone = key; }
        }
      }
      requestAnimationFrame(tick);
    };
    window.__avWatch = w;
    tick();
  });
}

async function stopWatcher() {
  return page.evaluate(() => {
    const w = window.__avWatch;
    w.alive = false;
    return {
      samples: w.samples,
      framesWithBones: w.framesWithBones,
      maxBones: w.maxBones,
      maxDelta: +w.maxDelta.toFixed(1),
      maxBone: w.maxBone,
    };
  });
}

const reflexCount = () =>
  read(() => window.__npc.recorder.entries.filter((e) => e.source === 'reflex').length);

/** 等一条新的反射记录，顺带把台词/动作捞出来 */
async function waitReflex(base, budget = 16000) {
  return read(
    ([from, ms]) =>
      new Promise((resolve) => {
        const t0 = performance.now();
        const tick = () => {
          const n = window.__npc;
          const count = n.recorder.entries.filter((e) => e.source === 'reflex').length;
          if (count > from) {
            const lr = n.lastReaction;
            return resolve({
              ok: true,
              elapsed: Math.round(performance.now() - t0),
              last: lr ? { kind: lr.kind, sem: lr.sem, text: lr.text, acts: lr.acts ?? [] } : null,
            });
          }
          if (performance.now() - t0 > ms) return resolve({ ok: false, elapsed: ms });
          requestAnimationFrame(tick);
        };
        tick();
      }),
    [base, budget],
  );
}

async function press(key) {
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press(key);
}

console.log('\n═══ 玩家人形：两具 VRM 都在动、都在反应 ═══\n');

/* ── 0. 两具独立 VRM 与初始状态 ── */
console.log('【0】两具 VRM 是否独立、骨骼是否齐全');
const init = await read(() => {
  const n = window.__npc;
  const ring = n.stage.scene.getObjectByName('playerFootRing');
  return {
    hasNpc: !!n.vrm,
    hasPlayer: !!n.playerVrm,
    distinct: n.vrm !== n.playerVrm,
    npcBones: Object.keys(n.rig.frame.bones).length,
    playerBones: Object.keys(n.playerAvatar.rig.frame.bones).length,
    missing: n.playerAvatar.rig.frame.missing.length,
    tinted: n.playerAvatar.tinted,
    humanVisible: n.playerAvatar.visible,
    rootVisible: n.playerAvatar.root.visible,
    ringVisible: !!ring?.visible,
    capsuleVisible: n.body.visible,
    headTurnOn: n.playerAvatar.rig.headTurnOn,
    px: +n.playerAvatar.root.position.x.toFixed(3),
    pz: +n.playerAvatar.root.position.z.toFixed(3),
    bx: +n.body.pos.x.toFixed(3),
    bz: +n.body.pos.z.toFixed(3),
    yawDeg: +(n.playerAvatar.faceYaw * 180 / Math.PI).toFixed(1),
    bodyYawDeg: +(n.body.yaw * 180 / Math.PI).toFixed(1),
    alignY: +n.playerAvatar.alignY.toFixed(3),
  };
});
console.log(`  NPC ${init.npcBones} 根骨 / 玩家 ${init.playerBones} 根骨 · 染了 ${init.tinted} 个材质 · 缺骨 ${init.missing}`);
console.log(`  人形可见=${init.humanVisible} 胶囊可见=${init.capsuleVisible} 脚底圈=${init.ringVisible} · 朝向 ${init.yawDeg}°`);
check(init.hasNpc && init.hasPlayer, '两具 VRM 都要加载成功');
check(init.distinct, '必须是两个独立实例（clone(scene) 会让骨头串回她身上）');
check(init.playerBones === init.npcBones && init.playerBones >= 10,
  `玩家人形的骨骼数应和她一致（${init.npcBones} vs ${init.playerBones}）`);
check(init.missing === 0, `玩家人形不应该缺骨，实际缺 ${init.missing}`);
check(init.tinted > 0, '材质必须真的染过（否则两个人长得一模一样，分不清）');
check(init.humanVisible && init.rootVisible && init.ringVisible, '默认玩家人形 + 脚底圈可见');
check(init.capsuleVisible === false, '默认胶囊线框应关闭（人形在了，叠壳会糊）');
check(init.headTurnOn === false, '玩家不该装头颈跟踪（会转头看人的是她，不是玩家）');
check(Math.abs(init.px - init.bx) < 0.02 && Math.abs(init.pz - init.bz) < 0.02,
  `玩家人形位置必须跟着 body，实际 (${init.px},${init.pz}) vs (${init.bx},${init.bz})`);
// 出生点已改为直面 NPC，按两人相对位置独立计算期望朝向。
const toNpc = Math.atan2(-init.bx, -init.bz) * 180 / Math.PI;
const yawError = Math.abs(((init.yawDeg - toNpc + 540) % 360) - 180);
check(yawError < 0.1, '出生时必须直面 NPC，朝向误差 ' + yawError + '°');
check(Math.abs(init.yawDeg - init.bodyYawDeg) < 0.1,
  `人形朝向必须和 body.yaw 同源，实际人形 ${init.yawDeg}° / body ${init.bodyYawDeg}°`);
// 用户一进页面看到的是**出生点**，不是自检里 teleport 过的正前方
await page.screenshot({ path: path.resolve('shots/avatar-0-spawn.png') });

/* ── 1. 位置跟随；朝向与位置解耦 ── */
console.log('\n【1】走到正前 / 正后：人形位置跟着变，朝向**不再**跟着位置自动转');
const front = await settleAt(0, 1.6, true);
const back = await settleAt(0, -1.6, false);
console.log(`  正前 (0,1.6)：人形 z=${front.pz} 朝向 ${front.yawDeg}° seen=${front.seen}`);
console.log(`  正后 (0,-1.6)：人形 z=${back.pz} 朝向 ${back.yawDeg}° seen=${back.seen}`);
check(Math.abs(front.pz - 1.6) < 0.02 && Math.abs(back.pz + 1.6) < 0.02, '位置要跟着 teleport 走');
check(Math.abs(front.yawDeg - back.yawDeg) < 0.1,
  `朝向不该由位置反推（正前/正后应同朝向），实际 ${front.yawDeg}° vs ${back.yawDeg}°`);
check(front.seen === true && back.seen === false, '门控数值不受人形外观/朝向影响（正前看见 / 背后看不见）');

/* ── 1.5 真键盘：A/D 转身，W 沿人物面向走，Q/E 平移 ── */
console.log('\n【1.5】真键盘：A/D 转身 · W 沿面向 · Q/E 平移（都不看地图方向）');
await settleAt(0, 2.2, true);

const readMove = () => read(() => {
  const b = window.__npc.body;
  return {
    x: b.pos.x, z: b.pos.z,
    yaw: b.yaw,
    yawDeg: +(b.yaw * 180 / Math.PI).toFixed(1),
    avatarYaw: window.__npc.playerAvatar.faceYaw,
  };
});
/** 按住一个键若干毫秒（页内真实时间；软渲染下位移会偏小，只判方向） */
async function hold(key, ms) {
  // 焦点若落在聊天输入框，body.update 会被 enabled:false 整体禁掉
  await page.evaluate(() => document.activeElement?.blur?.());
  // D 持续 1.4 秒时可转过 180°。逐帧累加有符号转角，避免跨越 ±π 后判反。
  const turn = key === 'a' || key === 'd';
  if (turn) await page.evaluate(() => {
    let previous = window.__npc.body.yaw;
    const trace = window.turnTrace = { degrees:0 };
    function sample(){
      const current = window.__npc.body.yaw;
      const diff = current - previous;
      trace.degrees += Math.atan2(Math.sin(diff), Math.cos(diff))*180/Math.PI;
      previous = current;
      trace.id = requestAnimationFrame(sample);
    }
    sample();
  });
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
  await page.waitForTimeout(220); // 让 vel 平滑刹住
  const state = await readMove();
  if (turn) state.turned = await page.evaluate(() => {
    const trace = window.turnTrace;
    cancelAnimationFrame(trace.id);
    delete window.turnTrace;
    return trace.degrees;
  });
  return state;
}

const m0 = await readMove();
// A 左转（+yaw）/ D 右转（−yaw）
const mA = await hold('a', 700);
console.log(`  按 A 0.7s：朝向 ${m0.yawDeg}° → ${mA.yawDeg}°`);
await page.screenshot({ path: path.resolve('shots/avatar-5-turn-left.png') });
check(mA.turned > 15, `A 应左转（yaw 增大），实际 ${m0.yawDeg}° → ${mA.yawDeg}°`);
const mD = await hold('d', 1400);
console.log(`  按 D 1.4s：朝向 ${mA.yawDeg}° → ${mD.yawDeg}°`);
await page.screenshot({ path: path.resolve('shots/avatar-6-turn-right.png') });
check(mD.turned < -20, `D 应右转（yaw 减小），实际 ${mA.yawDeg}° → ${mD.yawDeg}°`);
check(Math.abs(mD.avatarYaw - mD.yaw) < 0.01, '转身后人形朝向仍和 body.yaw 同源');
check(Math.abs(mD.x - m0.x) < 0.05 && Math.abs(mD.z - m0.z) < 0.05,
  '单按 A/D 不该产生位移（转身和前进是两件事）');

// 先把朝向摆成可预测的角度，再按 W：位移必须沿 (sin yaw, cos yaw)
const W_TEST = [
  { name: '朝 +Z', yaw: 0, expX: 0, expZ: 1 },
  { name: '朝 +X', yaw: Math.PI / 2, expX: 1, expZ: 0 },
  { name: '朝 −Z', yaw: Math.PI, expX: 0, expZ: -1 },
];
for (const c of W_TEST) {
  await read((y) => {
    window.__npc.body.teleport(0, 2.2, y);
  }, c.yaw);
  await page.waitForTimeout(180);
  const b = await readMove();
  const a = await hold('w', 900);
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  const dist = Math.hypot(dx, dz);
  const along = dx * c.expX + dz * c.expZ;
  console.log(`  W（${c.name}，${c.yawDeg ?? (c.yaw * 180 / Math.PI).toFixed(0)}°）：Δ=(${dx.toFixed(2)}, ${dz.toFixed(2)})  沿期望方向 ${along.toFixed(2)}m / 总 ${dist.toFixed(2)}m`);
  check(dist > 0.15, `${c.name}：按 W 应走出 >0.15m，实际 ${dist.toFixed(2)}m`);
  check(along > 0.12, `${c.name}：W 应沿人物面向走，实际沿期望方向只有 ${along.toFixed(2)}m`);
  check(along / Math.max(dist, 1e-6) > 0.8, `${c.name}：位移不该横着跑，实际占比 ${(along / Math.max(dist, 1e-6)).toFixed(2)}`);
}

// Q/E 是角色左右平移（yaw=0 时 Q→+X、E→−X），且方向也跟着朝向转
await read(() => window.__npc.body.teleport(0, 2.2, 0));
await page.waitForTimeout(180);
const q0 = await readMove();
const q1 = await hold('q', 800);
const e1 = await hold('e', 800);
console.log(`  Q 平移 Δx=${(q1.x - q0.x).toFixed(2)} · E 平移 Δx=${(e1.x - q1.x).toFixed(2)}`);
check(q1.x - q0.x > 0.1, `Q 应朝角色左边（yaw=0 时 +X），实际 Δx=${(q1.x - q0.x).toFixed(2)}`);
check(e1.x - q1.x < -0.1, `E 应朝角色右边（yaw=0 时 −X），实际 Δx=${(e1.x - q1.x).toFixed(2)}`);
check(Math.abs(q1.z - q0.z) < 0.08 && Math.abs(e1.z - q1.z) < 0.08,
  'Q/E 是平移，不该顺带前后走');

await settleAt(0, 1.6, true);

// 两具等身人形在正前方最容易叠成"双头人"。不靠截图目测，把两颗头
// 投影到 NDC 量横向距离：wide 机位没侧偏时 dx≈0，加了侧偏后应明显分开。
const sep = await read(() => {
  const n = window.__npc;
  const a = n.rig.getHeadWorld().clone().project(n.stage.camera);
  const b = n.playerAvatar.rig.getHeadWorld().clone().project(n.stage.camera);
  return { dx: +Math.abs(a.x - b.x).toFixed(3), dy: +Math.abs(a.y - b.y).toFixed(3) };
});
console.log(`  正前方两颗头在屏幕上的分离度：dx=${sep.dx} dy=${sep.dy}`);
check(sep.dx > 0.06, `正前方两具人形不能叠在一起，实际 NDC 横向只差 ${sep.dx}`);

/* ── 2. 正面按 1：玩家模型真的做动作，她也回声 ── */
console.log('\n【2】正面真按 1（挥手）：玩家人形 + 她，两个模型都在动');
const base0 = await reflexCount();
await startWatcher();
await press('1');
// 立刻拍一张：玩家动作刚起手，画面里能同时看到两具人形
await page.screenshot({ path: path.resolve('shots/avatar-1-wave.png') });
const r1 = await waitReflex(base0);
await page.waitForTimeout(1800);
const w1 = await stopWatcher();
console.log(`  玩家骨骼：最大偏离 ${w1.maxDelta}°（${w1.maxBone}）· 最多 ${w1.maxBones} 根骨同时动 · ${w1.framesWithBones}/${w1.samples} 帧有动作`);
console.log(`  她的反应：${r1.ok ? `${r1.last?.kind} / ${r1.last?.sem} / ${JSON.stringify(r1.last?.acts)}「${r1.last?.text}」` : '[超时]'} · ${r1.elapsed}ms`);
check(w1.maxDelta > 5, `玩家人形的骨骼必须真的偏离静息姿态，实际最大 ${w1.maxDelta}°`);
check(w1.maxBones >= 2, `至少动到 2 根骨，实际 ${w1.maxBones}`);
check(w1.framesWithBones >= 2, `至少采到 2 帧有动作，实际 ${w1.framesWithBones}`);
check(r1.ok, '她应该认出来并给出回声反应');
check(r1.last?.kind === 'recognized' && r1.last?.sem === 'wave',
  `应认出 wave，实际 ${r1.last?.kind}/${r1.last?.sem}`);
check((r1.last?.acts ?? []).includes('wave'), '她也应该回声挥手（两个模型同时做动作）');
await page.screenshot({ path: path.resolve('shots/avatar-1b-echo.png') });

// 动作播完要回到基础姿态，不能把手举着不放
await page.waitForTimeout(2600);
const idle = await read(() => ({
  bones: Object.keys(window.__npc.playerAvatar.lastBones ?? {}).length,
  playing: window.__npc.playerGesture.token,
}));
console.log(`  播完后：玩家人形 lastBones ${idle.bones} 根 · gesture=${idle.playing ?? '—'}`);
check(idle.bones === 0, `动作结束后玩家人形要回到基础姿态，实际还有 ${idle.bones} 根骨在动`);
await page.screenshot({ path: path.resolve('shots/avatar-2-idle.png') });

/* ── 3. 背后按 1：玩家照样做，她沉默 ── */
console.log('\n【3】绕到正后方按 1：你确实做了动作，但她没看见');
await settleAt(0, -1.6, false);
const base1 = await reflexCount();
await startWatcher();
await press('1');
await page.waitForTimeout(3600);
const w2 = await stopWatcher();
const c3 = await reflexCount();
console.log(`  玩家骨骼：最大偏离 ${w2.maxDelta}°（${w2.maxBone}）· 她新增反射 ${c3 - base1} 条`);
check(w2.maxDelta > 5, `背后按 1 玩家人形**仍要做动作**，实际最大 ${w2.maxDelta}°`);
check(c3 === base1, `她看不见时必须沉默，实际冒出 ${c3 - base1} 次反应`);
await page.screenshot({ path: path.resolve('shots/avatar-3-back.png') });

/* ── 4. 开关 A/B：能退回胶囊时代 ── */
console.log('\n【4】关掉「玩家人形」、勾上「胶囊线框」→ 回到旧画面');
await page.evaluate(() => {
  const h = document.getElementById('human-toggle');
  if (h?.checked) h.click();
  const p = document.getElementById('proxy-toggle');
  if (p && !p.checked) p.click();
});
await page.waitForTimeout(600);
const off = await read(() => ({
  human: window.__npc.playerAvatar.visible,
  root: window.__npc.playerAvatar.root.visible,
  ring: window.__npc.stage.scene.getObjectByName('playerFootRing')?.visible,
  capsule: window.__npc.body.visible,
  hBox: document.getElementById('human-toggle')?.checked,
  pBox: document.getElementById('proxy-toggle')?.checked,
}));
console.log(`  人形=${off.human} 胶囊=${off.capsule} checkbox=(${off.hBox}, ${off.pBox})`);
check(off.human === false && off.root === false && off.ring === false, '关掉后人形与脚底圈都要隐藏');
check(off.capsule === true, '胶囊线框要能勾回来');
check(off.hBox === false && off.pBox === true, 'checkbox 状态要和实际一致');
await page.screenshot({ path: path.resolve('shots/avatar-4-capsule.png') });

// 恢复，并验 __npc.setHuman 会同步 checkbox
await read(() => window.__npc.setHuman(true));
await page.waitForTimeout(400);
const on = await read(() => ({
  human: window.__npc.playerAvatar.visible,
  hBox: document.getElementById('human-toggle')?.checked,
}));
check(on.human === true && on.hBox === true, '__npc.setHuman(true) 要同步 checkbox');
await page.evaluate(() => {
  const p = document.getElementById('proxy-toggle');
  if (p?.checked) p.click();
});

/* ── 5. 页面报错 ── */
console.log(errors.length ? `\n页面报错 ${errors.length} 条：\n  ${errors.slice(0, 3).join('\n  ')}` : '\n页面无报错');
check(errors.length === 0, `页面有 ${errors.length} 条报错`);

console.log(`\n${'─'.repeat(56)}`);
if (failures.length) {
  console.log(`✗ ${failures.length} 项不通过：\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
} else {
  console.log('✓ 玩家人形通过：两具独立 VRM / 同源骨骼真的动 / 她回声 / 背后她沉默但你照样动 / 可退回胶囊');
}

await browser.close();
await server.close();
