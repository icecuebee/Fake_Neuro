const origin="http://127.0.0.1:4180";
let pose, epoch=-1, last;
export const live=()=>!!pose && Date.now()-pose.at<450;
export const liveEpoch=()=>epoch;
export function takeSample(){
  if(last===pose)return false;
  last=pose;
  return true;
}
export function connectPose(){
  if (parent === window) return;
  const ready=()=>parent.postMessage({type:"pose-ready"},origin);
  ready();
  setInterval(ready,900);
  window.addEventListener("message",event=>{
    const p=event.data;
    if(event.source!==parent || event.origin!==origin || p?.type!=="vrm-pose" ||
       !Number.isFinite(p.at) || Math.abs(Date.now()-p.at)>450 || !p.bones || !p.face)return;
    if (live() && p.at <= pose.at) return;
    if(!live())epoch--;
    pose=p;
  });
}
// Restore the previous base before the game evaluates a new pose. Its rig
// doesn't animate every optional finger joint and cannot clear those itself.
const previous=new WeakMap();
export function restoreLive(vrm){
  const base=previous.get(vrm);
  if(!base)return;
  for(const [node,q] of base.bones)node.quaternion.copy(q);
  for(const [name,value] of base.face)vrm.expressionManager?.setValue(name,value);
  previous.delete(vrm);
}
export function applyLive(vrm,gripping=false){
  if(!live())return;
  const base={bones:[],face:[]};
  previous.set(vrm,base);
  for(const [name,q] of Object.entries(pose.bones)){
    if(!/^(spine|chest|upperChest|neck|head|(left|right)(Shoulder|UpperArm|LowerArm|Hand|(Thumb|Index|Middle|Ring|Little)(Metacarpal|Proximal|Intermediate|Distal)))$/.test(name))continue;
    if(!Array.isArray(q)||q.length!==4||!q.every(Number.isFinite)||Math.abs(Math.hypot(...q)-1)>.02)continue;
    // Reflect local rotations through the sagittal plane: S R S, S=diag(-1,1,1).
    const target=name.replace(/^(left|right)/,side=>side==="left"?"right":"left");
    // Keep IK and the grip intact; a tracked wrist must not move the hand off the cup.
    if(gripping && !/^(head|neck|left)/.test(target))continue;
    const node=vrm.humanoid.getNormalizedBoneNode(target);
    if(!node)continue;
    base.bones.push([node,node.quaternion.clone()]);
    node.quaternion.set(q[0],-q[1],-q[2],q[3]).normalize();
  }
  const em=vrm.expressionManager;
  for(const [source,value] of Object.entries(pose.face)){
    const name=source.replace(/(Left|Right)$/,side=>side==="Left"?"Right":"Left");
    if(Number.isFinite(value)&&em?.getExpression(name)){
      base.face.push([name,em.getValue(name)??0]);
      em.setValue(name,Math.min(1,Math.max(0,value)));
    }
  }
}
