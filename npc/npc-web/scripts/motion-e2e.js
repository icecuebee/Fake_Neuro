import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 5217, strictPort: false, open: false }, logLevel: 'warn' });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 840 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('npc-web.settings.v1', JSON.stringify({ mode: 'mock', tts: false })));
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 90000 });
  await page.evaluate(() => {
    __npc.setReaction(false);
    __npc.setRecall(false);
    __npc.setIdle(false);
  });
  await page.keyboard.press('F2');
  assert.equal(await page.locator('#engineering').evaluate(e => e.open), false);
  await page.focus('#motion-line');
  await page.keyboard.press('F2');
  assert.equal(await page.evaluate(() => !!document.querySelector('#app.panel-open, #debug :focus')), false);
  await page.keyboard.press('F2');
  assert.equal(await page.locator('#app.panel-open #debug.open').count(), 1);
  const trial = async (hand, style, index) => {
    await page.selectOption('#motion-hand', hand);
    await page.selectOption('#motion-style', style);
    await page.selectOption('#motion-accent', { index });
    await page.click('#motion-play');
    const summary = await page.textContent('#motion-result');
    await page.waitForFunction(side => {
      const aim = __npc.rig.lastApplied[side + 'UpperArm']?.aim;
      return Number(aim?.split('/')[0]) > 0;
    }, hand);
    const state = await page.evaluate(side => {
      const n = __npc;
      const bone = n.rig.frame.bones[side + 'UpperArm'];
      return { time: n.player.bodyMs, tokens: n.player.state.active,
        angle: bone.node.quaternion.angleTo(bone.restLocal),
        opposite: n.rig.lastApplied[side === 'left' ? 'rightUpperArm' : 'leftUpperArm'].aim };
    }, hand);
    console.log(summary, state);
    assert.ok(Number.isFinite(state.angle) && state.angle > 0.1);
    assert.ok(state.opposite.startsWith('-72/'));
    assert.ok(state.tokens.includes(hand === 'left' ? 'wave_left' : 'wave'));
    return state.time;
  };
  const first = await trial('left', 'soft', 0);
  await page.waitForFunction(() => !__npc.player.playing);
  const second = await trial('right', 'brisk', 1);
  assert.ok(second > first + 500);
  await page.keyboard.press('r');
  await page.waitForFunction(() => !__npc.player.playing && __npc.rig.lastApplied.rightUpperArm.aim.startsWith('-72/'));
  await page.uncheck('#motion-enabled');
  assert.equal(await page.isDisabled('#motion-hand'), true);
  await page.click('#motion-play');
  await page.waitForFunction(() => __npc.player.state.active.includes('wave'));
  await page.waitForFunction(() => !__npc.player.playing);
  // 固定时间取样，直接验证 VRM 掌面法线、腕关节和未参与的一侧。
  for (const hand of ['left', 'right']) {
    const pose = await page.evaluate(side => {
      const { rig, stage, player, playPlan } = __npc;
      player.stop({ reset: true });
      rig.reset();
      playPlan({ turn_id: 5, intent: '招呼', self_check: { want_to_convey: ['欢迎'] },
        utterance: { text: '你好！' }, timeline: [{ sem: 'wave', t0: 0, hand: side, dur: 1.65, amp: 'medium' }] });
      const node = suffix => rig.vrm.humanoid.getNormalizedBoneNode(side + suffix);
      const point = suffix => node(suffix).getWorldPosition(node(suffix).position.clone());
      const wrist = s => {
        const b = rig.frame.bones[s + 'Hand'];
        return b.node.quaternion.angleTo(b.restLocal);
      };
      let palm = 0, excursion = 0, other = 0;
      for (let i = 1; i <= 180; i++) {
        const dt = 1/60;
        rig.apply({ ...player.sample(dt), dt, camera: stage.camera });
        excursion = Math.max(excursion, wrist(side));
        other = Math.max(other, wrist(side === 'left' ? 'right' : 'left'));
        if (i === 36) {
          const origin = point('Hand');
          palm = point('IndexProximal').sub(origin).cross(point('LittleProximal').sub(origin))
            .normalize().dot(rig.frame.forward) * (side === 'right' ? 1 : -1);
        }
      }
      return { palm, excursion, other, end: wrist(side) };
    }, hand);
    console.log(hand, pose);
    assert.ok(pose.palm > 0.8 && pose.excursion > 0.06 && pose.other < 0.001 && pose.end < 0.001);
  }
  await page.check('#motion-enabled');
  await page.selectOption('#motion-action','sequence');
  await page.selectOption('#motion-hand','left');
  for (const [gap,count] of [['0.26',2],['0.9',0]]) {
    await page.selectOption('#motion-accent',gap);
    await page.click('#motion-play');
    assert.equal(await page.textContent('#motion-result'),'3 个动作 · '+count+' 次衔接');
    const tokens = await page.evaluate(()=>__npc.player.state.tokens);
    assert.deepEqual(tokens,['wave_left','point_forward','hand_chest']);
  }
  await page.selectOption('#motion-action','wave');
  assert.equal(await page.locator('#motion-accent option').count(),2);
  assert.deepEqual(errors, []);
  console.log('动作试演与原始对照均通过');
} finally {
  await browser?.close();
  await server.close();
}
