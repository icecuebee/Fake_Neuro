import {Box3,MathUtils,Raycaster,Vector2,Vector3,Line3} from 'three';
import {findPath} from './player-route.js';

// The decor is batched. Separate logical volumes retain individual seats
// and work stations without adding hidden meshes to the scene.
export function roomTargets(world){
  const targets=[];
  function add(id,label,x,z,w,d,h,standX,standZ,yaw,seat=false){
    targets.push({id,label,seat,yaw,end:new Vector3(standX,0,standZ),
      box:new Box3(new Vector3(x-w/2,.03,z-d/2),new Vector3(x+w/2,h,z+d/2))});
  }
  for(const o of world.items.values()){
    if(o.style==='stool'){
      add(o.id,o.name,o.x,o.z,...o.size,.96,o.x,o.z+.47,Math.PI,true);
      continue;
    }
    if(!['sofa','solo'].includes(o.style))continue;
    add(o.id,o.name,o.x,o.z,...o.size,o.height,o.x-Math.sin(o.yaw)*.69,
      o.z-Math.cos(o.yaw)*.69,o.yaw+Math.PI,true);
    const t=targets.at(-1);
    const back=t.box.clone();
    back.max.y=.92;
    if(o.style==='solo')back.max.z=o.z-.15;
    else back.min.x=o.x+.15;
    t.back=back;
  }
  for(const [id,name,x,w] of [['prep','备餐台',-3.74,1.12],['stove','灶台',-2.72,.92],
    ['storage','橱柜',-1.81,.9],['sink','水槽',-.47,1.78]]){
    add(id,name,x,-3.31,w,.77,2.78,x,-2.43,Math.PI);
  }
  add('fridge','冰箱',1.31,-3.25,.84,.8,2.03,1.31,-2.32,Math.PI);
  add('bar','吧台',-3.08,-1.46,2.44,.7,.91,-1.35,-1.46,-Math.PI/2);
  return targets;
}

export function playerNavigation({stage,world,body,legs,actors,log,playerId,seatActor,seatNpc}){
  const canvas=stage.canvas,ray=new Raycaster(),mouse=new Vector2();
  const targets=roomTargets(world),hit=new Vector3(),segment=new Line3(),near=new Vector3();
  let active=null,pending=null,route=[],phase='idle',down=null,elapsed=0;
  legs.seat=0;
  const clear=(p,q)=>!world.blocked(p,q,.19)&&actors.every(a=>{
    const c=a.vrm.scene.position;
    const closest=p.equals(q)?p:segment.set(p,q).closestPointToPoint(c,true,near);
    return closest.distanceTo(c)>=Math.min(.46,p.distanceTo(c))-.0001;
  });
  function release(){
    if(active?.seat)world.release(active.id,playerId);
    active=null;phase='idle';route=[];elapsed=0;
  }
  function reset(){
    release();pending=null;legs.seat=0;
  }
  function cancel(){
    pending=null;
    if(legs.seat>0)phase='rise';
    else release();
  }
  function go(target){
    if(target.seat&&world.owner(target.id)&&world.owner(target.id)!==playerId){
      log(null,'这个位置已经有人了。');return;
    }
    if(legs.seat>0){
      pending=active===target?null:target;phase='rise';return;
    }
    release();
    route=findPath(body.pos.clone(),target.end,clear);
    if(!route||actors.some(a=>a.vrm.scene.position.distanceTo(target.end)<.43)){
      log(null,'通道被挡住了，暂时走不过去。');return;
    }
    if(target.seat&&!world.reserve(target.id,playerId))return;
    if(target.seat)legs.hipHeight=world.get(target.id).height+.10;
    active=target;phase='walk';
  }
  function pick(e){
    const r=canvas.getBoundingClientRect();
    mouse.set(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height);
    ray.setFromCamera(mouse,stage.camera);
    let best=null,distance=Infinity;
    for(const t of targets){
      for(const box of [t.box,t.back]){
        if(!box||!ray.ray.intersectBox(box,hit))continue;
        const d=hit.distanceTo(ray.ray.origin);
        if(d<distance){best=t;distance=d}
      }
    }
    return best;
  }
  canvas.addEventListener('pointerdown',e=>{
    down=e.isPrimary&&e.button===0?{x:e.clientX,y:e.clientY,id:e.pointerId}:null;
  });
  canvas.addEventListener('pointermove',e=>{
    if(down&&Math.hypot(e.clientX-down.x,e.clientY-down.y)>5)down=null;
    if(!e.buttons)canvas.style.cursor=pick(e)?'pointer':'';
  });
  canvas.addEventListener('pointercancel',()=>{down=null});
  canvas.addEventListener('pointerup',e=>{
    if(!down||e.pointerId!==down.id)return;
    down=null;
    const t=pick(e);
    if(!t)return;
    const actor=seatActor();
    if(t.seat&&actor!==playerId)seatNpc(actor,t.id);
    else go(t);
  });
  function update(dt){
    if(body.movingByKey)cancel();
    if(!active)return false;
    if(phase==='walk'){
      elapsed+=dt;
      if(elapsed>24){log(null,'路线受阻，已停止。');release();return false}
      if(!clear(body.pos,route[0])){
        route=findPath(body.pos.clone(),active.end,clear);
        if(!route){log(null,'通道被挡住了。');release();return false}
      }
      if(route.length>1&&body.pos.distanceTo(route[0])<.14&&clear(body.pos,route[1]))route.shift();
      const next=route[0],prev=body.pos.clone();
      body.update(dt,{enabled:false,approach:{x:next.x,z:next.z,yaw:active.yaw}});
      if(!clear(prev,body.pos)){body.teleport(prev.x,prev.z);return true}
      if(body.pos.distanceTo(next)<.018){
        if(route.length>1)route.shift();
        else {body.teleport(next.x,next.z);phase='turn'}
      }
      return true;
    }
    if(phase==='turn'){
      const delta=active.yaw-body.yaw,turn=Math.atan2(Math.sin(delta),Math.cos(delta));
      body.setYaw(body.yaw+MathUtils.clamp(turn,-dt*3.7,dt*3.7));
      if(Math.abs(turn)<.025){
        body.setYaw(active.yaw);
        if(active.seat)phase='lower';
        else release();
      }
      return true;
    }
    if(phase==='lower'||phase==='rise'){
      legs.seat=MathUtils.clamp(legs.seat+(phase==='lower'?1:-1)*dt/.74,0,1);

      const t=MathUtils.smootherstep(legs.seat,0,1);
      const stool=world.get(active.id).style==='stool';
      const dist=(stool?-.49:.635)*t;
      body.teleport(active.end.x-body.forward.x*dist,active.end.z-body.forward.z*dist,active.yaw);
      if(legs.seat===1)phase='seated';
      if(!legs.seat){release();const next=pending;pending=null;if(next)go(next)}
    }
    return true;
  }
  return {update,reset,cancel,snapshot:()=>({phase,target:active?.id,pos:body.pos.toArray(),yaw:body.yaw})};
}
