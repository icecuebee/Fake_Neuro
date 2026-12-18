import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

// 固定时钟，只测 NPC 动作输出。读取蒙皮腕骨，避免用目标角度代替实际位移。
const server = await createServer({configFile:false, plugins:[localModels],
  server:{host:'127.0.0.1',port:5262,hmr:false,open:false},logLevel:'error'});
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(base).origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:'<!doctype html><body></body>'});
    return route.continue();
  });
  await page.goto(base);
  const rows = await page.evaluate(async ids => {
    const { loadVRM } = await import('/src/avatar/load.js');
    const { createRig } = await import('/src/play/rig.js');
    const { createPlayer } = await import('/src/play/player.js');
    const { validatePlan } = await import('/src/plan/validate.js');
    const { compileNpcPlan } = await import('/src/compile/motion.js');
    const event = (sem,t0,dur) => ({sem,t0,dur,style:'natural',amp:'medium'});
    function plan(...timeline) {
      const v = validatePlan({turn_id:7,intent:'连续动作',self_check:{want_to_convey:['说明']},
        utterance:{text:'你好，你看那边的树。'},timeline});
      if (!v.ok || v.plan.timeline.length !== timeline.length) throw Error(JSON.stringify(v.warnings));
      return compileNpcPlan(v.plan, {seed:735});
    }
    const wave = event('wave',0,1.65);
    const pair = gap => plan(wave,event('point_forward',1.65+gap,1.2));
    const cases = {
      pause: pair(0.26), overlap: pair(-0.2), long: pair(0.9),
      handoff: plan(wave),
      stop: plan(event('raise_hand',0,1.2)),
      replace: plan(event('raise_hand',0,1.2)),
    };
    const point = plan(event('point_forward',0,1.2));
    const replacement = plan(event('hand_chest',0,1.4));
    const rows = [], dt = 1/60;
    for (const id of ids) {
      const vrm = await loadVRM('/__sample/'+id+'.vrm');
      const scene = new vrm.scene.constructor();
      scene.add(vrm.scene);
      const rig = createRig(vrm,{scene,headTurn:false,reach:true});
      const wrist = vrm.humanoid.getRawBoneNode('rightHand');
      const position = () => wrist.getWorldPosition(wrist.position.clone());
      for (const [name,clip] of Object.entries(cases)) {
        rig.reset();
        const actor = createPlayer();
        const frame = () => rig.apply({...actor.sample(dt),dt});
        frame();
        const rest = position();
        actor.play(clip);
        const cut = name==='stop' || name==='replace';
        let last = rest, prevStep = rest.clone().setScalar(0);
        let travel = 0, stepChange = 0, minY = Infinity, maxStep = 0;
        for (let i=1; i<= (cut ? 156 : 288); i++) {
          if (i===61 && name==='handoff') actor.play(point);
          if (i===13 && name==='stop') actor.stop();
          if (i===13 && name==='replace') actor.play(replacement,{startAtMs:500});
          frame();
          const pos = position(), step = pos.clone().sub(last);
          if (name==='handoff' ? (i>=61 && i<=96) : cut ? (i>=13 && i<=36) : (i>=72 && i<=Math.round((clip.gestures[1].t0+0.5)*60))) {
            travel += step.length();
            maxStep = Math.max(maxStep,step.length());
            stepChange = Math.max(stepChange,step.distanceTo(prevStep));
            minY = Math.min(minY,pos.y-rest.y);
          }
          last = pos;
          prevStep = step;
        }
        const cm = x => +((100*x).toFixed(3));
        rows.push({id,name,travelCm:cm(travel),minLiftCm:cm(minY),maxStepCm:cm(maxStep),
          stepChangeCm:cm(stepChange),residualCm:cm(last.distanceTo(rest))});
      }
    }
    return rows;
  },Object.keys(models));
  const dir = process.env.MATRIX_DIR || 'reports';
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/model-continuity.json',JSON.stringify(rows,null,2)+'\n');
  console.table(rows);
  assert.equal(rows.length,30);
  for (const id of Object.keys(models)) {
    const cases = Object.fromEntries(rows.filter(r=>r.id===id).map(r=>[r.name,r]));
    const {pause,overlap,long,stop,replace,handoff} = cases;
    for (const row of Object.values(cases)) {
      assert.ok(row.residualCm < 0.1 && row.travelCm>0, id+' '+row.name+' 腕骨未运动或未归位');
    }
    assert.ok(Math.abs(long.minLiftCm)<0.5, id+' 长停顿没有落手');
    for (const row of [pause,overlap,handoff]) {
      assert.ok(row.minLiftCm>10 && row.travelCm < 0.7*long.travelCm, id+' '+row.name+' 绕回站姿');
    }
    for (const row of [stop,replace]) {
      assert.ok(row.stepChangeCm<0.45*row.maxStepCm, id+' '+row.name+' 手腕速度突变');
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
