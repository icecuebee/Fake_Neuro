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
export function compose(view,g,memory){
  const find=id=>view.find(v=>v.id===id);
  const root=find(g.item);
  if(!root)return null;
  const drink=g.kind==='drink',store=g.kind==='store';
  const container=drink?null:root;
  const source=view.find(o=>can(o,'refill'));
  // A closed box authorizes inspection, never an assumption about its contents.
  if(container&&!container.opened)
    return can(container,'open')?[step('open',root.id,root.support)]:null;
  const item=drink?root:find(memory.payload)??view.find(o=>
    o.type===container.accepts&&o.support===(store?g.to:root.id));
  if(!item)return null;
  const target=store?root:find(g.to);
  const held=item.holder==='npc';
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

const names={pick_up:'拿起',put_down:'放下',open:'打开盒盖',close:'合上盒盖',
  refill:'对准出水口接水',sip:'喝水',look:'寻找水源'};

export async function pursue(a,g,{pair,signal,log,refresh}){
  const l=a.life,memory={drank:false,looked:false};
  l.steps=[];
  for(let i=0;i<9&&!signal.aborted;i++){
    refresh();
    if(a.mind.boundary)return false;
    const path=compose(a.objects,g,memory);
    if(!path){
      log(null,a.name+' · 暂时没看清可用的物品或放置点，暂停。');
      return false;
    }
    if(!path.length){
      if(g.kind==='drink'&&memory.looked&&!a.objects.find(o=>o.id===g.item)?.servings)
        log(null,a.name+' · 没找到能用的水源，放回空杯。');
      return true;
    }
    const job=path[0],item=a.objects.find(o=>o.id===job.item);
    if(!item||!a.objects.some(o=>o.id===job.table))return false;
    if(job.verb==='pick_up'&&g.kind!=='drink')memory.payload=job.item;
    if(job.verb==='look')memory.looked=true;
    if(job.verb==='sip')job.sip=gap=>{sip(a,gap);memory.drank=true};
    l.goal=names[job.verb];
    log(null,a.name+' · '+l.goal+(['pick_up','put_down'].includes(job.verb)?item.name:''));
    const r=await pair.handle(a,job,signal);
    l.steps.push({verb:job.verb,ok:r.ok,contact:r.contact,filled:r.filled,offset:r.offset,gap:r.gap});
    if(!r.ok||signal.aborted)return false;
    if(job.verb==='close'){
      l.inspected=g.item;
      return true;
    }
  }
  return false;
}
