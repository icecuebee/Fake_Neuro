import { graphicsArgs } from './graphics-args.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const server = await createServer({ server:{ port:5235, open:false }, logLevel:'warn' });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ args:[...graphicsArgs] });
  const page = await browser.newPage({ viewport:{ width:1280, height:820 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(()=> localStorage.setItem('npc-web.settings.v1',
    JSON.stringify({mode:'mock',tts:false,debug:true})));
  page.setDefaultTimeout(60000);
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(()=>window.__npc?.tracking && __npc.perception);
  const rows = await page.evaluate(()=>{
    const n = __npc, { rig, tracking:t, vrm } = n;
    n.setIdle(false); n.setReaction(false); n.setRecall(false);
    const get = k => vrm.humanoid.getRawBoneNode(k);
    const pos = k => get(k).getWorldPosition(get(k).position.clone());
    const report = [];
    for (const side of ['right','left']) for (const hz of [30,60]) for (const mode of ['transfer','auto','drag']) {
      const dt = 1/hz;
      rig.reset(); rig.apply({dt});
      const home = vrm.scene.position.clone(), rest = pos('hips');
      const legs = ['left','right'].map(s=>[s,pos(s+'Foot').y,pos(s+'Foot').distanceTo(pos(s+'LowerLeg'))]);
      document.querySelector('#track-side').value = side;
      t.start(mode);
      let maxGap=0, contact=0, maxTravel=0, maxDrop=0, footError=0, legError=0, maxLift=0, yaw=0;
      const phases = [];
      let snap = null, finalDrift=0, pickup=null;
      for (let i=0;i<8*hz;i++) {
        if (mode==='drag' && (i===hz*1.5 || i===hz*2.5)) t.gripAction();
        const gazeTarget=t.before(dt,null);
        rig.apply({dt,gazeTarget});
        t.after(dt);
        const s=t.state;
        if (phases.at(-1)!==s.phase) phases.push(s.phase);
        if(s.phase==='lift' && !pickup){
          const axis=pos('neck').sub(pos('hips'));
          pickup={tilt:Math.atan2(axis.dot(rig.frame.forward),axis.y)*180/Math.PI,
            arm:pos(side+'UpperArm').y-pos(side+'Hand').y,drop:rest.y-pos('hips').y};
        }
        if (s.held) {
          const a=pos(side+'IndexProximal'), b=pos(side+'LittleProximal'), middle=a.clone().lerp(b,0.5);
          const expected=middle.clone().addScaledVector(middle.sub(pos(side+'Hand')).cross(a.sub(b)).normalize(),
            (side==='right'?-1:1)*0.051);
          contact=Math.max(contact,expected.distanceTo(t.ball.position));
        }
        if (['clear','done'].includes(s.phase)) {
          snap ??= t.ball.position.clone();
          finalDrift=Math.max(finalDrift,snap.distanceTo(t.ball.position));
        }
        if (mode==='auto' && i/hz>1.35) maxGap=Math.max(maxGap,s.gap);
        maxTravel=Math.max(maxTravel,s.travel);
        maxDrop=Math.max(maxDrop,rest.y-pos('hips').y);
        yaw=Math.max(yaw,Math.abs(s.yaw));
        const heights=legs.map(([s,y,len])=>{
          const p=pos(s+'Foot');
          legError=Math.max(legError,Math.abs(len-p.distanceTo(pos(s+'LowerLeg'))));
          return p.y-y;
        });
        footError=Math.max(footError,Math.abs(Math.min(...heights)));
        maxLift=Math.max(maxLift,...heights);
      }
      const final=t.ball.position.clone();
      const landing=final.distanceTo(final.clone().set(side==='right'?0.21:-0.21,1.025,0.65));
      t.stop();
      for(let i=0;i<2*hz;i++){ t.before(dt,null); rig.apply({dt}); t.after(dt); }
      report.push({mode,hz,side,pickup,phases:phases.join('/'),maxGap,contact,maxDrop,maxTravel,yaw,legError,footError,
        maxLift,finalDrift,landing:mode==='auto'?null:landing,reset:home.distanceTo(vrm.scene.position)+pos('hips').distanceTo(rest)});
    }
    return report;
  });
  console.table(rows.map(r=>[r.side,r.hz,r.mode,r.phases,...['maxGap','maxDrop','maxTravel','footError','maxLift','landing','reset'].map(k=>r[k]==null ? '-' : +r[k].toFixed(4))]));
  for (const r of rows) {
    const msg=JSON.stringify(r);
    assert.ok(r.maxGap<0.02 && r.contact<0.00001 && r.reset<0.0001,msg);
    assert.ok(r.legError<0.00001 && r.footError<0.01 && r.maxLift>0.025,msg);
    if (r.mode!=='auto') {
      assert.ok(r.phases.includes('close') && r.phases.endsWith('lift/transport/place/open/clear/done'),msg);
      assert.ok(r.landing<0.001 && r.finalDrift<0.001,msg);
    }
    if (r.mode==='transfer') {
      // 取球应同时用到放低手臂、前倾、屈膝。原来的下蹲 27 cm 下限会强制回到直背深蹲。
      assert.ok(r.maxTravel>0.48 && r.yaw>0.4 && r.maxDrop<0.22,msg);
      assert.ok(r.pickup?.tilt>15 && r.pickup.tilt<45 && r.pickup.arm>0.18 && r.pickup.drop>0.05,msg);
    }
  }
  // 超过允许补步的半径后不能把球吸到手上。用同一个滑杆输入制造远点。
  const far=await page.evaluate(()=>{
    const {tracking:t,rig}=__npc;
    const body=__npc.body, saved=body.pos.clone(), yaw=body.yaw;
    body.teleport(0,0.59,Math.PI);
    t.start('drag');
    const depth=document.querySelector('#track-depth');
    depth.value='116'; depth.dispatchEvent(new Event('input'));
    const step=()=>{ const dt=1/60; const gazeTarget=t.before(dt,null);rig.apply({dt,gazeTarget});t.after(dt); };
    for(let i=0;i<120;i++)step();
    t.gripAction();
    let attached=false;
    for(let i=0;i<350;i++){step(); attached ||= t.state.held;}
    const s=t.state;
    t.stop(true);rig.reset();body.teleport(saved.x,saved.z,yaw);
    return {attached,travel:s.travel,gap:s.gap};
  });
  assert.ok(!far.attached && far.gap>0.15 && far.travel<0.25,JSON.stringify(far));
  console.log('玩家挡路时未隔空抓球',far);
  const click = key => page.click('#track-modes [data-mode="'+key+'"]');
  const end = async()=>{await page.click('#track-stop');await page.waitForFunction(()=>!__npc.tracking.active);};
  await page.selectOption('#track-side','right');
  await click('drag');
  await page.waitForFunction(()=>__npc.tracking.state.gap<0.012 && __npc.rig.reach.state?.phase==='hold');
  const location=await page.evaluate(()=>{
    const {camera,renderer}=__npc.stage;
    const r=renderer.domElement.getBoundingClientRect(), p=__npc.tracking.ball.position.clone().project(camera);
    return [r.x+(p.x+1)*r.width/2,r.y+(1-p.y)*r.height/2];
  });
  await page.mouse.move(...location);
  await page.mouse.down();
  await page.mouse.move(location[0]+52,location[1]-20,{steps:4});
  await page.mouse.up();
  const p = await page.evaluate(()=>[__npc.stage.controls.enabled,__npc.tracking.state.target.x]);
  console.log('拖动后',p);
  assert.ok(p[0] && p[1] > -0.12);
  await page.locator('#track-depth').fill('56');
  assert.equal(await page.evaluate(()=>__npc.tracking.state.target.z),0.56);
  await page.click('#track-grip');
  await page.waitForFunction(()=>__npc.tracking.state.phase==='carry');
  await page.click('#track-grip');
  await page.waitForFunction(()=>__npc.tracking.state.phase==='done');
  console.log('拖动、抓取、移交高台通过');
  await end();
  await page.evaluate(()=>{ __npc.setHuman(true); __npc.body.teleport(0.05,0.92,Math.PI); });
  await page.selectOption('#track-side','right');
  await click('player');
  await page.waitForFunction(()=>__npc.tracking.state.mode==='player' && !__npc.tracking.state.missing && __npc.rig.reach.state?.tracking);
  const first = await page.evaluate(()=>__npc.tracking.state.target.x);
  await page.evaluate(()=>__npc.body.teleport(0.23,0.92,Math.PI));
  await page.waitForFunction(x=>Math.abs(__npc.tracking.state.target.x-x)>0.1,first);
  await page.evaluate(()=>{
    const {partition,occluder,rig,tracking}=__npc;
    const panel=partition.mesh;
    const eye=rig.getHeadWorld(panel.position.clone());
    panel.position.lerpVectors(eye,tracking.state.target,0.5);
    panel.rotation.y=0;
    panel.updateMatrixWorld(true);
    partition.setVisible(true);
    occluder.add(panel);
  });
  await page.waitForFunction(()=>__npc.tracking.state.missing);
  await page.evaluate(()=>{
    const {partition,occluder}=__npc;
    occluder.remove(partition.mesh);partition.setVisible(false);
    partition.mesh.position.set(1.45,0.9,1.5);partition.mesh.rotation.y=-Math.PI/4;
    partition.mesh.updateMatrixWorld(true);
  });
  await page.waitForFunction(()=>!__npc.tracking.state.missing);
  console.log('隔板遮挡和恢复通过');
  await page.evaluate(()=>__npc.setHuman(false));
  await page.waitForFunction(()=>__npc.tracking.state.missing && !__npc.rig.reach.active);
  await page.evaluate(()=>__npc.setHuman(true));
  await page.waitForFunction(()=>!__npc.tracking.state.missing && __npc.rig.reach.active);
  await page.evaluate(()=>__npc.send('你好'));
  await page.waitForFunction(()=>!__npc.tracking.active);
  assert.deepEqual(errors,[]);
  mkdirSync('reports',{recursive:true});
  writeFileSync('reports/tracking-results.json',JSON.stringify(rows,null,2)+'\n');
  console.log('玩家掌心移动、丢失与重获、对话接管通过');
} finally {
  await browser?.close();
  await server.close();
}
