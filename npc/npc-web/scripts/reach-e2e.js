import { graphicsArgs } from './graphics-args.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';

const server = await createServer({ server: { port: 5226, open: false }, logLevel: 'warn' });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ args: [...graphicsArgs] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('npc-web.settings.v1',
    JSON.stringify({ mode: 'mock', tts: false, debug: true })));
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.__npc?.rig.reach, null, { timeout: 90000 });
  const data = await page.evaluate(() => {
    const n = window.__npc;
    n.setReaction(false);
    n.setRecall(false);
    n.setFreeze(true);
    const { rig, vrm } = n;
    const r = rig.reach;
    const raw = key => vrm.humanoid.getRawBoneNode(key);
    const xyz = node => node.getWorldPosition(node.position.clone());
    const dist = (a, b) => xyz(a).distanceTo(xyz(b));
    const results = [];
    for (const hz of [30, 60]) for (const side of ['right', 'left']) {
      const dt = 1 / hz;
      const upper = raw(side + 'UpperArm'), lower = raw(side + 'LowerArm'), hand = raw(side + 'Hand');
      const other = raw((side === 'left' ? 'right' : 'left') + 'Hand');
      for (const [cm, out, caseName, style = 'natural', dy = 0] of [[30,0,'near'],[42,0,'far'],[32,15,'side'],[60,0,'limit'],
        [30,0,'redirect'],[42,0,'cancel'],[30,0,'lean'],
        [49,0,'clavicle'], [49,0,'fixed49','fixed'], [60,0,'fixed60','fixed'],
        [42,0,'up','up'], [42,0,'down','down'], [6,-8,'guard','natural',-11]]) {
        rig.reset();
        rig.apply({ dt });
        // 换重心会让整具上身平移。分别检查另一只手相对胸廓的串动和世界位移。
        const torso=raw('upperChest') ?? raw('chest') ?? raw('spine');
        const relative = node => torso.worldToLocal(xyz(node));
        const rest = xyz(hand), restOther = relative(other), worldOther=xyz(other);
        let carried=0;
        const lengths = [dist(upper, lower), dist(lower, hand)];
        const origin = xyz(upper), finger = raw(side + 'LittleProximal'), fingerRest = finger.quaternion.clone();
        const handRest = hand.quaternion.clone();
        let lift = 0, curl = 0, palmY = 0, separation = Infinity;
        let target = r.preset(side, cm, out, dy);
        if (!r.start(side, target, style)) throw Error('手臂未启动');
        let count = 0, max = 0, drift = 0, stretch = 0, jump = 0, closest = Infinity;
        const qs = [upper, lower, hand, finger].map(b => b.quaternion.clone());
        for (let i = 0; i < hz * 4 && r.active; i++) {
          const t = i * dt;
          if (i === Math.round(hz * 0.37)) {
            if (caseName === 'redirect') {
              target = r.preset(side, 32, 15);
              if (!r.start(side, target)) throw Error('改向失败');
            }
            if (caseName === 'cancel') r.cancel();
          }
          const idleBones = caseName === 'lean' ? { chest: [
            { axis: 'right', deg: -4 * Math.sin(3 * t) }, { axis: 'up', deg: 8 * Math.sin(2 * t) }],
            spine: [{ axis: 'right', deg: Math.sin(5 * t) }] } : {};
          rig.apply({ dt, idleBones });
          const err = xyz(hand).distanceTo(target);
          if (r.state.phase === 'hold') {
            count++;
            lift = Math.max(lift, xyz(upper).distanceTo(origin));
            curl = Math.max(curl, finger.quaternion.angleTo(fingerRest));
            const along = xyz(raw(side + 'MiddleProximal')).sub(xyz(hand));
            const across = xyz(raw(side + 'IndexProximal')).sub(xyz(finger));
            palmY = along.cross(across).normalize().y * (side === 'right' ? -1 : 1);
            max = Math.max(max, err);
            closest = Math.min(closest, err);
          }
          drift = Math.max(drift,relative(other).distanceTo(restOther));
          if (caseName !== 'lean') carried = Math.max(carried,xyz(other).distanceTo(worldOther));
          stretch = Math.max(stretch, Math.abs(lengths[0] - dist(upper,lower)), Math.abs(lengths[1] - dist(lower,hand)));
          if (caseName === 'guard') {
            const neck = xyz(raw('neck')), axis = xyz(raw('hips')).sub(neck).normalize();
            for (let k = 0; k <= 10; k++) {
              const d = xyz(lower).lerp(xyz(hand), k / 10).sub(neck);
              separation = Math.min(separation, d.addScaledVector(axis, -d.dot(axis)).length());
            }
          }
          [upper, lower, hand, finger].forEach((b, j) => {
            jump = Math.max(jump, qs[j].angleTo(b.quaternion) * 180 / Math.PI);
            qs[j].copy(b.quaternion);
          });
        }
        // 还原底层躯干姿态后比较收手位置，避免把转身导致的位置变化计入误差。
        if (caseName === 'lean') rig.apply({ dt, idleBones: { spine: [], chest: [] } });
        const round = x => Number(x.toFixed(7));
        results.push({ hz, side, caseName, style, shoulderCm:round(lift*100), palmY:round(palmY),
          curlDeg:round(curl*180/Math.PI), clearanceCm:caseName === 'guard' ? round(separation * 100) : null,
          handRest:round(hand.quaternion.angleTo(handRest)), fingerRest:round(finger.quaternion.angleTo(fingerRest)), outcome:r.state.outcome, hold:round(count*dt),
          errorCm:count ? round(max*100) : null, minCm:count ? round(closest*100) : null,
          drift:round(drift), carried:round(carried), stretch:round(stretch), jump:round(jump), rest:round(rest.distanceTo(xyz(hand))) });
      }
    }
    n.setFreeze(false);
    return results;
  });
  console.table(data.slice(0,13), ['caseName','outcome','errorCm','shoulderCm','palmY','curlDeg','jump','clearanceCm']);
  mkdirSync('reports', { recursive:true });
  writeFileSync('reports/reach-results.json', JSON.stringify(data, null, 2) + '\n');
  for (const row of data) {
    const desc = JSON.stringify(row);
    assert.equal(row.outcome, ({ limit: 'limited', fixed49: 'limited', fixed60: 'limited', guard: 'protected', cancel: 'cancelled' })[row.caseName] ?? 'reached', desc);
    if (row.caseName !== 'cancel') {
      assert.ok(row.hold >= 0.5, desc);
      if (row.caseName === 'limit') assert.ok(row.minCm > 9 && row.errorCm < 11, desc);
      else if (row.caseName === 'fixed60') assert.ok(row.minCm > 11 && row.errorCm < 13, desc);
      else if (row.caseName === 'fixed49') assert.ok(row.minCm > 1 && row.errorCm < 1.5, desc);
      else if (row.caseName === 'guard') assert.ok(row.minCm > 6 && row.clearanceCm > 12, desc);
      else assert.ok(row.errorCm <= 2, desc);
    }
    if (row.style === 'fixed') assert.ok(row.shoulderCm < 0.001 && row.curlDeg < 0.001, desc);
    if (row.caseName === 'clavicle') assert.ok(row.shoulderCm > 1.5 && row.shoulderCm < 2.6, desc);
    if (row.caseName === 'up') assert.ok(row.palmY > 0.97, desc);
    if (row.caseName === 'down') assert.ok(row.palmY < -0.97, desc);
    if (row.style !== 'fixed' && row.hold) assert.ok(row.curlDeg > 1 && row.curlDeg < 20, desc);
    assert.ok(row.fingerRest < 0.00001 && row.handRest < 0.00001, desc);
    assert.ok(row.stretch < 0.00001 && row.drift < 0.00001, desc);
    assert.ok(row.carried < (row.style==='fixed' ? 0.00001 : 0.04),desc);
    if (row.caseName==='far') assert.ok(row.carried>0.005,desc);
    assert.ok(row.jump * row.hz < 520, desc);
    assert.ok(row.rest < 0.00001, desc);
  }
  const click = n => page.locator('#reach-targets button').nth(n).click();
  const done = () => page.waitForFunction(() => !__npc.rig.reach.active);
  const status = () => page.textContent('#reach-status');
  await page.selectOption('#reach-side','left');
  await click(0);
  await click(2);
  await done();
  assert.match(await status(), /左手 · 已到达/);
  assert.equal(await page.isDisabled('#reach-side'), false);
  await page.selectOption('#reach-side', 'right');
  await click(3);
  await done();
  assert.match(await status(), /右手 · 超出范围/);
  // 前方 49 cm 只比直臂长约 1 cm。两种肩部设置使用相同静息站姿，
  // 避免点击时和验收时处在不同的呼吸、摆身相位。上面的 lean 单独覆盖动态躯干。
  await page.evaluate(()=>__npc.setIdle(false));
  await page.waitForFunction(()=>!__npc.rig.lastApplied.chest && !__npc.rig.lastApplied.spine);
  await page.selectOption('#reach-style','fixed');
  await click(5);
  await done();
  assert.match(await status(), /超出范围/);
  await page.selectOption('#reach-style','up');
  await click(5);
  await done();
  assert.match(await status(), /已到达/);
  await page.evaluate(()=>__npc.setIdle(true));
  await page.selectOption('#reach-style','natural');
  await click(4);
  await done();
  assert.match(await status(), /已避开躯干/);
  await click(1);
  await page.click('#reach-stop');
  await done();
  assert.match(await status(), /已取消/);
  assert.equal(await page.evaluate(() => __npc.stage.scene.getObjectByName('reachTarget').visible), false);
  await click(0);
  await page.waitForFunction(() => __npc.stage.scene.getObjectByName('reachWrist').visible);
  await page.evaluate(() => __npc.send('你好'));
  await done();
  assert.match(await status(), /已取消/);
  assert.equal(await page.evaluate(() => __npc.stage.scene.getObjectByName('reachWrist').visible), false);
  assert.deepEqual(errors, []);
  console.log('双臂定点、改向、撤回、活动躯干及页面试演通过');
} finally {
  await browser?.close();
  await server.close();
}
