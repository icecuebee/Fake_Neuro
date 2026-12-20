// One authoritative record per object. Only perception adapters see transforms.
// Scene definitions contain data only; controllers own the rendered meshes.
export function variant(base,patch){
  const merge=(rows,changes={})=>{
    for(const id of Object.keys(changes)){
      if(!rows.some(r=>r.id===id))throw Error('找不到要修改的编号 '+id);
    }
    return rows.map(r=>({...r,...changes[r.id]}));
  };
  return {...base,...patch,actors:merge(base.actors,patch.actors),objects:merge(base.objects,patch.objects)};
}

export function createWorld(spec) {
  const actors=new Map(), items=new Map(), claims=new Map();
  const ids=new Set();
  function register(record,map) {
    if (!record.id || ids.has(record.id)) throw Error('重复或缺失场景编号 '+record.id);
    if (!Number.isFinite(record.x)||!Number.isFinite(record.z)) throw Error('无效位置 '+record.id);
    ids.add(record.id);
    map.set(record.id, {...record});
  }
  for (const actor of spec.actors) register(actor,actors);
  for (const item of spec.objects) register({...item,enabled:item.enabled??true},items);
  const get=id=>{
    const item=items.get(id);
    if(!item) throw Error('未知物件 '+id);
    return item;
  };
  function reserve(id, actor) {
    const r=get(id);
    if(!r.enabled || !r.actions.includes('sit') || !actors.has(actor)) return false;
    if(claims.has(id)) return claims.get(id)===actor;
    if([...claims.values()].includes(actor))return false;
    claims.set(id,actor);
    return true;
  }
  function release(id,actor){
    return claims.get(id)===actor && claims.delete(id);
  }
  function switchItem(id,on){
    const r=get(id);
    if(!r.actions.includes('toggle')||claims.has(id)) return false;
    r.enabled=!!on;
    return true;
  }
  function place(id,target){
    const r=get(id), dest=items.get(target);
    if(!r.actions.includes('move'))return false;
    if(!actors.has(target) && !(dest?.enabled && dest.actions.includes('support')))return false;
    if([...items.values()].some(v=>v!==r&&v.holder===target))return false;
    r.holder=target;
    return true;
  }
  for(const o of items.values()) if(o.holder && !place(o.id,o.holder))throw Error('物品位置无效 '+o.id);
  // Intersect an entire step with each footprint, including low frame rate steps.
  function blocked(a,b,radius=.18,ignore=null){
    if(Math.abs(b.x)>spec.bounds.x-radius||Math.abs(b.z)>spec.bounds.z-radius)return true;
    for(const item of items.values()){
      if((!item.enabled&&item.type!=='lamp') || !item.size || item.id===ignore)continue;
      let near=0,far=1;
      for(const [axis,i] of [['x',0],['z',1]]){
        const half=item.size[i]/2+radius, c=item[axis]-a[axis], d=b[axis]-a[axis];
        if(Math.abs(d)<1e-8){if(Math.abs(c)>half)far=-1;continue;}
        const t=(c-half)/d,u=(c+half)/d;
        near=Math.max(near,Math.min(t,u));far=Math.min(far,Math.max(t,u));
      }
      if(near<=far)return true;
    }
    return false;
  }
  return {decor:spec.decor,actors,items,get,reserve,release,owner:id=>claims.get(id),switchItem,place,blocked};
}

// Knowledge belongs to the observer. Reports never grant direct sight.
export function createNotebook(){
  const facts=new Map();
  return {
    see(id,where){facts.set(id,{where,source:'self'});},
    hear(id,where,source){facts.set(id,{where,source});},
    recall(id){return facts.get(id);},
    clear(){facts.clear();}
  };
}
