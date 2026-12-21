import {Vector3} from 'three';
import {bindProfile} from '../play/objectCatalog.js';
import {describeProp} from '../play/grasp.js';
// One authoritative record per object. Only perception adapters see transforms.
// Scene definitions contain data only; controllers own the rendered meshes.
export const supportPoint=(item,table)=>new Vector3(table.x,(table.y??0)+table.height+item.prop.height/2+.009,table.z);
export function fitsInside(item,box){
  return box.container===item.type&&item.prop.width<box.prop.width-.025&&
    item.prop.depth<box.prop.depth-.025&&item.prop.height<box.prop.height-.025;
}
export const insideHeight=(item,box)=>box.prop.height/2-item.prop.height/2-.014;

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
  for(const item of spec.objects){
    const o=bindProfile({...item,enabled:item.enabled??true});
    if(o.type==='cup'||o.type==='box'||o.type==='ball'||o.type==='tool'){
      o.prop=describeProp(o.type,o.scale??1,'player','right',o.dimensions);
      if(!o.prop)throw Error('无效的抓握档案 '+o.id);
    }
    register(o,items);
  }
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
    if(!r.enabled||!r.actions.includes('move'))return false;
    if(dest&&r.prop&&(r.prop.width>dest.size?.[0]||r.prop.depth>dest.size?.[1]))return false;
    if(r.container&&r.holder!==target&&(r.lid>0||r.latched))return false;
    if(items.get(r.holder)?.container&&get(r.holder).lid!==1)return false;
    if(dest?.container){
      if(!dest.enabled||dest.latched||dest.lid!==1||!fitsInside(r,dest))return false;
    }else if(!actors.has(target) && !(dest?.enabled && dest.actions.includes('support')))return false;
    if([...items.values()].some(v=>v!==r&&v.holder===target))return false;
    r.holder=target;
    return true;
  }
  for(const o of items.values())if(o.holder){
    const parent=items.get(o.holder);
    const valid=parent?.container?fitsInside(o,parent)&&parent.enabled&&o.enabled&&
      ![...items.values()].some(other=>other!==o&&other.holder===parent.id):place(o.id,o.holder);
    if(!valid)throw Error('物品位置无效 '+o.id);
  }
  // Intersect an entire step with each footprint, including low frame rate steps.
  function blocked(a,b,radius=.18,ignore=null){
    if(Math.abs(b.x)>spec.bounds.x-radius||Math.abs(b.z)>spec.bounds.z-radius)return true;
    for(const item of items.values()){
      if((!item.enabled&&item.type!=='lamp') || !item.size || item.id===ignore)continue;
      let near=0,far=1;
      for(const [axis,i] of [['x',0],['z',1]]){
        const half=item.size[i]/2+(item.type==='partition'?Math.max(.235,radius)+.02:radius), c=item[axis]-a[axis], d=b[axis]-a[axis];
        if(Math.abs(d)<1e-8){if(Math.abs(c)>half)far=-1;continue;}
        const t=(c-half)/d,u=(c+half)/d;
        near=Math.max(near,Math.min(t,u));far=Math.min(far,Math.max(t,u));
      }
      if(near<=far)return true;
    }
    return false;
  }
  const held=id=>[...items.values()].find(o=>o.holder===id);
  return {decor:spec.decor,actors,items,held,get,reserve,release,owner:id=>claims.get(id),switchItem,place,blocked};
}

export {createNotebook} from '../brain/experience.js';
