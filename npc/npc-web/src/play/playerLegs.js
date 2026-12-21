import {Vector3,Quaternion,MathUtils} from 'three';

// Sagittal two-link IK. Only the swing foot lifts; the support foot stays at floor height.
export function gait(phase, weight, direction, side, a, b, stride, drop) {
  const angle=phase+(side==='left'?0:Math.PI);
  const lift=weight*.092*Math.max(0,Math.cos(angle))**2;
  const x=direction*weight*stride*Math.sin(angle);
  const y=a+b-drop-lift;
  const distance=Math.min(a+b,Math.hypot(x,y));
  const acos=v=>Math.acos(MathUtils.clamp(v,-1,1));
  const knee=acos((distance*distance-a*a-b*b)/(2*a*b));
  const thigh=Math.atan2(x,y)+acos((a*a+distance*distance-b*b)/(2*a*distance));
  return {thigh,knee,ankle:knee-thigh-1.3*lift};
}

// Applied after reach stance, before VRM normalized bones are copied to the mesh.
export function playerLegs(vrm,body) {
  const node=name=>vrm.humanoid.getNormalizedBoneNode(name);
  const hips=node('hips');
  const legs=['left','right'].map(side=>({side,thigh:node(side+'UpperLeg'),shin:node(side+'LowerLeg'),foot:node(side+'Foot')}));
  if(!hips || legs.some(l=>!l.thigh || !l.shin || !l.foot))return {restore(){},apply(){}};
  const point=b=>b.getWorldPosition(new Vector3());
  const {thigh,shin,foot}=legs[0];
  const a=point(thigh).distanceTo(point(shin)), b=point(shin).distanceTo(point(foot));
  const seatHeight=point(hips).y-a+.012;
  const last=body.pos.clone(), axis=new Vector3(), local=new Vector3(), q=new Quaternion();
  const backup=[];
  let lastYaw=body.yaw, phase=0, stride=.19, weight=0, direction=1, savedY=null;
  function restore(){
    for(const [bone,rot] of backup)bone.quaternion.copy(rot);
    backup.length=0;
    if(savedY!=null)hips.position.y=savedY;
    savedY=null;
  }
  function rotate(bone,amount) {
    if(!bone)return;
    backup.push([bone,bone.quaternion.clone()]);
    local.copy(axis).applyQuaternion(bone.parent.getWorldQuaternion(q).invert());
    bone.quaternion.premultiply(q.setFromAxisAngle(local,amount));
  }
  function apply(dt,seat) {
    if(!hips || !dt)return;
    const dx=body.pos.x-last.x,dz=body.pos.z-last.z, distance=Math.hypot(dx,dz);
    const angle=body.yaw-lastYaw, pivot=Math.abs(Math.atan2(Math.sin(angle),Math.cos(angle)));
    lastYaw=body.yaw;
    last.copy(body.pos);
    if(distance>0.25){weight=0;return;}
    const {x,z}=body.forward;
    const forward=dx*x+dz*z;
    if(Math.abs(forward)>0.0001)direction=Math.sign(forward);
    const turning=pivot<.35?pivot:0;
    const speed=(distance+turning*.145)/dt;
    stride=MathUtils.damp(stride, Math.min(.30*(a+b),.145+speed*.043),10,dt);
    phase+=distance*Math.PI/(2*stride)+turning*2.4;
    weight=MathUtils.damp(weight,Math.min(1,speed/0.9),15,dt);
    if(weight<0.002 && !seat)return;
    axis.set(-z,0,x).normalize();
    savedY=hips.position.y;
    const height=hips.getWorldPosition(local).y;
    const sit=MathUtils.smootherstep(seat,0,1);
    const step=weight*stride*Math.sin(phase);
    const drop=a+b-Math.sqrt((a+b)**2-step**2)+weight*.006;
    hips.position.y-=MathUtils.lerp(drop,Math.max(0,height-(this.hipHeight??seatHeight)),sit)/hips.parent.getWorldScale(local).y;
    for(const leg of legs){
      const pose=gait(phase,weight,direction,leg.side,a,b,stride,drop);
      rotate(leg.thigh, MathUtils.lerp(pose.thigh,1.55,sit));
      rotate(leg.shin, -MathUtils.lerp(pose.knee,1.61,sit));
      rotate(leg.foot, MathUtils.lerp(pose.ankle,0.06,sit));
    }
  }
  return {restore,apply};
}
