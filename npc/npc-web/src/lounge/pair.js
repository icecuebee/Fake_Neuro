import {findPath} from './player-route.js';
import {Vector3,MathUtils} from 'three';
import {grips,socialGrip,describeProp,driveGrips,measureGrips} from '../play/grasp.js';
import {planContact} from '../play/contactPlan.js';

const up=new Vector3(0,1,0);
const pos=a=>a.vrm.scene.position;
const local=(x,y,z,yaw)=>new Vector3(x,y,z).applyAxisAngle(up,yaw);
const cup=describeProp('cup',1,'player');
const base={npc:grips(cup,'npc',true),player:grips(cup,'player',true)};
function rotate(contacts,yaw){
  return contacts.map(c=>({...c,...Object.fromEntries(['offset','normal','along'].map(k=>[k,c[k].clone().applyAxisAngle(up,yaw)]))}));
}
function stableGrip(rig,m,tolerance){
  const hand=rig.reach.stateFor('right');
  return hand?.phase==='hold'&&!hand.limited&&m&&m.gap<tolerance&&m.alignment>.86;
}

// The exchange lab uses the same two contact frames. Here both roots are
// mobile actors in the shared room. Never teleport or create a second cup.
export function createPair({actors,world,nodes,body,log}){
  const item=world.get('cup');
  let task=null,last=null;
  const carrying=a=>item.holder===a.id;
  function carry(a){
    const yaw=a.rig.stance.state.yaw;
    const role=item.gripRole||'npc';
    const hand=rotate(base[role],yaw+(role==='player'?Math.PI:0));
    const target=local(-.135,a.rig.arms.right.shoulder.y-.14,.26,yaw).add(pos(a));
    driveGrips(a.rig,hand,target,1);
  }
  function finish(ok,reason){
    const j=task;
    if(!j)return;
    task=null;
    j.signal.removeEventListener('abort',j.cancel);
    for(const a of actors){
      if(!carrying(a))a.rig.reach.complete();
      a.settleFacing=!ok;
      a.status='';
    }
    last={...j.record,ok,reason,holder:item.holder};
    log(null,reason);
    j.resolve(last);
  }
  function run(kind,a,b,signal){
    if(task||signal.aborted)return Promise.resolve({ok:false});
    const giving=kind==='give',side=a.x<b.x?1:-1;
    const contactRole=carrying(a)&&item.gripRole==='player'?'player':'npc';
    const offset=contactRole==='player'?Math.PI:0;
    const make=role=>giving?rotate(base[role],offset):[socialGrip(kind,role,'right')];
    const ca=make(contactRole),cb=make(contactRole==='npc'?'player':'npc');
    const plan=planContact({npc:a.rig,player:b.rig},{npc:ca,player:cb},kind,'npc');
    if(!plan||!actors.every(x=>x.rig.stance.supported&&!x.move?.seated&&!x.move?.crouched&&!x.move?.phase)||
       (giving?!carrying(a)&&(!a.sees||!world.items.has(item.holder)):kind!=='near'&&actors.some(carrying))){
      log(null,'现在没有合适的站位或空手，先不接触。');return Promise.resolve({ok:false});
    }
    const yaw=side*Math.PI/2,dist=kind==='near'?1.10:plan.distance;
    const mid=new Vector3(0,0,Math.min(a.z,b.z)-.14);
    const pa=mid.clone().setX(-side*dist/2),pb=mid.clone().setX(side*dist/2);
    const goal=pa.clone().add(local(0,plan.height,plan.z,yaw));
    const origin=item.holder;
    const surface=world.items.get(origin);
    const steps=[];
    const enter=(phase,timeout=6)=>steps.push({phase,timeout});
    if(giving&&!carrying(a)){
      enter('走向桌边',10);enter('取杯');enter('抬杯');enter('离开桌边',10);
    }
    enter('走近对方',10);
    if(kind!=='near'){
      enter(giving?'递到面前':'伸手');enter(giving?'确认握稳':'手掌接触');
      enter('收手',3);
    }
    enter('转向玩家',6);
    return new Promise(resolve=>{
      task={kind,a,b,plan,ca:rotate(ca,yaw),cb:rotate(cb,yaw),pa,pb,goal,side,surface,origin,steps,
        phase:'',time:0,stable:0,resolve,signal,record:{kind,initiator:a.id,peer:b.id,contact:false,transfers:0},
        cancel:()=>finish(false,'已停止互动，保留当前物品归属。')};
      signal.addEventListener('abort',task.cancel,{once:true});
    });
  }
  const routes=new WeakMap();
  function walk(a,to,yaw,dt){
    const peer=actors.find(b=>b!==a);
    const clear=(p,q)=>!world.blocked(p,q,.13);
    let route=routes.get(a);
    if(!route?.length||!route.at(-1).equals(to)||!clear(pos(a),route[0])){
      route=findPath(pos(a),to,clear);
      if(!route)return false;
      routes.set(a,route);
    }
    if(route.length>1&&pos(a).distanceTo(route[0])<.13&&clear(pos(a),route[1]))route.shift();
    const [way,next]=route;
    const done=a.rig.stance.walkTo(way,next?Math.atan2(next.x-way.x,next.z-way.z):yaw,dt,(q,p)=>
      !clear(p,q)||q.distanceTo(body.pos)<.43||q.distanceTo(pos(peer))<.43);
    if(done)route.shift();
    return done&&!next;
  }
  function tick(dt){
    const driven=new Set();
    if(task)step(task,dt,driven);
    for(const a of actors){
      if(carrying(a)&&!driven.has(a))carry(a);
      if(task||a.move?.phase||a.move?.seated||a.move?.crouched)continue;
      // After an interruption, finish planting the feet without pursuing the old destination.
      if(a.settleFacing)a.settleFacing=!a.rig.stance.walkTo(pos(a).clone(),0,dt);
      else if(a.rig.stance.state.drop>.001)a.rig.stance.bend(0,dt);
    }
  }
  function step(j,dt,driven){
    const {a,b,plan,pa,pb,side,goal,ca,cb,kind,record,surface}=j;
    const giving=kind==='give';
    const {phase,timeout}=j.steps[0];
    if(j.phase!==phase){
      j.phase=record.phase=phase;
      j.time=j.stable=0;
      a.status=phase;b.status=['走向桌边','取杯','抬杯','离开桌边'].includes(phase)?'等对方拿杯':phase;
    }
    j.time+=dt;
    if(j.time>timeout)return finish(false,phase+'时受阻或没能握稳，已停下。');
    if(actors.some(x=>pos(x).distanceTo(body.pos)<.41))return finish(false,'玩家进入接触区域，先停一下。');
    if(giving&&item.holder!==(record.contact?b.id:record.picked?a.id:j.origin))
      return finish(false,'杯子已被移动，取消递杯。');
    const next=()=>{
      j.steps.shift();
      if(!j.steps.length)finish(true,kind==='near'?'两人走近了。':giving?b.name+'接稳了杯子。':
        kind==='shake'?'两人握了握手。':'两人击了掌。');
    };
    const hold=(ok,seconds)=>{
      j.stable=ok?j.stable+dt:0;
      return j.stable>=seconds;
    };
    const drive=(x,contacts,point,grip)=>{
      driven.add(x);
      driveGrips(x.rig,contacts,point,grip);
      return measureGrips(x.rig,contacts,point);
    };
    if(phase==='走向桌边'){
      // Approach the coffee table across its short dimension.
      const sideOn=surface.size[1]>surface.size[0];
      const pickup=sideOn?new Vector3(surface.x-.48,0,surface.z-.1):new Vector3(surface.x+.10,0,surface.z-.48);
      if(walk(a,pickup,sideOn?Math.PI/2:0,dt))next();
    }else if(phase==='取杯'){
      const p=nodes.get('cup').position.clone();
      // Share the low reach between hips and knees so shorter arms can
      // reach the cup without walking into the table or stretching the rig.
      a.rig.stance.bend(Math.max(.04,a.rig.arms.right.shoulder.y-p.y-.16),dt,true);
      const m=drive(a,base.npc,p,MathUtils.smoothstep(j.time,.32,.86));
      record.gap=m?.gap;
      if(hold(j.time>.86&&stableGrip(a.rig,m,.016),.13)){
        if(!world.place('cup',a.id))return finish(false,'杯子已无法拿起。');
        item.gripRole='npc';record.picked=true;next();
      }
    }else if(phase==='抬杯'){
      a.rig.stance.bend(0,dt);
      if(j.time>.85)next();
    }else if(phase==='离开桌边'){
      if(walk(a,new Vector3(a.x,0,a.z),side*Math.PI/2,dt))next();
    }else if(phase==='走近对方'||phase==='转向玩家'){
      const face=phase==='走近对方'?side*Math.PI/2:0;
      const left=walk(a,pa,face,dt),right=walk(b,pb,-face,dt);
      record.distance=pos(a).distanceTo(pos(b));
      if(left&&right)next();
    }else if(phase==='收手'){
      if(j.time>.65)next();
    }else{
      const touching=phase==='手掌接触'||phase==='确认握稳';
      const target=goal.clone();
      if(touching&&kind==='shake')target.y+=.026*Math.sin(j.time*9);
      a.rig.stance.bend(plan.drop.npc,dt);
      b.rig.stance.bend(plan.drop.player,dt);
      const x=drive(a,ca,target,1);
      const y=drive(b,cb,target,giving?(touching?MathUtils.smoothstep(j.time,0,.36):0):1);
      if(!x||!y)return;
      record.gap=x.estimate.distanceTo(y.estimate);
      const close=stableGrip(a.rig,x,.014)&&stableGrip(b.rig,y,.014)&&record.gap<.017;
      const opposed=-x.actual[0].normal.dot(y.actual[0].normal);
      if(!touching){
        if(hold(close&&(giving||opposed>.86),.10))next();
      }else if(giving){
        if(hold(j.time>.36&&close&&y.gap<.01,.12)){
          if(!world.place('cup',b.id))return finish(false,'接收方无法持杯。');
          item.gripRole=item.gripRole==='player'?'npc':'player';
          record.contact=true;record.transfers++;a.rig.reach.complete();next();
        }
      }else{
        if(record.gap>.045||opposed<.73)return finish(false,'双手已分开，停止接触。');
        if(j.time>(kind==='shake'?1.25:.21)){
          record.contact=true;
          a.rig.reach.complete();b.rig.reach.complete();next();
        }
      }
    }
  }
  return {tick,run,carrying,get active(){return !!task;},snapshot:()=>task?.record??last};
}
