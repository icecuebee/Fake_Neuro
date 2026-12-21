import assert from 'node:assert/strict';

// Share the sandboxed model proxy, request cap and real avatar setup with object-life.
export async function checkChain({page,ready,snapshot,calls,live}){
  const done=async(id,kind,expected)=>{
    await page.waitForFunction(([id,kind])=>{
      const s=__lounge();
      return !s.busy&&s.actors.find(a=>a.id===id).life.lastUse?.kind===kind;
    },[id,kind],{timeout:200000});
    const a=(await snapshot()).actors.find(a=>a.id===id);
    console.log(id,kind,a.life.lastUse.decision,a.life.steps.map(x=>x.verb+'='+x.ok).join(' '));
    if(a.life.lastUse.decision!=='act'){
      assert.equal(a.life.steps.length,0,'暂缓后不应启动动作');
      const speech=(await page.locator('#log p').allTextContents()).findLast(line=>line.startsWith(a.name));
      assert.fail('未取得执行同意，已保持静止，未覆盖该成功路径。'+(speech??''));
    }
    if(!a.life.lastUse.acted)console.log('Stopped:',a.life.goal,a.life.steps.at(-1)?.verb);
    assert(a.life.lastUse.acted&&!a.held);
    assert.deepEqual(a.life.steps.map(x=>x.verb),expected);
    assert(a.life.steps.every(x=>x.ok&&x.contact));
    return a;
  };
  await ready('tasks');
  const start=(await snapshot()).actors;
  for(const focus of ['box','water']){
    await page.click('[data-focus="'+focus+'"]');
    assert.deepEqual((await snapshot()).actors.map(a=>a.objects.map(o=>o.id)),start.map(a=>a.objects.map(o=>o.id)));
  }
  assert(!start.some(a=>a.objects.some(o=>o.id==='orb')));
  assert.equal(start[0].objects.find(o=>o.id==='cup').servings,1);
  await page.click('#life');
  const lin=await done('lin','drink',['pick_up','sip','refill','put_down']);
  const drinkEnd=calls.length;
  const cup=lin.objects.find(o=>o.id==='cup');
  const fill=lin.life.steps.find(x=>x.verb==='refill');
  assert(lin.life.sips===1&&lin.life.lipGap<.035&&fill.offset<.034&&fill.filled===3);
  assert(cup.servings===3&&cup.support==='left');
  console.log('lip distance (mm)',Math.round(1000*lin.life.lipGap),'refilled',fill.filled);
  await page.click('[data-focus="box"]');
  const out=await done('yu','inspect',['open','pick_up','put_down']);
  const inspectEnd=calls.length;
  assert.equal(out.objects.find(o=>o.id==='orb').support,'storage');
  const back=await done('yu','store',['pick_up','put_down','close']);
  await page.click('#life');
  assert.equal(back.objects.find(o=>o.id==='parcel').opened,false);
  assert(!back.objects.some(o=>o.id==='orb'));
  // The brain can repair malformed output. Check every attempt for leaks,
  // grouped by completed goals rather than assuming one HTTP call per goal.
  assert(0<drinkEnd&&drinkEnd<inspectEnd&&inspectEnd<calls.length&&calls.length<=6);
  assert(calls[0].includes('饮水机')&&calls[drinkEnd].includes('收纳盒'));
  assert(calls.slice(0,drinkEnd).every(s=>!s.includes('收纳盒')));
  assert(calls.slice(drinkEnd,inspectEnd).every(s=>!s.includes('饮水机')));
  assert(calls.slice(0,inspectEnd).every(s=>!s.includes('小球')));
  assert(calls[inspectEnd].includes('橙色小球'));
  console.log('closed contents concealed, displayed then returned and concealed again');
  if(!live){
    await ready('tasks');
    await page.selectOption('#cast','lin');
    await page.waitForFunction(()=>__lounge().actors.length===1);
    await page.click('#empty-cup');
    await page.fill('#thirst-lin','98');
    await page.click('#life');
    const again=await done('lin','drink',['pick_up','refill','sip','put_down']);
    assert.equal(again.objects.find(o=>o.id==='cup').servings,2);
    await page.click('#life');
  }
}
