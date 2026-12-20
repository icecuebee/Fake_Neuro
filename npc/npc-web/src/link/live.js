import {Quaternion} from 'three';

const origin="http://127.0.0.1:4180";
let pose, epoch=-1, last;
// A pose can bridge a short rendering gap, but never extends the 450 ms
// observation window or manufactures extra camera samples for the NPC.
const HOLD_MS=750, FADE_MS=300;
const valid=q=>Array.isArray(q)&&q.length===4&&q.every(Number.isFinite)&&Math.abs(Math.hypot(...q)-1)<=.02;
const armBones=['left','right'].flatMap(side=>['Shoulder','UpperArm','LowerArm','Hand'].map(b=>side+b));
const arms=new Map();
function stabilizeArms(bones,at){
  for(const key of armBones){
    const prev=arms.get(key);
    const gap=prev?at-prev.at:Infinity;
    const q=bones[key];
    if(!valid(q)){
      if(gap<220)bones[key]=prev.smooth.toArray();
      continue;
    }
    const value=new Quaternion().fromArray(q).normalize();
    // A single very fast reversal often belongs to a bad landmark. Confirm
    // only large jumps on the next packet. Normal waving needs no lookahead.
    if(gap<180 && value.angleTo(prev.value)>.55 &&
       (!prev.pending || value.angleTo(prev.pending)>value.angleTo(prev.value))){
      prev.pending=value;
      prev.at=at;
      bones[key]=prev.smooth.toArray();
      continue;
    }
    // The upper arm and elbow can both jitter below the jump threshold.
    // Smooth once per camera packet, not once per render or observer.
    const smooth=value.clone();
    if(gap<180){
      const angle=prev.smooth.angleTo(value);
      // An occasional long frame must not open the gate on a bad sample.
      // With a consistently slower camera, allow normal motion in real time.
      const period=Math.min(gap,prev.gap);
      const limit=key.endsWith('UpperArm') ? .20 : .26;
      const step=limit+Math.max(0,period-40)*.018;
      const blend=Math.min(1-Math.exp(-gap/36),step/Math.max(angle,1e-6));
      smooth.copy(prev.smooth).slerp(value,blend);
      bones[key]=smooth.toArray();
    }
    arms.set(key,{at,value,smooth,gap});
  }
}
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
    if(live() && p.at<=pose.at)return;
    if(!live()){epoch--;arms.clear();}
    const bones={...p.bones};
    stabilizeArms(bones,p.at);
    pose={...p,bones};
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
export function applyLive(vrm,gripping=false,manual=false){
  if(!pose)return;
  const age=Date.now()-pose.at;
  const fresh=age<450;
  if(!fresh&&(manual||gripping||age>=HOLD_MS+FADE_MS))return;
  const fade=Math.max(0,(age-HOLD_MS)/FADE_MS);
  const base={bones:[],face:[]};
  previous.set(vrm,base);
  for(const [name,q] of Object.entries(pose.bones)){
    if(!/^(spine|chest|upperChest|neck|head|(left|right)(Shoulder|UpperArm|LowerArm|Hand|(Thumb|Index|Middle|Ring|Little)(Metacarpal|Proximal|Intermediate|Distal)))$/.test(name))continue;
    if(!valid(q))continue;
    // Reflect local rotations through the sagittal plane: S R S, S=diag(-1,1,1).
    const target=name.replace(/^(left|right)/,side=>side==="left"?"right":"left");
    // Keep IK and the grip intact; a tracked wrist must not move the hand off the cup.
    if(gripping && !/^(head|neck|left)/.test(target))continue;
    const node=vrm.humanoid.getNormalizedBoneNode(target);
    if(!node)continue;
    const rest=node.quaternion.clone();
    base.bones.push([node,rest]);
    node.quaternion.set(q[0],-q[1],-q[2],q[3]).normalize();
    if(fade)node.quaternion.slerp(rest,fade);
  }
  if(!fresh)return;
  const em=vrm.expressionManager;
  for(const [source,value] of Object.entries(pose.face)){
    const name=source.replace(/(Left|Right)$/,side=>side==="Left"?"Right":"Left");
    if(Number.isFinite(value)&&em?.getExpression(name)){
      base.face.push([name,em.getValue(name)??0]);
      em.setValue(name,Math.min(1,Math.max(0,value)));
    }
  }
}
