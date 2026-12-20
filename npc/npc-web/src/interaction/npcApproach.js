import {Vector3,Quaternion} from 'three';

export const HANDOFF_RANGE=3.25;
const up=new Vector3(0,1,0);
const ground=p=>new Vector3(p.x,0,p.z);

// 站在玩家正前方，间距来自双方的肩宽、臂长与握点。玩家不参与自动走位。
function meeting(body,gap){
  const player=ground(body.pos);
  const front=ground(body.forward).negate();
  const point=player.clone().addScaledVector(front,-gap);
  const yaw=Math.atan2(front.x,front.z);
  const rotation=new Quaternion().setFromAxisAngle(up,yaw);
  return {point,rotation,yaw,player,
    at:(y,z)=>point.clone().addScaledVector(front,z).setY(y),
    matches:b=>Math.hypot(b.pos.x-player.x,b.pos.z-player.z)<0.03 &&
      -(b.forward.x*front.x+b.forward.z*front.z)>0.998};
}
export function createNpcApproach({rig,body,scene,occluder}){
  const stance=rig.stance, root=rig.vrm.scene;
  let walking=false,returning=false,waitingForPath=false,goal=null;
  const wall=(a,b)=>occluder.query(ground(a).setY(0.75),ground(b).setY(0.75));
  const distance=()=>Math.hypot(body.pos.x-root.position.x,body.pos.z-root.position.z);
  function blocked(a,b){
    if(wall(a,b))return true;
    const stand=scene.stand;
    if(!stand)return false;
    const path=ground(b).sub(ground(a));
    const t=Math.max(0,Math.min(1,ground(stand).sub(ground(a)).dot(path)/(path.lengthSq()||1)));
    return ground(a).addScaledVector(path,t).distanceTo(ground(stand))<0.19;
  }
  // 只根据角色的实际位移判断退开。以同一次邀请为准，不能每帧追着玩家刷新起点。
  let invitation=null;
  function begin(){
    invitation={at:ground(body.pos),forward:ground(body.forward)};
    goal=null;
  }
  function movementIssue(){
    if(!invitation)return null;
    const drift=ground(body.pos).sub(invitation.at);
    if(drift.dot(invitation.forward)<-0.105)return '玩家已退开，停止交接';
    if(drift.length()>0.48)return '玩家已离开原位置，请重新示意';
    return null;
  }
  function issue(){
    if(!scene.distance || !stance.supported)return '模型无法安全交接';
    const d=distance();
    if(d>HANDOFF_RANGE)return '距离过远，请走近一点';
    if(d<0.48)return '距离太近，请退后一点';
    const s=meeting(body,scene.distance);
    const facing=ground(root.position).sub(s.player).dot(ground(body.forward))/d;
    if(facing<0.52)return '请面向 NPC 再伸手';
    if(wall(root.position,s.player) || blocked(root.position,s.point))return '通路被挡住，请换个位置';
    return null;
  }
  function step(dt){
    if(!goal || !goal.matches(body))goal=meeting(body,scene.distance);
    returning=waitingForPath=false;walking=true;
    return stance.walkTo(goal.point,goal.yaw,dt,(next,prev)=>blocked(prev,next))?goal:null;
  }
  function finish(){
    invitation=goal=null;
    returning=walking || returning;
    walking=false;
  }
  function retreat(dt){
    if(!returning)return;
    const player=ground(body.pos);
    const stop=(next,prev)=>{
      const gap=ground(next).distanceTo(player);
      waitingForPath=blocked(prev,next) || (gap<0.48 && gap<ground(prev).distanceTo(player));
      return waitingForPath;
    };
    if(stance.walkTo(stance.home,0,dt,stop)){
      returning=false;
      stance.reset();
    }
  }
  return {blocked,issue,begin,movementIssue,step,finish,retreat,distance,get returning(){return returning;},
    get waitingForPath(){return returning && waitingForPath;},clear:()=>!wall(root.position,body.pos)};
}
