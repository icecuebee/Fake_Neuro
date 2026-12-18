import { Quaternion } from 'three';
import { PALM_DEPTH } from '../avatar/bodyProfile.js';

// 把抓点从物品空间还原到手腕局部坐标。掌面仍由原有 IK 定位，
// 这里只调整手指关节。每个抓点在整个任务中共用，进入抓握前只需标定一次。
export function fingerLimits(hand,contact) {
  const limits=new Map();
  if (!contact?.shape || contact.kind==='杯把') return limits;
  const {along,palm}=hand;
  const center=along.clone().multiplyScalar(hand.span-contact.offset.dot(contact.along))
    .addScaledVector(palm,PALM_DEPTH-contact.offset.dot(contact.normal));
  const axis=along.clone().cross(palm).normalize();
  const radius=contact.width/2;
  function clearance(p){
    const delta=p.clone().sub(center);
    if(contact.shape==='box')return -delta.dot(palm)-radius;
    if(contact.shape==='cup')delta.addScaledVector(axis,-delta.dot(axis));
    return delta.length()-radius;
  }
  for (const digit of hand.digits) {
    if (digit.length<2) continue;
    // 指骨不是无厚度的线。用掌长估算指腹半径，并在相邻关节之间检查中点。
    const pad=Math.min(0.005,hand.span*0.065);
    const fits=angle=>{
      const p=digit[0].node.position.clone().multiplyScalar(hand.scale);
      const q=new Quaternion();
      for(let i=0;i<digit.length;i++){
        const link=digit[i];
        q.multiply(new Quaternion().setFromAxisAngle(link.axis,angle*link.factor)).multiply(link.rest);
        const next=digit[i+1];
        const dir=(next?.node.position ?? link.node.position).clone()
          .multiplyScalar(hand.scale*(next?1:0.72)).applyQuaternion(q);
        for(let j=0;j<2;j++){
          p.addScaledVector(dir,0.5);
          if(clearance(p)<pad)return false;
        }
      }
      return true;
    };
    let lo=0,hi=1.12;
    if(fits(hi)) continue;
    for(let i=0;i<10;i++){
      const mid=(lo+hi)/2;
      if(fits(mid))lo=mid;else hi=mid;
    }
    for(const link of digit)limits.set(link.node,lo);
  }
  return limits;
}
