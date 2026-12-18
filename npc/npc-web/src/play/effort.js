import { MathUtils, Vector3 } from 'three';

const { clamp, smootherstep }=MathUtils;
const gravity=9.81;

// 没有称重数据，标准盒子的相对负载为 1。相似形体积随尺寸三次方变化。
export function relativeMass(prop) {
  return ({box:1,cup:0.46,ball:0.24}[prop.type]??0)*prop.scale**3;
}

// 在每个任务内部保存运动历史。只把响应加到骨架上，绝不让物品脱离掌面。
export function createEffort(mass) {
  const previous=new Vector3(),speed=new Vector3(),accel=new Vector3();
  const result={left:0,right:0,total:0,compression:0,back:0,side:0};
  let started=false;
  return function sample(goal,dt,support,contacts,brace=1,paired=false) {
    if(!(dt>0))return result;
    if(!started){previous.copy(goal);started=true;}
    const velocity=goal.clone().sub(previous).divideScalar(dt);
    const a=velocity.clone().sub(speed).divideScalar(dt).clampLength(0,5);
    previous.copy(goal);speed.copy(velocity);
    accel.lerp(a,1-Math.exp(-18*dt));

    // 垂直加速增加托举需求，减速时反向。两手以抓点间距作力臂，
    // 横向启动和刹车时在两掌之间转移一部分负载，合力保持不变。
    const g=gravity+accel.y;
    const total=mass*clamp(support,0,1)*g/gravity;
    let right=contacts[0].side==='right'?1:0;
    if(contacts.length===2){
      const l=contacts.find(c=>c.side==='left').offset.x;
      const r=contacts.find(c=>c.side==='right').offset.x;
      const arm=Math.abs(r-l);
      if(arm>1e-4)right=clamp((-l-accel.x/g*arm*0.48)/(r-l),0.25,0.75);
    }
    result.total=total;
    result.right=total*right;
    result.left=total-result.right;

    // 发力前先屈膝，提起后蹬伸，向下放时再屈膝承接。髋和肩分开响应。
    const load=Math.min(1.45,total*brace)*(paired?0.32:1);
    const rising=smootherstep(velocity.y,0,0.22);
    const lowering=smootherstep(-velocity.y,0,0.15);
    const follow=1-Math.exp(-16*dt);
    const flex=0.045-0.029*rising+0.014*lowering;
    result.compression+=follow*(load*flex-result.compression);
    result.back+=follow*(load*(0.043+0.007*accel.z)-result.back);
    result.side+=follow*(load*(0.018*(1-2*right)+0.012*accel.x)-result.side);
    for(const c of contacts){
      const demand=Math.min(1.3,result[c.side]*Math.sqrt(contacts.length))*(paired?0.32:1);
      c.pressure=(c.pressure??0)+follow*(demand-(c.pressure??0));
    }
    return result;
  };
}

// 受力交接与物品唯一持有者分开。先确认掌面到位，再开始承重。
export function npcSupport(job) {
  const {phase,elapsed,giver,taker,holder}=job;
  if(phase==='close')return giver==='npc'?smootherstep(elapsed,0.04,0.29):0;
  if(phase==='open')return 1-smootherstep(elapsed,0,0.22);
  if(phase==='secure'){
    const take=0.5*smootherstep(elapsed,0.04,0.29);
    return giver==='npc'?1-take:take;
  }
  if(phase==='release'){
    const take=0.5+0.5*smootherstep(elapsed,0,0.23);
    return taker==='npc'?take:1-take;
  }
  return holder==='npc'?1:0;
}

// 最后一小段先减速，目标高度仍交给原有路径求解，避免落台后反弹或下穿。
export function placementSpeed(height,cruise) {
  return cruise*(0.20+0.80*smootherstep(height,0.008,0.115));
}
