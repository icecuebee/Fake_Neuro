import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {graphicsArgs} from './graphics-args.mjs';

const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,open:false}});
let browser;
try{
  await server.listen();
  browser=await chromium.launch({args:graphicsArgs});
  const page=await browser.newPage({viewport:{width:1200,height:800},deviceScaleFactor:.55});
  const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  page.setDefaultTimeout(60000);
  const snap=()=>page.evaluate(()=>window.__lounge());
  const done=async()=>{
    await page.waitForFunction(()=>!window.__lounge().busy);
    await page.waitForTimeout(360);
    assert.deepEqual(errors,[]);
    return snap();
  };
  const click=async text=>{
    await page.locator('#shelf').getByRole('button',{name:text,exact:true}).click();
    return done();
  };
  const say=async text=>{
    await page.fill('#line',text);
    await page.press('#line','Enter');
    return done();
  };
  for(const kit of ['small','large']){
    const small=kit==='small';
    await page.goto(server.resolvedUrls.local[0]+'lounge.html?scene=workshop&kit='+kit);
    await page.waitForFunction(()=>window.__lounge?.().actors.every(a=>a.objects.length>=3));
    const initial=await done();
    assert.equal(initial.mode,'mock');
    const [lin,yu]=initial.actors;
    assert(!lin.objects.some(o=>['right','parcel'].includes(o.id)));
    assert(!yu.objects.some(o=>['left','cup'].includes(o.id)));
    await page.selectOption('#to','lin');
    assert.equal((await say('拿起盒子')).pair,null);
    const checks=[['yu','parcel','right',small?1:2],['lin','cup','left',1]];
    for(const [id,object,table,hands] of checks){
      await page.selectOption('#observer',id);
      const actor=s=>s.actors.find(a=>a.id===id);
      const item=s=>actor(s).objects.find(o=>o.id===object);
      const before=item(initial);
      for(const [verb,label,holder] of [['pick_up','拿起',id],['put_down','放到这里',table]]){
        const s=await click(label);
        const r=s.pair;
        console.log(kit,verb,JSON.stringify(r));
        assert(r.ok&&r.contact&&r.gap<.016);
        assert.deepEqual([r.kind,r.object,r.hands,r.holder],[verb,object,hands,holder]);
        if(verb==='pick_up'){
          assert.equal(actor(s).held,before.name);
          assert(item(s).position[1]>before.position[1]+.08);
          assert(!actor(s).objects.some(o=>o.possible.includes('sit')));
        }else{
          assert(!actor(s).held);
          assert.deepEqual(item(s).position,before.position);
        }
      }
    }
    const id=small?'lin':'yu';
    await page.selectOption('#observer',id);
    const seated=(await click('坐下')).actors.find(a=>a.id===id);
    console.log(kit,id,seated.seated,seated.position,seated.yaw,(await page.locator('#log').innerText()).slice(-65));
    assert(seated.seated&&seated.owner===id);
    assert(Math.abs(seated.position[0]-(small?-2.36:2.07))<.16);
    assert(!(await click('站起来')).actors.some(a=>a.seated));
    await page.click('#screen');
    // A third storage table is visible from the right even with the screen up.
    // Test the cross-screen sight line from the actor who did not turn to sit.
    await page.waitForFunction(id=>{
      const a=window.__lounge().actors.find(a=>a.id!==id);
      return ['left','right'].every(k=>a.objects.some(o=>o.id===k&&o.type==='table'));
    },id);
    console.log('visible after screen opens',(await snap()).actors.find(a=>a.id!==id).objects.map(o=>o.id));
    assert.deepEqual(errors,[]);
  }
}finally{await browser?.close();await server.close();}
