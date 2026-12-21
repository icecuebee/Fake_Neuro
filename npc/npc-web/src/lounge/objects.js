import {Vector3} from 'three';
import {labels} from '../play/objectCatalog.js';

// Only join records AFTER the shared visibility gate has accepted their own target.
// Hidden occupants and supports never become facts through their neighbours.
export function senseTargets(props,nodes,world,a,me,peer){
  return props.filter(o=>o.enabled).map(o=>{
    const {id,type}=o,node=nodes.get(id);
    if(type==='dispenser')return {id,type,holder:'free',point:node.getObjectByName('spout').getWorldPosition(new Vector3())};
    const parent=world.items.get(o.holder);
    if(parent?.container&&(!parent.enabled||parent.lid!==1))return null;
    if(type==='chair')return {id,type,holder:'free',occupied:!!world.owner(id),
      point:node.localToWorld(new Vector3(0,.805,.21))};
    if(type==='table'||type==='planter')return {id,type,holder:'free',point:new Vector3(o.x,o.height,o.z)};
    const holder=o.holder===a.id?'npc':o.holder===me.id?'player':world.actors.has(o.holder)?'peer':'stand';
    if(holder==='peer'&&(!peer?.seen||!peer.visibleBones?.includes('rightHand')))return null;
    return {id,type,holder,inspect:true,point:node.position.clone()};
  }).filter(Boolean);
}
export function perceivedItems(visible,world){
  const ids=new Set(visible.map(v=>v.id));
  const held=visible.some(v=>v.holder==='npc');
  const used=new Set(visible.filter(v=>v.holder==='stand').map(v=>world.get(v.id).holder));
  return visible.filter(v=>{
    const parent=world.get(v.id).holder;
    const box=world.items.get(parent);
    return !box?.container||box.enabled&&box.lid===1&&ids.has(parent);
  }).map(v=>{
    const o=world.get(v.id);
    const support=v.holder==='stand'&&ids.has(o.holder)?o.holder:null;
    const possible=v.possible.filter(k=>o.skills.includes(k)&&
      !(held&&['pick_up','sit'].includes(k))&&(k!=='pick_up'||support)&&
      !(k==='support'&&used.has(v.id)));
    if(o.container){
      possible.splice(0);
      if(support&&!held&&!o.latched)possible.push(o.lid===1?'close':'open');
      if(support&&o.lid===1&&!used.has(v.id))possible.push('support');
    }
    if(o.type==='planter'&&!o.dry)possible.splice(0);
    if(o.type==='dispenser'&&(!o.stock||o.failed))possible.splice(0);
    if(o.toolFor&&!o.failed&&v.holder==='npc'&&o.skills.includes('release'))possible.push('release');
    return {...v,name:o.name,purpose:o.purpose,possible,support,hands:o.prop?.hands,
      use:o.use,relay:o.relay,dry:o.dry,toolFor:o.toolFor,requires:o.requires,latched:o.latched,failed:o.failed,priority:o.priority,receives:o.receives,servings:o.servings,capacity:o.capacity,refillable:o.refillable,
      container:!!o.container,closed:o.container?o.lid===0:undefined,accepts:o.lid===1?o.container:undefined,opened:o.container?o.lid===1:undefined,skills:o.skills};
  });
}
export function descriptions(objects){
  return objects.map(v=>{
    const support=objects.find(o=>o.id===v.support);
    const where=v.holder==='npc'?'自己手里':support?support.name+'上':'';
    const grip=v.container?'':v.hands===2?'双手侧托':v.hands===1?'单手握取':'';
    const actions=v.occupied?'已占用':v.possible.map(k=>labels[k]).join('、')||'暂无可用操作';
    return v.name+'（'+[v.purpose,where,grip,v.type==='planter'?(v.dry?'土壤干燥':'土壤湿润'):'',v.failed?'故障指示灯亮':v.latched?'搭扣未松开':v.requires?'搭扣已松开':'',v.container?(v.opened?'已打开':'尚未打开，内容未知'):'',v.use==='drink'?(v.servings?'有水，余'+v.servings+'口':'已空'):'',actions].filter(Boolean).join('，')+'）';
  }).join('；');
}
export function requestObject(text){
  const cmd=text.replace(/^(?:请|帮我|麻烦你|请你)+/,'').replace(/[。！!吧呀]+$/,'');
  const pick=cmd.match(/^(?:拿起|拿一下|举起|捧起|去拿)(.{1,16})$/);
  if(pick)return {verb:'pick_up',name:pick[1]};
  const put=cmd.match(/^(?:把(.{1,12}?)放(?:到|回|在)(.{1,10}?)上?|放下(.{1,12}))$/);
  if(put)return {verb:'put_down',name:put[1]??put[3],target:put[2]};
  return null;
}
const alias={cup:'杯子',box:'盒子',table:'桌子'};
function matches(o,name){
  return o.name===name||alias[o.type]===name||o.type==='box'&&name==='盒'||o.type==='cup'&&name==='水杯';
}
export function resolveObject(objects,request){
  const {verb,name,target}=request;
  const options=objects.filter(o=>matches(o,name)&&o.possible.includes(verb));
  if(options.length!==1)return null;
  const item=options[0];
  const tables=objects.filter(o=>(o.type==='table'||o.opened&&o.accepts===item.type)&&(verb==='pick_up'?o.id===item.support:
    o.possible.includes('support')&&(!target||matches(o,target))));
  return tables.length===1?{verb,item:item.id,table:tables[0].id}:null;
}
