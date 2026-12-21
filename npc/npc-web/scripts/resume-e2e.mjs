import assert from 'node:assert/strict';

export async function checkResume({page,ready,snapshot,calls,live}){
  if(process.argv.includes('--kitchen')){
    await ready('kitchen');
    assert.equal(await page.locator('#forget').count(),1);
    assert.equal(await page.locator('#cancel-task').count(),1);
    await page.fill('#hunger-yu','96');
    await page.fill('#hunger-lin','10');
    await page.click('#life');
    await page.waitForFunction(()=>__lounge().cooking.phase==='cook'&&__lounge().cooking.elapsed>1,null,{timeout:180000});
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>__lounge().cooking.paused&&__lounge().resume);
    const cut=(await snapshot()).cooking;
    await page.waitForTimeout(1100);
    assert.equal((await snapshot()).cooking.elapsed,cut.elapsed);
    await page.click('#revisit');
    await page.waitForFunction(()=>!__lounge().busy&&!__lounge().cooking.paused&&!__lounge().resume);
    const after=(await snapshot()).cooking;
    assert.equal(after.actor,cut.actor);
    assert.equal(after.phase,'cook');
    assert.equal(after.location,'hand');
    assert(after.elapsed>=cut.elapsed);
    console.log('Kitchen phase and pan retained',cut.elapsed,after.elapsed);
    await page.keyboard.press('Escape');
    await page.click('#cancel-task');
    await page.waitForFunction(()=>!__lounge().cooking.actor&&!__lounge().resume);
    return;
  }
  const checkpoint=process.argv.includes('--checkpoint');
  const moved=process.argv.includes('--moved');
  const reask=process.argv.includes('--reask')||moved,loan=process.argv.includes('--loan');
  const solo=process.argv.includes('--solo'),discard=process.argv.includes('--discard');
  const seen=(who,id)=>who.objects.find(o=>o.id===id);
  await ready(loan?'loan':'garden');
  if(!solo)await page.fill('#thirst-lin','12');
  if(checkpoint)await page.check('#pause-delivery');
  await page.evaluate(()=>{
    for(const id of ['team-note','resume-note']){
      const el=document.getElementById(id);
      new MutationObserver(()=>console.log('Task:',el.textContent)).observe(el,{childList:true});
    }
  });
  page.on('console',m=>{if(m.text().startsWith('Task:'))console.log(m.text())});
  await page.click('#life');
  const wait=fn=>page.waitForFunction(fn,null,{timeout:380000});
  if(checkpoint){
    await wait(()=>__lounge().resume||__lounge().cooperation?.status==='paused'&&!__lounge().busy);
    assert.equal((await snapshot()).holder,'relay');
    assert.equal(await page.isChecked('#pause-delivery'),false);
  }else{
    await page.waitForFunction(([solo,loan,reask])=>{
      const s=__lounge(),p=s.pair;
      if(!s.busy&&(s.cooperation?.status==='paused'||solo&&s.actors[0].life.lastUse))return true;
      return solo?s.actors[0].life.sips===1:loan?p?.kind==='release'&&p.contact:
        reask?s.holder==='relay'&&s.cooperation?.phase==='分工执行':!!p?.watered;
    },[solo,loan,reask],{timeout:360000});
    const start=await snapshot();
    if(!start.busy)console.log(start.cooperation?.detail,start.cooperation?.decisions);
    assert(start.busy,'没有取得执行同意，不能从未发生的动作恢复');
    console.log('Interrupt',start.pair.kind,start.pair.phase,start.holder);
    if(reask||solo||loan||discard||process.argv.includes('--esc'))await page.keyboard.press('Escape');
    else{
      await page.fill('#line','小屿，你好呀');
      await page.click('#send');
    }
  }
  await wait(()=>__lounge().resume&&!__lounge().busy);
  const cut=await snapshot();
  assert.equal(cut.resume.attempts,0);
  console.log('Saved',cut.resume.label,cut.resume.stage,cut.holder);
  if(discard){
    await page.click('#cancel-task');
    await page.waitForTimeout(10500);
    const end=await snapshot();
    assert(!end.busy&&!end.resume);
    assert.equal(end.holder,cut.holder);
    console.log('Cancelled, no replay');return;
  }
  if(reask){
    assert.equal(cut.holder,'relay');
    if(moved){
      await page.click('#move-right');
      assert.equal((await snapshot()).holder,'right');
    }else{
      await page.click('#empty-cup');
      assert.equal(seen((await snapshot()).actors[1],'cup').servings,0);
    }
    await page.click('#revisit');
  }
  if(!solo&&!loan&&!reask){
    assert.equal(cut.holder,'yu');
  }
  await wait(()=>{
    const s=__lounge();
    return !s.busy&&(!s.resume||s.resume.attempts>0&&s.resume.seconds===null);
  });
  const end=await snapshot(),[lin,yu]=end.actors;
  await page.click('#life');
  console.log(live?'live':'synthetic',calls.length,end.resume??end.cooperation?.detail);
  assert(!end.resume,'检查是否拒绝、改变意愿或环境不可用');
  assert(!lin.held&&!yu.held);
  if(solo){
    assert.equal(lin.life.sips,1);assert.equal(seen(lin,'cup').servings,2);
    assert(!lin.life.steps.some(x=>x.verb==='sip'));
  }else{
    const legs=end.cooperation.legs;
    assert.equal(end.cooperation.status,'done');
    const steps=legs.flatMap(l=>l.steps);
    console.log(steps.map(s=>s.verb+'='+s.ok).join(' '));
    assert(steps.every(s=>s.ok));
    if(loan){
      assert.equal(seen(yu,'orb').support,'storage');
      assert.equal(seen(lin,'amber').support,'nearStand');
      assert(!steps.some(s=>s.verb==='release'));
    }else{
      assert.equal(seen(yu,'planter').dry,false);
      assert.equal(seen(lin,'cup').servings,2);
      assert.equal(steps.filter(s=>s.verb==='pour').length,reask?1:0);
      if(moved){
        assert.equal(steps[0].target,'right');
        assert.equal(steps[0].verb,'pick_up');
      }else if(reask){
        assert.equal(end.cooperation.decisions.length,3);
        assert.equal(steps.filter(s=>s.verb==='refill').length,1);
      }else assert.deepEqual(steps.map(s=>s.verb),['put_down','pick_up','put_down']);
    }
  }
  assert.equal(end.holder,'left');
  assert(calls.length<=8&&calls.every(x=>!x.includes('橙色小球')&&!x.includes('本次协作调试记录')));
  if(!reask)assert(calls.some(x=>x.includes('被打断的生活任务')));
  console.log('Verified resumption and physical effects');
}
