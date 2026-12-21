import assert from 'node:assert/strict';

// Exercise the ordinary page, speech gate, movement controller and visible object records.
export async function checkCoop({page,ready,snapshot,calls,live}){
  const loan=process.argv.includes('--loan'),empty=process.argv.includes('--empty');
  const item=loan?'amber':'cup',home=loan?'nearStand':'left';
  await page.addInitScript(()=>{
    for(const id of ['lin','yu'])sessionStorage.setItem('lounge.needs.v1.'+id,JSON.stringify({hunger:24}));
  });
  await ready(loan?'loan':'garden');
  const seen=(actor,id)=>actor.objects.find(o=>o.id===id);
  const [helper,owner]=(await snapshot()).actors;
  const target=loan?'parcel':'planter';
  assert(!seen(helper,target)&&!seen(owner,item)&&seen(helper,item)&&seen(owner,target),'screen separates the task and resource');
  assert(!seen(owner,'orb')&&!seen(helper,'orb'));
  if(loan||empty)await page.fill('#thirst-lin','12');
  if(empty)await page.click('#empty-cup');
  await page.click('[data-focus=box]');
  await page.locator('#team-note').evaluate(el=>{
    new MutationObserver(()=>console.log('Team:',el.textContent)).observe(el,{childList:true});
  });
  page.on('console',msg=>{if(msg.text().startsWith('Team:'))console.log(msg.text())});
  await page.click('#life');
  await page.waitForFunction(()=>{
    const s=__lounge();
    return !s.busy&&s.actors[1].life.lastUse?.kind==='help';
  },null,{timeout:440000});
  const {actors:[lin,yu],cooperation:r}=await snapshot();
  await page.click('#life');
  console.log(live?'live':'synthetic',calls.length,r.phase,r.detail);
  for(const d of r.decisions)console.log(d.id,d.role,d.decision,d.text,d.failure??'');
  for(const leg of r.legs)console.log(leg.id,leg.kind,leg.steps.map(s=>s.verb+'('+s.item+','+s.target+')='+s.ok).join(' '));
  assert.equal(r.status,'done','只接受真实完成的路径，不把暂缓或拒绝改成同意');
  assert.deepEqual(r.decisions.map(d=>d.id),['yu','lin','yu']);
  assert(r.decisions.every(d=>d.ok));
  assert.deepEqual(r.legs.map(x=>x.id),['lin','yu','lin']);
  assert(r.legs.every(x=>x.ok&&x.steps.every(s=>s.ok)));
  const [give,work,back]=r.legs.map(x=>x.steps);
  assert.deepEqual(give.map(x=>x.verb),empty?['pick_up','refill','put_down']:['pick_up','put_down']);
  assert.deepEqual(work.map(x=>x.verb),loan?['pick_up','release','put_down','open','pick_up','put_down']:['pick_up','pour','put_down']);
  assert.deepEqual(back.map(x=>x.verb),['pick_up','put_down']);
  assert.deepEqual([give.at(-1),work[0],work[2],back[0]].map(x=>[x.item,x.target]),Array(4).fill([item,'relay']));
  assert.equal(seen(lin,item).support,home);
  assert(!lin.held&&!yu.held&&yu.life.lastUse.acted);
  assert(work[1].contact);
  if(loan){
    assert.equal(seen(yu,'orb').support,'storage');
    assert(!seen(yu,target).latched);
  }else{
    const {watered,gap,offset,tilt}=work[1];
    console.log('pour', {watered,gap,offset,tilt});
    assert(watered&&gap<.022&&offset<.13&&tilt>.68);
    assert.equal(seen(yu,target).dry,false);
    assert.equal(lin.life.sips,empty?0:1);
    const cup=seen(lin,item);
    assert.equal(cup.servings,empty?cup.capacity-1:seen(helper,item).servings-2);
  }
  const talks=calls.filter(s=>s.includes('这是一次同伴协作'));
  assert(talks.length>=3&&calls.length<=6);
  assert(!talks[0].includes(loan?'橙色工具台':'饮水机'));
  assert(!talks.find(s=>s.includes('当前阶段为提议分工')).includes(loan?'展示桌':'窗边盆栽（'));
  assert(calls.every(s=>!/橙色小球|["“]fault|["“]legs/.test(s)));
  console.log('Cooperation, ownership and perception OK');
}
