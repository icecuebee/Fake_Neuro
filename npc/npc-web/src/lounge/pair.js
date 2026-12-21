import {mouthFrame} from './tableware.js';
import {supportPoint,insideHeight} from './world.js';
import {findPath} from './player-route.js';
import {Vector3,MathUtils} from 'three';
import {grips,socialGrip,driveGrips,measureGrips} from '../play/grasp.js';
import {planContact} from '../play/contactPlan.js';

const up=new Vector3(0,1,0);
const pos=a=>a.vrm.scene.position;
const local=(x,y,z,yaw)=>new Vector3(x,y,z).applyAxisAngle(up,yaw);
function rotate(contacts,yaw){
  return contacts.map(c=>({...c,...Object.fromEntries(['offset','normal','along'].map(k=>[k,c[k].clone().applyAxisAngle(up,yaw)]))}));
}
function stableGrip(rig,m,tolerance,contacts=[{side:'right'}]){
  return m&&m.gap<tolerance&&m.alignment>.86&&contacts.every(({side})=>{
    const hand=rig.reach.stateFor(side);
    return hand?.phase==='hold'&&!hand.limited;
  });
}

// The exchange lab uses the same two contact frames. Here both roots are
// mobile actors in the shared room. Never teleport or create a second cup.
export function createPair({actors,world,nodes,body,log}){
  const item=world.get('cup');
  const base={npc:grips(item.prop,'npc',true),player:grips(item.prop,'player',true)};
  let task=null,last=null;
  const carrying=a=>!!world.held(a.id);
  function carry(a){
    const yaw=a.rig.stance.state.yaw;
    const held=world.held(a.id),two=held.prop.hands===2;
    const role=held.gripRole||'npc';
    const hand=rotate(role==='own'?grips(held.prop,'npc'):base[role],yaw+(role==='player'?Math.PI:0));
    const target=local(two?0:-.135,a.rig.arms.right.shoulder.y-.14,two?.34:.26,yaw).add(pos(a));
    driveGrips(a.rig,hand,target,1);
  }
  function finish(ok,reason){
    const j=task;
    if(!j)return;
    task=null;
    if(j.kind==='refill')j.surface.flowing=false;
    if(j.kind==='pour'){delete j.object.pouring;delete j.surface.jet}
    j.signal.removeEventListener('abort',j.cancel);
    for(const a of actors){
      if(!carrying(a))a.rig.reach.complete();
      a.settleFacing=!ok;
      a.status='';
    }
    last={...j.record,ok,reason,holder:j.kind==='regroup'?undefined:(j.object??item).holder};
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
       (giving?carrying(b)||(carrying(a)?item.holder!==a.id:!a.sees||!world.items.has(item.holder)):kind!=='near'&&actors.some(carrying))){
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
  // Reuse the exchange approach, walking, contact test and abort behaviour.
  function handle(a,job,signal){
    const object=world.get(job.item),target=world.get(job.table),kind=job.verb;
    const surface=target.container?world.get(target.holder):target;
    const pick=kind==='pick_up',lid=kind==='open'||kind==='close';
    const holding=object.holder===a.id;
    const ready=lid?object.skills.includes(kind)&&object.holder===target.id&&!object.latched&&!carrying(a):
      kind==='release'?holding&&object.skills.includes(kind)&&!object.failed&&target.latched&&
        target.lid===0&&target.requires===object.toolFor:
      kind==='refill'?holding&&object.use==='drink'&&object.servings===0&&target.skills.includes(kind)&&target.stock>0&&!target.failed:
      kind==='pour'?holding&&object.skills.includes(kind)&&object.servings>0&&target.skills.includes('water')&&target.dry:
      kind==='sip'?holding&&object.skills.includes(kind)&&object.servings>0&&job.sip:
      kind==='look'?true:
      object.skills.includes(kind)&&target.skills.includes('support')&&(!target.container||target.lid===1)&&
      (pick?!carrying(a)&&object.holder===target.id:holding&&!world.held(target.id));
    if(task||signal.aborted||!object.enabled||!surface.enabled||!target.enabled||!ready||
       !a.rig.stance.supported||a.move?.phase||a.move?.seated||a.move?.crouched){
      log(null,'无法接触这个物品或桌面，先停下。');return Promise.resolve({ok:false});
    }
    const action={pour:'对准盆土浇水',release:'贴合感应片',pick_up:'拿起',put_down:'放下',open:'打开盒盖',close:'合上盒盖',refill:'接水'};
    const steps=(kind==='sip'?[]:kind==='look'?['寻找水源']:['走向桌边',action[kind],'起身','离开桌边'])
      .map(phase=>({phase,timeout:10}));
    if(kind==='sip'||pick&&job.sip&&object.use==='drink'&&object.servings>0)
      steps.push({phase:'喝水',timeout:5},{phase:'放低杯子',timeout:2});
    return new Promise(resolve=>{
      task={a,kind,object,surface,target,sip:job.sip,origin:object.holder,back:pos(a).clone(),steps,resolve,signal,
        record:{kind,initiator:a.id,object:object.id,surface:target.id,hands:object.prop.hands,contact:false},
        cancel:()=>finish(false,'动作已停止，保留当前物品归属。')};
      signal.addEventListener('abort',task.cancel,{once:true});
    });
  }
  // Finish the interrupted approach in reverse, using the same obstacle and
  // player checks as a normal walk. No item coordinates or state changes.
  function regroup(a,back,signal){
    if(task||signal.aborted||a.move?.seated||a.move?.crouched)return Promise.resolve({ok:false});
    if(pos(a).distanceTo(back)<.045)return Promise.resolve({ok:true});
    return new Promise(resolve=>{
      task={a,kind:'regroup',back,signal,resolve,steps:[{phase:'退回观察位置',timeout:10}],
        record:{kind:'regroup',initiator:a.id},cancel:()=>finish(false,'重新观察已中断。')};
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
      !clear(p,q)||q.distanceTo(body.pos)<.43||!!peer&&q.distanceTo(pos(peer))<.43);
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
      a.status=phase;if(b)b.status=['走向桌边','取杯','抬杯','离开桌边'].includes(phase)?'等对方拿杯':phase;
    }
    j.time+=dt;
    if(j.time>timeout)return finish(false,phase+'时受阻或没能握稳，已停下。');
    if(actors.some(x=>pos(x).distanceTo(body.pos)<.41))return finish(false,'玩家进入接触区域，先停一下。');
    if(kind==='regroup'){
      if(walk(a,j.back,0,dt))finish(true,a.name+' · 重新看一下周围。');
      return;
    }
    if(giving&&item.holder!==(record.contact?b.id:record.picked?a.id:j.origin))
      return finish(false,'杯子已被移动，取消递杯。');
    const {object}=j;
    if(object&&(!object.enabled||!surface.enabled||!j.target.enabled||
        j.target.container&&(j.target.holder!==surface.id||(kind==='release'?
          !record.contact&&(!j.target.latched||j.target.lid!==0):j.target.lid!==1))||
        object.holder!==(record.contact&&kind==='pick_up'?a.id:record.contact&&kind==='put_down'?j.target.id:j.origin)||
        kind==='put_down'&&!record.contact&&world.held(j.target.id)))
      return finish(false,'物品或桌面状态已改变，已停下。');
    const next=()=>{
      j.steps.shift();
      if(!j.steps.length&&kind==='sip')return finish(!!record.drank,record.drank?'喝水动作完成。':'没有喝到水。');
      if(!j.steps.length&&record.blocked){
        record.recoverable=true;
        return finish(false,a.name+' · '+record.blocked);
      }
      const result={pour:'浇好了盆栽。',release:'用磁吸棒松开了搭扣。',open:'打开了盒盖。',close:'合上了盒盖。',refill:'接好了水。',look:'环顾了周围。'}[kind];
      if(!j.steps.length&&result)return finish(true,a.name+result);
      if(!j.steps.length)finish(true,object?a.name+(kind==='pick_up'?'拿起了':'放好了')+object.name+'。':kind==='near'?'两人走近了。':giving?b.name+'接稳了杯子。':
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
    if(phase==='寻找水源'){
      // Scan without consulting any hidden source position.
      const yaw=j.time<1.4?-1.15:j.time<4?1.15:0;
      const seen=a.objects.some(o=>o.possible.includes('refill'));
      const usable=object.holder===a.id||a.objects.some(o=>o.id===object.id&&o.possible.includes('pick_up'));
      if(seen&&usable||a.rig.stance.walkTo(j.back,yaw,dt)&&j.time>=4)next();
    }else if(phase==='贴合感应片'){
      const pad=nodes.get(j.target.id).getObjectByName('pad').getWorldPosition(new Vector3());
      pad.y+=.005;
      const h=object.prop.height/2,center=pad.clone();center.y+=h+.003;
      a.rig.stance.bend(Math.max(.04,a.rig.arms.right.shoulder.y-center.y-.17),dt,true);
      const hands=grips(object.prop,'npc');
      const m=drive(a,hands,center,1);
      const tip=nodes.get(object.id).localToWorld(new Vector3(0,-h,0));
      record.gap=tip.distanceTo(pad);
      if(hold(stableGrip(a.rig,m,.018,hands)&&record.gap<.018,.45)){
        record.contact=true;
        if(object.fault){
          object.failed=true;
          record.blocked=object.name+'没有吸力';
        }else j.target.latched=false;
        next();
      }
    }else if(phase==='对准盆土浇水'){
      // Read the lower edge of the tilted cup in world space on the next frame.
      const {prop}=object,hands=grips(prop,'npc');
      const turn=j.watered?1-MathUtils.smoothstep(j.time-j.watered,0,.68):MathUtils.smoothstep(j.time,.25,1.1);
      object.pouring=true;
      hands[0].along.applyAxisAngle(hands[0].normal,1.15*turn);
      const center=new Vector3(surface.x,surface.height+.21,surface.z-.106);
      a.rig.stance.bend(Math.max(.04,a.rig.arms.right.shoulder.y-center.y-.17),dt,true);
      const m=drive(a,hands,center,1),cup=nodes.get(object.id);
      const rim=cup.localToWorld(new Vector3(0,prop.height/2,prop.width/2));
      const tilt=up.clone().applyQuaternion(cup.quaternion).z;
      if(j.watered){
        if(turn===0){delete object.pouring;next()}
        return;
      }
      if(!surface.dry||object.servings<=0)return finish(false,'不需要继续浇水。');
      record.tilt=tilt;
      record.gap=m?.gap;
      record.offset=Math.hypot(rim.x-surface.x,rim.z-surface.z);
      const aligned=stableGrip(a.rig,m,.022,hands)&&tilt>.68&&record.offset<.13&&
        rim.y>surface.height+.065&&rim.y<surface.height+.32;
      surface.jet=aligned?rim:null;
      if(hold(aligned,.76)){
        object.servings--;surface.dry=false;surface.jet=null;
        j.watered=j.time;record.watered=record.contact=true;
      }
    }else if(phase==='接水'){
      const nozzle=nodes.get(surface.id).getObjectByName('spout').getWorldPosition(new Vector3());
      const center=nozzle.clone();center.y-=object.prop.height/2+.085;
      a.rig.stance.bend(Math.max(.04,a.rig.arms.right.shoulder.y-center.y-.17),dt,true);
      const hands=grips(object.prop,'npc');
      const m=drive(a,hands,center,1);
      const cup=nodes.get(object.id);
      const rim=cup.localToWorld(new Vector3(0,object.prop.height/2,0));
      record.offset=Math.hypot(rim.x-nozzle.x,rim.z-nozzle.z);
      const aligned=stableGrip(a.rig,m,.018,hands)&&record.offset<object.prop.width*.32&&
        nozzle.y-rim.y>.04&&nozzle.y-rim.y<.12&&up.clone().applyQuaternion(cup.quaternion).y>.96;
      surface.flowing=!!aligned&&!surface.fault;
      if(surface.fault&&hold(aligned,.55)){
        record.contact=surface.failed=true;
        record.blocked=surface.name+'没有出水';
        next();return;
      }
      if(surface.fault)return;
      if(hold(aligned,1.2)){
        if(!surface.stock||object.servings!==0)return finish(false,'无法继续接水。');
        const amount=Math.min(surface.stock,object.capacity);
        surface.stock-=amount;object.servings=record.filled=amount;
        surface.flowing=false;record.contact=true;next();
      }
    }else if(phase==='打开盒盖'||phase==='合上盒盖'){
      const opening=kind==='open',end=opening?1:0;
      const grip=nodes.get(object.id).getObjectByName('knob').getWorldPosition(new Vector3());
      const hands=grips({...object.prop,width:.036,depth:.036,hands:1},'npc');
      a.rig.stance.bend(Math.max(.04,a.rig.arms.right.shoulder.y-grip.y-.18),dt,true);
      const m=drive(a,hands,grip,MathUtils.smoothstep(j.time,.15,.6));
      record.gap=m?.gap;
      const aligned=stableGrip(a.rig,m,.028,hands);
      if(hold(j.time>.6&&aligned,.08)){
        if(object.lid===end){
          record.contact=true;a.rig.reach.complete();next();
        }else object.lid=MathUtils.clamp(object.lid+(opening?1:-1)*Math.min(dt,.05)*.70,0,1);
      }
    }else if(phase==='喝水'||phase==='放低杯子'){
      const lifting=phase==='喝水',t=MathUtils.smoothstep(j.time,0,1.05);
      const raise=lifting?t:1-t;
      const {mouth,forward}=mouthFrame(a);
      const {prop}=object,yaw=a.rig.stance.state.yaw;
      const hands=rotate(grips(prop,'npc'),yaw);
      // Roll the wrist towards the face. Read the near rim from the rendered
      // mesh on the following frames, not from the requested IK position.
      const normal=hands[0].normal;
      hands[0].along.applyAxisAngle(normal,-.38*raise);
      const rim=local(0,prop.height/2,-prop.width/2,yaw).applyAxisAngle(normal,-.255);
      const target=local(-.135,a.rig.arms.right.shoulder.y-.14,.26,yaw).add(pos(a));
      target.lerp(mouth.clone().sub(rim).addScaledVector(forward,.006),raise);
      const m=drive(a,hands,target,1);
      if(!lifting){if(t===1)next();return}
      const node=nodes.get(object.id);
      const actual=node.localToWorld(new Vector3(0,prop.height/2,-prop.width/2));
      const tilt=-up.clone().applyQuaternion(node.quaternion).dot(forward);
      record.lipGap=actual.distanceTo(mouth);
      if(hold(t===1&&stableGrip(a.rig,m,.022,hands)&&record.lipGap<.035&&tilt>.10,.32)){
        if(!(object.servings>0))return finish(false,'杯子空了。');
        object.servings--;
        record.drank=true;
        if(kind==='sip')record.contact=true;
        j.sip(record.lipGap);
        next();
      }else if(j.time>3.6){
        log(null,'杯沿没有靠稳，先放低杯子。');next();
      }
    }else if(phase==='走向桌边'){
      // Approach the coffee table across its short dimension.
      const sideOn=surface.size[1]>surface.size[0];
      const offset=kind==='release' ? .21 : object?.container ? .17:object?.prop.hands===2?0:.10;
      const distance=object?Math.min(...surface.size)/2+.14:.48;
      const pickup=sideOn?new Vector3(surface.x-distance,0,surface.z-offset):new Vector3(surface.x+offset,0,surface.z-distance);
      if(walk(a,pickup,sideOn?Math.PI/2:0,dt))next();
    }else if(['取杯','拿起','放下'].includes(phase)){
      const prop=object??item,place=phase==='放下';
      const p=!place?nodes.get(prop.id).position.clone():j.target.container?
        nodes.get(j.target.id).localToWorld(new Vector3(0,insideHeight(prop,j.target),0)):supportPoint(prop,surface);
      const hands=object?rotate(grips(prop.prop,'npc'),surface.size[1]>surface.size[0]?Math.PI/2:0):base.npc;
      // Share the low reach between hips and knees so shorter arms can
      // reach the cup without walking into the table or stretching the rig.
      a.rig.stance.bend(Math.max(.04,a.rig.arms.right.shoulder.y-p.y-.16),dt,true);
      const m=drive(a,hands,p,place?1:MathUtils.smoothstep(j.time,.32,.86));
      record.gap=m?.gap;
      if(hold(j.time>.86&&stableGrip(a.rig,m,.016,hands),.13)){
        if(!world.place(prop.id,place?j.target.id:a.id))return finish(false,'物品已无法拿放。');
        if(place){delete prop.gripRole;a.rig.reach.complete();}
        else prop.gripRole=object?'own':'npc';
        if(object)record.contact=true;
        record[place?'placed':'picked']=true;next();
      }
    }else if(phase==='抬杯'||phase==='起身'){
      a.rig.stance.bend(0,dt);
      if(j.time>.85)next();
    }else if(phase==='离开桌边'){
      if(walk(a,j.back??new Vector3(a.x,0,a.z),object?0:side*Math.PI/2,dt))next();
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
  return {tick,run,handle,regroup,carrying,
    sipping:a=>task?.a===a&&task.phase==='喝水'&&task.time>.88,get active(){return !!task;},snapshot:()=>task?.record??last};
}
