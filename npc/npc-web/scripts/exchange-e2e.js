import { graphicsArgs } from './graphics-args.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const server = await createServer({ server:{ port:5246, open:false }, logLevel:'warn' });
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
    const n=__npc;
    n.setIdle(false); n.setReaction(false); n.setRecall(false);
    const {exchange:x,rig,body,playerAvatar:p}=n;
    const q=key=>document.querySelector('#pair-'+key);
    const entry={seen:true,visibleBones:['rightHand','leftHand']};
    const oldPos=body.pos.clone(), oldYaw=body.yaw;
    const step=(dt,gate=entry)=>{
      p.frame({now:performance.now()/1000,dt,pos:body.pos,yaw:body.yaw,gestureBones:{}});
      const gazeTarget=x.before(dt,gate);
      rig.apply({dt,gazeTarget});
      x.after(dt);
    };
    const rows=[];
    const variants=[['five','cup'],['shake','cup'],...['move','give','take'].flatMap(m=>['box','cup','ball'].map(t=>[m,t]))];
    for (const [mode,prop] of variants) for(const side of ['left','right']) {
      const pair=mode!=='move', social=mode==='five'||mode==='shake';
      for(const [hz,scale] of (social?[[30,1],[60,1]]:[[30,0.85],[30,1.15],[60,1]])) {
        const dt=1/hz;
        rig.reset();p.reset();step(dt);
        q('prop').value=prop;q('side').value=side;q('scale').value=String(scale);
        if(!x.start(mode))throw Error(q('status').textContent);
        let peakGap=0, locked=0, jump=0, low=1, lifted=0, opposition=1;
        let last=x.object?.position.clone(), s, touch=null;
        for(let i=0;i<10*hz;i++){
          step(dt);
          s=x.state;
          if(['shake','contact'].includes(s.phase)) {
            locked++;
            peakGap=Math.max(peakGap,s.gap);
            opposition=Math.min(opposition,s.opposed);
          }
          if(s.phase==='secure')touch=s.gap;
          if(last){
            jump=Math.max(jump,last.distanceTo(s.position));
            low=Math.min(low,s.position.y);
            lifted=Math.max(lifted,s.position.y-low);
            last.copy(s.position);
          }
          if(['abort','done'].includes(s.phase))break;
        }
        const landing=pair?null:s.position.distanceTo(s.position.clone().set(side==='right'?0.20:-0.20,1.035,0.585));
        const result={mode,prop:s.type,side,hz,scale,phase:s.phase,reason:s.reason,history:s.history,holder:s.holder,
          changes:s.changes,count:s.count,locked,opposition,peakGap,touch,spread:s.peak,jump,lifted,landing};
        x.stop(true);rig.reset();p.reset();step(dt);
        result.reset=body.pos.distanceTo(oldPos)<0.0001 && Math.abs(oldYaw-body.yaw)<0.0001
          && !rig.reach.active && !p.rig.reach.active && !x.object;
        rows.push(result);
      }
    }
    return rows;
  });
  const failures=rows.filter(r=>r.phase!=='done');
  if(failures.length) console.log('首个失败',failures[0],'失败数',failures.length);
  assert.equal(failures.length,0);
  for(const r of rows) {
    const msg=JSON.stringify(r);
    assert.ok(r.reset,msg);
    if(['shake','five'].includes(r.mode)){
      assert.ok(r.count===1 && r.locked>2 && r.peakGap<0.015 && r.opposition>0.88,msg);
      assert.ok(r.history.includes('separate'),msg);
    } else {
      assert.ok(r.lifted>0.095 && r.jump<0.025 && r.spread<0.016,msg);
      if(r.mode==='move') {
        assert.ok(r.landing<0.001 && r.holder==='stand',msg);
        assert.deepEqual(r.changes,['npc','stand']);
      } else {
        assert.ok(r.touch!=null && r.touch<0.01 && r.count===1,msg);
        assert.deepEqual(r.changes,r.mode==='give'?['player','npc']:['npc','player']);
        assert.ok(r.history.indexOf('secure')<r.history.indexOf('release'),msg);
      }
    }
  }
  console.log(rows.length+' 组模型通过');
  const click=mode=>page.click('#pair-modes [data-mode="'+mode+'"]');
  const phase=key=>page.waitForFunction(k=>__npc.exchange.state?.phase===k,key);
  const stop=()=>page.click('#pair-stop');
  await page.selectOption('#pair-side','right');
  await page.selectOption('#pair-scale','1');
  await page.selectOption('#pair-prop','cup');
  await page.check('#pair-manual');
  await click('take');await phase('wait');
  assert.equal(await page.evaluate(()=>__npc.exchange.state.holder),'npc');
  await page.click('#pair-act');await phase('done');
  assert.equal(await page.evaluate(()=>__npc.exchange.state.holder),'player');
  await stop();
  console.log('手动接杯通过');
  await click('shake');await phase('wait');
  await page.click('#pair-act');await phase('shake');
  await page.evaluate(()=>__npc.body.teleport(0,1.5,Math.PI));
  await phase('abort');
  assert.match(await page.textContent('#pair-status'),/离开/);
  await stop();
  console.log('握手中离开通过');
  await page.selectOption('#pair-prop','box');
  await click('give');await phase('wait');
  await page.click('#pair-act');await phase('offer');
  await stop();await phase('abort');
  assert.deepEqual(await page.evaluate(()=>__npc.exchange.state.changes),['player','stand']);
  await stop();
  console.log('盒子撤回通过');
  await page.uncheck('#pair-manual');
  await click('five');await phase('ready');
  await page.evaluate(()=>{
    const {partition,occluder}=__npc;
    partition.mesh.position.set(0,0.9,0.29);partition.mesh.rotation.y=0;
    partition.mesh.updateMatrixWorld(true);
    partition.setVisible(true);occluder.add(partition.mesh);
  });
  await phase('abort');
  assert.match(await page.textContent('#pair-status'),/不可见/);
  assert.equal(await page.evaluate(()=>__npc.exchange.state.count),0);
  await stop();
  await page.evaluate(()=>{
    const {partition,occluder}=__npc;
    occluder.remove(partition.mesh);partition.setVisible(false);
  });
  console.log('遮挡中止通过');
  await click('take');await phase('pickup');
  await page.evaluate(()=>__npc.send('你好'));
  await page.waitForFunction(()=>!__npc.exchange.active);
  assert.equal(await page.evaluate(()=>__npc.stage.scene.getObjectByName('exchangeLab').children.length),0);
  assert.deepEqual(errors,[]);
  mkdirSync('reports',{recursive:true});
  writeFileSync('reports/exchange-results.json',JSON.stringify(rows,null,2)+'\n');
  console.log('聊天接管与清理通过');
} finally {
  await browser?.close();
  await server.close();
}
