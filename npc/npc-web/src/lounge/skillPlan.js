import {sip} from './life.js';

// Search a small graph of possible effects, not a list of scripted timelines.
// Only the first edge is executed. Rebuild the graph from perception after it.
export function shortest(start,done,edges){
  const queue=[{state:start,path:[]}],seen=new Set();
  for(let i=0;i<queue.length&&i<80;i++){
    const {state,path}=queue[i],key=JSON.stringify(state);
    if(seen.has(key))continue;
    seen.add(key);
    if(done(state))return path;
    for(const [action,change] of edges(state))
      queue.push({state:{...state,...change},path:[...path,action]});
  }
  return null;
}

const can=(o,k)=>o?.possible.includes(k);
const supports=(o,k)=>o?.skills?.includes(k);
const step=(verb,item,table)=>({verb,item,table});
// Rank by the visible profile, not by hidden fault configuration.
function option(view,accept,memory){
  return view.filter(o=>!o.failed&&!memory.tried?.has(o.id)&&accept(o))
    .sort((a,b)=>(a.priority??1)-(b.priority??1))[0];
}
export function opener(view,box,memory={}){
  return option(view,o=>o.toolFor===box.requires&&supports(o,'release')&&
    can(o,'pick_up')&&view.some(t=>t.id===o.support&&t.type==='table'),memory);
}
function freeStand(view,home,reserved){
  // Don't use the last known work surface as a spare when its contents go out of sight.
  const candidates=view.filter(t=>t.id!==reserved&&t.type==='table'&&can(t,'support'));
  return candidates.find(t=>t.id===home)??candidates.find(t=>!t.receives);
}
// One physical object throughout delivery, use and return. No remote inventory.
function transfer(view,g,root,memory){
  const dest=view.find(o=>o.id===g.to);
  if(memory.placed)return root.support===g.to&&dest&&(!g.plant||memory.watered)&&(!g.supply||root.servings>0)?[]:null;
  if(root.holder!=='npc'){
    if(root.support!==g.from||!can(root,'pick_up')||!dest||g.to!==g.from&&!can(dest,'support'))return null;
    return [step('pick_up',root.id,g.from)];
  }
  if(g.supply&&!root.servings){
    const tap=option(view,o=>can(o,'refill'),memory);
    if(tap&&root.capacity>0)return [step('refill',root.id,tap.id)];
    const home=view.find(o=>o.id===g.from);
    return can(home,'support')?[step('put_down',root.id,g.from)]:null;
  }
  if(g.plant&&!memory.watered&&root.servings>0&&supports(root,'pour')&&
      view.some(o=>o.id===g.plant&&o.dry&&o.type==='planter'))
    return [step('pour',root.id,g.plant)];
  return can(dest,'support')?[step('put_down',root.id,dest.id)]:null;
}
export function compose(view,g,memory){
  const find=id=>view.find(v=>v.id===id);
  const root=find(g.item);
  const tool=find(memory.tool);
  if(tool?.holder==='npc'){
    if(root?.latched&&!tool.failed&&!memory.tried?.has(tool.id)&&can(tool,'release')&&
       root.requires===tool.toolFor&&root.support)return [step('release',tool.id,root.id)];
    const desk=freeStand(view,memory.home,g.from);
    if(g.borrowed&&desk?.id!==memory.home)return null;
    return desk?[step('put_down',tool.id,desk.id)]:null;
  }
  if(!root)return null;
  if(g.kind==='transport'||g.kind==='irrigate')return transfer(view,g,root,memory);
  if(root.latched){
    const shared=view.find(v=>v.relay);
    const candidates=g.borrowed?view.filter(v=>!v.toolFor||v.id===g.borrowed):
      shared?view.filter(v=>v.support!==shared.id):view;
    const next=opener(candidates,root,memory);
    return next?[step('pick_up',next.id,next.support)]:null;
  }
  const drink=g.kind==='drink',store=g.kind==='store';
  if(store&&memory.placed&&!root.opened&&root.closed)return [];
  if(store&&memory.placed&&root.opened&&can(root,'close'))return [step('close',root.id,root.support)];
  const container=drink?null:root;
  const source=option(view,o=>can(o,'refill'),memory);
  // A closed box authorizes inspection, never an assumption about its contents.
  if(container&&!container.opened)
    return can(container,'open')?[step('open',root.id,root.support)]:null;
  const item=drink?root:find(memory.payload)??view.find(o=>
    o.type===container.accepts&&o.support===(store?g.to:root.id));
  if(!item)return null;
  const held=item.holder==='npc';
  const target=store?root:find(g.to);
  if(drink&&held&&memory.drank&&(!source||item.servings)&&!can(target,'support')){
    const spare=freeStand(view,g.to);
    if(spare)return [step('put_down',item.id,spare.id)];
  }
  if(drink&&!held&&memory.drank&&item.support&&find(item.support))return [];
  if(drink&&held&&!item.servings&&!source&&memory.looked&&!memory.drank){
    const spare=freeStand(view,g.to);
    return spare?[step('put_down',item.id,spare.id)]:null;
  }
  // While turning to search, the old table may leave the field of view.
  // Reacquire it after returning from the dispenser, before planning placement.
  if(drink&&held&&!item.servings&&source&&!target&&item.capacity>0)
    return [step('refill',item.id,source.id)];
  if(!target||(!held&&!item.support))return null;
  const start={held,there:item.support===target.id,water:item.servings??0,
    drank:memory.drank,closed:false};
  const wantWater=drink&&!!source;
  const complete=s=>s.there&&(!store||s.closed)&&(!drink||s.drank&&(!wantWater||s.water>0));
  function edges(s){
    const list=[];
    if(!s.held&&(!s.there||drink&&!s.drank)&&can(item,'pick_up'))
      list.push([step('pick_up',item.id,item.support),{held:true,there:false}]);
    if(s.held){
      if(drink&&source&&!s.water&&item.capacity>0)
        list.push([step('refill',item.id,source.id),{water:item.capacity}]);
      if(drink&&s.water&&!s.drank&&supports(item,'sip'))
        list.push([step('sip',item.id,g.from),{drank:true,water:s.water-1}]);
      if(supports(item,'put_down')&&(can(target,'support')||item.support===target.id))
        list.push([step('put_down',item.id,target.id),{held:false,there:true}]);
    }
    if(store&&s.there&&!s.held&&supports(root,'close'))
      list.push([step('close',root.id,root.support),{closed:true}]);
    return list;
  }
  const path=shortest(start,complete,edges);
  if(drink&&!source&&!item.servings&&!memory.looked)
    return [step('look',item.id,g.from)];
  return path;
}

const names={pour:'给盆栽浇水',release:'用磁吸棒松开搭扣',pick_up:'拿起',put_down:'放下',open:'打开盒盖',close:'合上盒盖',
  refill:'对准出水口接水',sip:'喝水',look:'寻找水源'};

export async function pursue(a,g,io){
  const previous=a.handlingObjects;
  a.handlingObjects=true;
  try{return await runPlan(a,g,io)}finally{a.handlingObjects=previous}
}
async function runPlan(a,g,{pair,signal,log,refresh,book}){
  // Save only this actor's own skill attempts. A completed physical effect can
  // precede the end of the return animation (and even an abort).
  const key=[a.id,g.kind,g.item,g.from,g.to,g.plant,g.borrowed].join('/');
  const l=a.life,memory=book?.skill?.key===key?book.skill:
    {key,drank:false,looked:false,tried:new Set()};
  if(book)book.skill=memory;
  l.steps=[];
  for(let i=0;i<16&&!signal.aborted;i++){
    refresh();
    if(a.mind.boundary)return false;
    const path=compose(a.objects,g,memory);
    if(!path){
      log(null,a.name+(memory.tried.size?' · 没看到其他合适的替代品，先暂停。':' · 暂时没看清可用的物品或放置点，暂停。'));
      return false;
    }
    if(!path.length){
      if(g.kind==='drink'&&memory.looked&&!a.objects.find(o=>o.id===g.item)?.servings)
        log(null,a.name+' · 没找到能用的水源，放回空杯。');
      return true;
    }
    const job=path[0],item=a.objects.find(o=>o.id===job.item);
    if(!item||!a.objects.some(o=>o.id===job.table))return false;
    if(job.verb==='pick_up'&&['inspect','store'].includes(g.kind)){
      if(item.toolFor){memory.tool=job.item;memory.home=job.table}
      else memory.payload=job.item;
    }
    if(job.verb==='look')memory.looked=true;
    if(job.verb==='sip')job.sip=gap=>{sip(a,gap);memory.drank=true};
    const target=a.objects.find(o=>o.id===job.table);
    const swap=memory.tried.size>0&&(job.verb==='refill'||job.verb==='pick_up'&&item.toolFor);
    const detail=job.verb==='refill'?target.name+'接水':
      names[job.verb]+(['pick_up','put_down'].includes(job.verb)?item.name:'');
    l.goal=swap?'换用'+(job.verb==='refill'?detail:item.name):detail;
    log(null,a.name+' · '+l.goal);
    const r=await pair.handle(a,job,signal);
    l.steps.push({verb:job.verb,item:job.item,target:job.table,blocked:r.blocked,ok:r.ok,contact:r.contact,filled:r.filled,watered:r.watered,tilt:r.tilt,offset:r.offset,gap:r.gap});
    if(r.watered)memory.watered=true;
    if(job.verb==='put_down'&&r.contact)memory.placed=true;
    if(signal.aborted)return false;
    if(!r.ok){
      // Only confirmed negative feedback justifies trying another object.
      // Cancellation, player intrusion and unstable grasps still stop immediately.
      if(!r.blocked||!r.contact||!r.recoverable)return false;
      memory.tried.add(job.verb==='release'?job.item:job.table);
      continue;
    }
    if(job.verb==='put_down')memory.placed=true;
    if(job.verb==='put_down'&&g.kind==='drink'&&!memory.drank){
      log(null,a.name+' · 没找到能用的水源，先放回空杯。');return false;
    }
    if(job.verb==='close'){
      l.inspected=g.item;
      return true;
    }
  }
  return false;
}
