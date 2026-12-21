import {portionsNeeded} from './life.js';
import {tableware} from './tableware.js';
import * as T from 'three';
import {findPath} from './player-route.js';

const V=T.Vector3;
const stations={
  stove:{feet:new V(-2.73,0,-2.63),yaw:Math.PI,pan:new V(-2.5,.978,-3.26)},
  bar:{feet:new V(-3.245,0,-2.105),yaw:0}
};
export function cookingRequest(text){
  return !/别|不要|不用|不想|有没有|会不会|怎么做|做完|做好了|正在|做过/.test(text)
    && /(?:做|炒|烧|煮|准备|弄|来).{0,6}(?:菜|饭|餐|吃的|炒蛋|西红柿|番茄鸡蛋)|颠锅/.test(text);
}

// Search over discrete effects. Only commit an effect when its controller succeeds.
const skills=[
  ...Object.keys(stations).map(at=>({name:'go-'+at,need:{},set:{at}})),
  {name:'take-stove',need:{at:'stove',pan:'stove',ready:false},set:{pan:'hand'}},
  {name:'cook',need:{at:'stove',pan:'hand'},set:{ready:true}},
  {name:'drawer',need:{at:'stove',ready:true,pan:'hand',plate:'drawer'},set:{plate:'hand'}},
  {name:'pour',need:{at:'stove',ready:true,pan:'hand',plate:'hand'},set:{pan:'stove',plated:true}},
  {name:'serve',need:{at:'bar',plate:'hand',plated:true},set:{plate:'bar'}},
  {name:'invite',need:{at:'bar',plate:'bar',plated:true},set:{invited:true}}
];
export function planMeal(start){
  const queue=[[{ready:false,plate:"drawer",...start},[]]],seen=new Set();
  for(const [s,steps] of queue){
    if(s.invited)return steps;
    const key=JSON.stringify(s);
    if(seen.has(key))continue;
    seen.add(key);
    for(const skill of skills)if(Object.entries(skill.need).every(([k,v])=>s[k]===v))
      queue.push([{...s,...skill.set},[...steps,skill]]);
  }
  return [];
}
function makePan(scene){
  const pan=new T.Group(),food=new T.Group();
  scene.add(pan);pan.add(food);
  const mesh=(parent,geo,color,x,y,z)=>{
    const m=new T.Mesh(geo,new T.MeshStandardMaterial({color,roughness:.64}));
    m.position.set(x,y,z);parent.add(m);return m;
  };
  mesh(pan,new T.CylinderGeometry(.176,.123,.075,24),0x383947,0,.038,0);
  mesh(pan,new T.TorusGeometry(.174,.006,6,24),0xbac1c9,0,.076,0).rotation.x=Math.PI/2;
  mesh(pan,new T.BoxGeometry(.043,.04,.25),0x834c31,0,.082,-.276);
  for(let i=0;i<23;i++){
    const r=.027*Math.sqrt(i);
    mesh(food,new T.DodecahedronGeometry(.032),[0xff612d,0xffd653,0x76ab40][i%3],
      r*Math.sin(i*2.4),.087,r*Math.cos(i*2.4)).scale.y=.63;
  }
  return {pan,food};
}
const ease=x=>T.MathUtils.smoothstep(x,0,1);
export function createKitchen({scene,body,log,available,invite,diningSeat,onBite,onFinish}){
  const {pan,food}=makePan(scene);
  const ware=tableware(scene,food,onBite,()=>autonomous&&!available()),{plate,drawer}=ware;
  const table=new V(-3.08,.907,-1.39);
  const bar={feet:stations.bar.feet.clone(),yaw:0};
  let seat;
  const plateGrip=new V(0,.046,.137);
  let waiting=0,responded=false,autonomous=false,savePortion=false,paused=false;
  function suspend(){
    if(!chef||!autonomous||facts.plate==='bar'||ware.guest)return false;
    paused=true;
    return true;
  }
  function resume(a){
    if(!paused||a!==chef)return false;
    route=null;retry=0;paused=false;
    return true;
  }
  let chef=null,location='stove',facts,step,time,route,retry,spine,rest,head,headRest,gripError;
  function place(at){
    location=at;pan.position.copy(stations[at].pan);pan.rotation.set(0,stations[at].yaw,0);
    if(food.parent===pan)food.position.y=0;
  }
  place(location);
  function next(){
    step=planMeal(facts)[0];time=retry=0;route=null;
    if(!step){cancel();return}
    if(step.name==='go-bar'){
      seat=diningSeat(chef);
      table.x=seat==='bar0'?-3.77:seat==='bar2'?-2.47:-3.08;
      bar.feet.x=table.x-.165;
    }
    chef.status=({'go-stove':'去灶台','go-bar':'端盘到吧台',drawer:'拉开抽屉取盘',pour:'装盘并放回炒锅','cook':'翻炒中','serve':'上菜','invite':'招呼大家'})[step.name]??'拿锅';
    log(null,chef.name+' · '+chef.status);
  }
  function start(a,ownMeal=false){
    if(chef)return false;
    autonomous=ownMeal;savePortion=false;
    ware.reset();pan.add(food);food.position.set(0,0,0);food.rotation.set(0,0,0);
    seat=undefined;plate.visible=false;waiting=0;responded=false;
    chef=a;facts={at:null,pan:location,plate:'drawer',ready:false,invited:false};next();return true;
  }
  function restore(){
    if(head){head.quaternion.copy(headRest);head=null}
    if(spine){spine.quaternion.copy(rest);spine=null}
  }
  function cancel(){
    if(!chef)return;
    restore();chef.directorIK.restore();chef.status='';
    ware.end();drawer.position.z=-2.972;
    if(facts.plate!=='bar'){
      plate.visible=false;pan.add(food);food.rotation.set(0,0,0);food.position.set(0,0,0);
      place('stove');
    }
    if(autonomous)onFinish?.(chef,step.name==='aside');
    paused=false;autonomous=false;chef=null;step=null;
  }
  function walk(dt,at){
    const {feet,yaw}=at==='aside'?{feet:new V(seat==='bar0'?-3.16:-3.73,0,-2.13),yaw:0}:at==='bar'?bar:stations[at],pos=chef.vrm.scene.position;
    const clear=(p,q)=>!chef.blocked(p,q)&&(p.equals(q)?p:new T.Line3(p,q).closestPointToPoint(body.pos,true,new V())).distanceTo(body.pos)>=Math.min(.42,pos.distanceTo(body.pos)-.001);
    retry-=dt;
    if(retry<=0){route=findPath(pos.clone(),feet.clone(),clear);retry=.8}
    if(!route?.length)return false;
    if(route.length>1&&pos.distanceTo(route[0])<.14&&clear(pos,route[1]))route.shift();
    const [way,after]=route;
    const done=chef.rig.stance.walkTo(way,after?Math.atan2(after.x-way.x,after.z-way.z):yaw,dt,(q,p)=>!clear(p,q));
    if(done&&after)route.shift();
    return (done||pos.distanceTo(feet)<.017&&!chef.rig.stance.state.stepping)&&!after&&Math.cos(chef.rig.stance.state.yaw-yaw)>.996;
  }
  function update(a,dt){
    if(a!==chef)return;
    restore();
    // Hold the pan and the current pose, but never advance the recipe clock.
    if(paused)return;
    time+=dt;
    if(step.name==='drawer')a.rig.stance.bend(.27*ease(time/.72)*(1-ease((time-1.95)/.9)),dt,true);
    if(step.name==='invite'&&responded&&!ware.guest){
      waiting+=dt;
      // One spoon animation at a time. The cook eats from the kitchen side.
      if(autonomous&&available()&&waiting>=1&&ware.eat(chef,{atCounter:true,limit:Math.min(portionsNeeded(chef),savePortion?3:Infinity)})){
        step={name:'dine'};time=0;chef.status='在吧台用餐';
        chef.life.goal='吃自己的那份';
        log(null,chef.name+' · 在吧台吃饭');
      }
    }
    if(step.name==='dine'&&!ware.guest&&available()){
      step={name:'aside'};time=retry=0;route=null;chef.status='让出上菜位置';
    }
    if(step.name==='aside'){
      if(walk(dt,'aside')||time>4)cancel();
      return;
    }
    if(step.name.startsWith('go-')){
      if(walk(dt,step.set.at)){Object.assign(facts,step.set);next()}
      else if(time>19){log(null,'厨房通道被挡住了，先暂停做菜。');cancel()}
    }
  }
  function pose(a,dt){
    if(a===ware.guest){
      ware.animate(a,dt);
      return;
    }
    if(a!==chef)return;
    const phase=step.name,take=phase.startsWith('take'),serve=phase==='serve',lean=phase==='invite';
    if(!take&&!lean&&facts.pan!=='hand'&&facts.plate!=='hand')return;
    const yaw=a.rig.stance.state.yaw,front=new V(Math.sin(yaw),0,Math.cos(yaw)),right=new V(-front.z,0,front.x);
    const pos=a.vrm.scene.position,hum=a.vrm.humanoid;
    const drive=(side,goal,alpha,open=false)=>a.directorIK.solve({
      target:'front',offset:[0,0,0],fingers:open?'11111':'00000',worldGoal:goal,
      worldDir:front.clone(),worldPalm:open?new V(0,open==='tray'?1:-1,0):right.clone().negate(),
      worldPole:right.clone().multiplyScalar(side==='right'?.7:-.7).setY(-1)
    },side,alpha);
    if(lean){
      const alpha=ease(time/.64)*ease(autonomous?(1-waiting)/.8:(8-waiting)/.8);
      spine=hum.getNormalizedBoneNode('spine');rest=spine.quaternion.clone();
      // Keep the gaze solved by rig.apply while the torso bends over the counter.
      head=hum.getNormalizedBoneNode('head');
      headRest=head.quaternion.clone();
      const look=head.getWorldQuaternion(new T.Quaternion());
      const axis=new V(1,0,0).applyQuaternion(spine.parent.getWorldQuaternion(new T.Quaternion()).invert());
      spine.quaternion.premultiply(new T.Quaternion().setFromAxisAngle(axis,(.265+.022*Math.sin(time*1.65))*alpha));
      head.quaternion.copy(head.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(look));
      for(const side of ['right','left'])drive(side,new V(pos.x+(side==='right'?-.28:.34),.94,-1.81),alpha,true);
      if(time>.72&&!facts.invited&&available()){
        facts.invited=true;
        const current=facts;
        invite(a,seat).finally(()=>{if(current===facts)responded=true});
      }
      if(waiting>8&&available()){
        step={name:'aside'};time=retry=0;route=null;a.status='让出上菜位置';
      }
    }else if(phase==='drawer'||phase==='pour'||facts.plate==='hand'){
      const pulling=phase==='drawer',pouring=phase==='pour';
      const open=pulling?ease((time-.7)/.66)*(1-ease((time-2.34)/.64)):0;
      drawer.position.z=-2.972+.319*open;
      const tray=drawer.position.clone().add(new V(0,-.064,-.184));
      plate.visible=!pulling||open>.05;
      const carry=pos.clone().addScaledVector(right,-.165).addScaledVector(front,.31).setY(1.075);
      const wrist=carry.clone();
      if(pulling){
        const handle=drawer.position.clone().add(new V(0,0,.06));
        const rim=tray.clone().add(new V(0,-.025,.143));
        wrist.copy(handle).lerp(rim,ease((time-1.36)/.46)).lerp(carry,ease((time-1.84)/.87));
      }
      if(serve)wrist.lerp(table.clone().sub(plateGrip),ease(time/.87));
      drive('left',wrist,pulling?ease(time/.69):1,pulling&&time<1.38?false:'tray');
      const hand=hum.getNormalizedBoneNode('leftHand').getWorldPosition(new V());
      plate.position.copy(hand).addScaledVector(front,.137);plate.position.y+=.046;
      if(pulling)plate.position.lerp(tray,1-ease((time-1.82)/.42));
      if(serve)plate.position.lerp(table,ease((time-.72)/.36));
      if(pulling||pouring){
        const tilt=pouring?ease(time/1.14)*(1-ease((time-1.94)/1.05)):0;
        const grip=stations.stove.pan.clone().add(new V(0,.082,.315));
        const pourGoal=new V(-2.685,1.343,-2.86);
        drive('right',grip.lerp(pourGoal,tilt),1);
        const actual=hum.getNormalizedBoneNode('rightHand').getWorldPosition(new V());
        pan.rotation.set(0,Math.PI,-1.14*tilt,'YXZ');
        pan.position.copy(actual).sub(new V(0,.082,-.315).applyQuaternion(pan.quaternion));
        if(pouring&&time>.72&&food.parent!==plate){
          if(food.parent===pan)scene.attach(food);
          const flow=ease((time-.72)/1.06);
          const target=plate.position.clone().add(new V(0,-.033,0));
          food.position.copy(pan.position).lerp(target,flow);
          food.position.y+=.045*Math.sin(flow*Math.PI);
          food.rotation.set(0,0,tilt*(1-flow));
          if(flow===1){plate.add(food);food.position.set(0,-.033,0)}
        }
      }
      if(pulling&&time>3.12||pouring&&time>3.12||serve&&time>1.14){
        if(pouring)place('stove');
        if(serve)plate.position.copy(table);
        Object.assign(facts,step.set);next();
      }
    }else{
      const cycle=time%3.5,u=cycle%.76/.76;
      const toss=phase==='cook'&&cycle<1.52?Math.sin(Math.PI*u)**2:0;
      const grip=stations.stove.pan.clone().add(new V(0,.082,.315));
      const goal=pos.clone().addScaledVector(right,.23).addScaledVector(front,.315-.075*toss).setY(1.103+.14*toss);
      goal.lerp(grip,take?1:1-ease(time/.6)*ease((28-time)/.68));
      drive('right',goal,take?ease(time/.68):1);
      const wrist=hum.getNormalizedBoneNode('rightHand').getWorldPosition(new V());
      gripError=wrist.distanceTo(goal);
      if(!take){
        pan.rotation.set(-.35*toss,yaw,0,'YXZ');
        pan.position.copy(wrist).sub(new V(0,.082,-.315).applyQuaternion(pan.quaternion));
        food.position.y=.113*toss;
      }
      if((take&&time>.78)||(phase==='cook'&&time>=28)){
        if(take&&gripError>.10){log(null,'手离锅柄太远，暂停操作。');cancel();return}
        Object.assign(facts,step.set);next();
      }
    }
    hum.update();
  }
  return {start,cancel,suspend,resume,get paused(){return paused},update,pose,savePortion(){savePortion=true},get autonomous(){return autonomous},eat:ware.eat,endMeal:ware.end,get guest(){return ware.guest},get mouth(){return ware.mouth},get actor(){return chef},
    gaze:a=>a===ware.guest?plate.position:ware.guest?ware.guest.rig.getHeadWorld(new V()):facts?.invited?body.pos.clone().setY(1.42):plate.visible?plate.position:pan.position,
    snapshot:()=>({autonomous,paused,elapsed:time,phase:step?.name,seat,guest:ware.guest?.id,bites:ware.bites,remaining:food.parent===plate?ware.serving.left:0,onSpoon:ware.serving.held,utensil:ware.utensil,clearance:ware.clearance,raise:ware.raise,plate:plate.visible?plate.position.toArray():null,plated:food.parent===plate,actor:chef?.id,pan:pan.position.toArray(),location:chef?facts.pan:location,gripError})};
}
