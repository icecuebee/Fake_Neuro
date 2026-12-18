import { MathUtils, Quaternion, Vector3 } from 'three';

const pos = b => b.getWorldPosition(new Vector3());
const rot = b => b.getWorldQuaternion(new Quaternion());
const { smoothstep, clamp } = MathUtils;

// 点到骨段的最近距离。半径按实际臂长缩放，不依赖角色网格或服装。
function gap(p,a,b) {
  const axis=b.clone().sub(a);
  const u=clamp(p.clone().sub(a).dot(axis)/Math.max(1e-9,axis.lengthSq()),0,1);
  return a.clone().addScaledVector(axis,u).distanceTo(p);
}

// 固定肩和腕，两段臂长确定肘所在的圆。沿圆寻找同时避开膝盖、躯干
// 并使前臂接近手掌方向的姿势。保留原先的肩部运动与肘屈伸角度。
export function createElbowGuide(vrm, side) {
  const bone=k=>vrm.humanoid.getNormalizedBoneNode(k);
  const pelvis=bone('hips'),neck=bone('neck')??bone('head');
  const knees=['left','right'].map(s=>bone(s+'LowerLeg')).filter(Boolean);
  const sign=side==='right'?1:-1;
  return (job,shoulder,solution,length,axes,dt)=>{
    if (!job.sequenced || job.protected || !neck || !pelvis) return;
    const {elbow,wrist}=solution;
    const ray=wrist.clone().sub(shoulder).normalize();
    const local=elbow.clone().sub(shoulder);
    const center=shoulder.clone().addScaledVector(ray,local.dot(ray));
    const x=elbow.clone().sub(center), y=ray.clone().cross(x);
    if(x.lengthSq()<1e-9)return;
    const base=pos(pelvis),top=pos(neck),legs=knees.map(pos);
    const outward=axes.right.clone().multiplyScalar(sign);
    const nearKnee=legs.reduce((max,k)=>Math.max(max,1-smoothstep((wrist.y-k.y)/length,-0.12,0.38)),0);
    const palm=job.contact?.along;
    const deficit=(dist,min)=>Math.max(0,min-dist/length);
    const score=t=>{
      const p=center.clone().addScaledVector(x,Math.cos(t)).addScaledVector(y,Math.sin(t));
      const fore=wrist.clone().sub(p).normalize();
      const middle=p.clone().lerp(wrist,0.5);
      const torso=Math.min(gap(p,base,top),gap(middle,base,top));
      let cost=0.065*t*t+0.025*(t-(job.swivel??0))**2+20*deficit(torso,0.35)**2;
      for(const knee of legs)cost+=34*deficit(gap(knee,p,wrist),0.29)**2;
      // 优先让肘位于同侧。抓握时用肘位承担部分翻腕，避免腕部长期贴住极限。
      cost+=5*deficit(p.clone().sub(shoulder).dot(outward),-0.03)**2;
      // 起身时在膝盖外侧预留通道，避免从膝内侧绕出。
      for(const knee of legs)cost+=nearKnee*23*deficit(p.clone().sub(knee).dot(outward),0.25)**2;
      if(palm)cost+=2.6*Math.max(0,0.91-fore.dot(palm))**2;
      return cost;
    };
    // 有界搜索，局部插值消除离散采样造成的跳动。每条手臂保留独立的历史。
    let best=0, value=score(0);
    if(value>1e-6){
      for(let i=-6;i<=6;i++){
        if(!i)continue;
        const cost=score(i*0.16);
        if(cost<value){value=cost;best=i*0.16;}
      }
      for(const step of [0.08,0.04,0.02,0.01]){
        const a=score(best-step),b=score(best+step);
        if(Math.min(a,b)<value){value=Math.min(a,b);best+=a<b?-step:step;}
      }
    }
    const previous=job.swivel??0;
    const change=(clamp(best,-0.96,0.96)-previous)*(1-Math.exp(-16*dt));
    const t=job.swivel=previous+clamp(change,-dt*1.35,dt*1.35);
    elbow.copy(center).addScaledVector(x,Math.cos(t)).addScaledVector(y,Math.sin(t));
  };
}

// 相对本帧已有姿态摆动，保留骨长与原有轴向旋转。只用于未参与任务的一侧。
function swing(parent,child,to,weight){
  const inverse=rot(parent.parent).invert();
  const from=pos(child).sub(pos(parent)).normalize().applyQuaternion(inverse);
  const goal=to.normalize().applyQuaternion(inverse);
  const offset=new Quaternion().setFromUnitVectors(from,goal);
  parent.quaternion.premultiply(new Quaternion().slerp(offset,weight));
}

// 在站姿之后、抓点反解之前处理表演。深蹲优先避膝，双手任务保留两个抓点。
export function expressPosture(frame,reach,stance,gestures) {
  const state=reach.expression;
  if(!state?.amount)return;
  const {drive:d,amount,side}=state;
  const neck=frame.bones.neck?.node;
  const curve=amount*(1-smoothstep(stance.state.pitch,0.28,0.90));
  if(neck && !gestures.neck && d.chin){
    const axis=frame.right.clone().applyQuaternion(rot(neck.parent).invert());
    neck.quaternion.premultiply(new Quaternion().setFromAxisAngle(axis,curve*d.chin*Math.PI/180));
  }
  const free=side==='right'?'left':'right';
  if(!curve || gestures[free+'UpperArm'] || gestures[free+'LowerArm'] ||
    gestures[free+'Hand'] || ['move','hold','return'].includes(reach.stateFor(free)?.phase))return;
  const node=k=>frame.bones[free+k]?.node;
  const shoulder=node('Shoulder'),arm=node('UpperArm'),elbow=node('LowerArm'),hand=node('Hand');
  if(!arm||!elbow||!hand)return;
  const {guard,expand,weary,withdraw,caution}=d;
  const activity=Math.min(1,guard+expand+weary+withdraw);
  if(!activity)return;
  if(shoulder && arm.parent===shoulder){
    const clavicle=pos(arm).sub(pos(shoulder)).normalize();
    clavicle.y+=d.liftShoulder;
    swing(shoulder,arm,clavicle,curve);
  }
  const shield=smoothstep(caution,0.58,0.95);
  const out=frame.right.clone().multiplyScalar(free==='right'?1:-1);
  const forward=frame.forward;
  const upper=out.clone().multiplyScalar(0.20+0.72*expand-0.11*guard-0.09*weary)
    .addScaledVector(forward,0.17*guard+0.11*withdraw+0.29*shield-0.21*expand);
  upper.y=-1;
  const lower=out.clone().multiplyScalar(0.14+0.49*expand-0.36*guard-0.11*withdraw-0.32*shield)
    .addScaledVector(forward,0.24+0.39*guard+0.42*withdraw+0.27*expand-0.19*weary-0.32*shield);
  lower.y=-1+0.67*guard+0.24*caution+0.12*withdraw+0.87*shield;
  swing(arm,elbow,upper,curve*activity);
  swing(elbow,hand,lower,curve*activity);
}

export function supportArm(bone,side,facing,pitch,drop,leg) {
  const upper=bone(side+'UpperArm'), elbow=bone(side+'LowerArm'),hand=bone(side+'Hand');
  if(!upper||!elbow||!hand)return;
  const sideAxis=facing.clone().cross(new Vector3(0,1,0)).multiplyScalar(side==='right'?1:-1);
  const knee=bone(side+'LowerLeg');
  const length=pos(upper).distanceTo(pos(elbow))+pos(elbow).distanceTo(pos(hand));
  const low=smoothstep(pitch,0.28,1.17);
  const depth=smoothstep(drop/leg,0.15,0.62);
  const danger=knee ? 1-smoothstep(gap(pos(knee),pos(elbow),pos(hand))/length,0.17,0.43) : 0;
  const weight=low*(0.48+0.52*Math.max(depth,danger));
  if(!weight)return;
  // 身体下压时，空闲肘略往外打开、前臂抬起，给膝部和地面让位。
  const dir=sideAxis.clone().multiplyScalar(0.48+0.16*depth).addScaledVector(facing,0.12+0.63*depth);
  dir.y=-1+0.70*depth;
  swing(upper,elbow,dir,weight);
  const fore=facing.clone().multiplyScalar(0.70-0.68*depth).addScaledVector(sideAxis,-0.10-0.48*depth);
  fore.y=-0.76;
  swing(elbow,hand,fore,weight);
  if(knee){
    // 收臂经过膝盖时，按实际剩余间隙补一点外展。保持肘角不变。
    const distance=gap(pos(knee),pos(elbow),pos(hand));
    const clearance=1-smoothstep(distance/length,0.06,0.22);
    const lift=pos(elbow).sub(pos(upper)).normalize().addScaledVector(sideAxis,0.40);
    swing(upper,elbow,lift,clearance*smoothstep(low,0,0.50));
  }
}
