import {Vector3,Quaternion,Matrix4} from 'three';

// Normalized bones have different rest axes on different avatars. Measure the
// palm plane and each joint direction instead of assuming a local bend axis.
export function phoneGrip(bone,hand){
  const digits=['Index','Middle','Ring','Little'].map(name=>
    ['Proximal','Intermediate','Distal'].map(j=>bone('right'+name+j)));
  const thumb=['Metacarpal','Proximal','Distal'].map(j=>bone('rightThumb'+j));
  const joints=[hand,...digits.flat(),...thumb].filter(Boolean);
  const saved=joints.map(()=>new Quaternion());
  let applied=false;
  const world=b=>b.getWorldPosition(new Vector3());
  const orientation=b=>b.getWorldQuaternion(new Quaternion());
  function restore(){
    if(applied)joints.forEach((b,i)=>b.quaternion.copy(saved[i]));
    applied=false;
  }
  function apply(phone,weight,swipe){
    if(!digits.flat().every(Boolean)||!thumb.every(Boolean))return;
    joints.forEach((b,i)=>saved[i].copy(b.quaternion));
    applied=true;
    const frame=orientation(phone);
    const unit=(x,y,z)=>new Vector3(x,y,z).normalize().applyQuaternion(frame);
    const across=world(digits[1][0]).sub(world(hand)).normalize();
    const up=world(digits[0][0]).sub(world(digits[3][0]));
    const normal=across.clone().cross(up).normalize();
    up.crossVectors(normal,across);
    const basis=(x,y,z)=>new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,y,z));
    const x=unit(1,.38,.12),z=x.clone().cross(unit(-.38,1,0)).normalize();
    const turn=basis(x,z.clone().cross(x),z).multiply(basis(across,up,normal).invert());
    function rotate(b,q){
      const parent=orientation(b.parent);
      const target=parent.clone().invert().multiply(q).multiply(parent).multiply(b.quaternion);
      b.quaternion.slerp(target,weight);
    }
    rotate(hand,turn);
    function aim(b,child,dir){
      const from=world(child).sub(world(b)).normalize();
      rotate(b,new Quaternion().setFromUnitVectors(from,dir));
    }
    digits.forEach(([base,mid,end],i)=>{
      aim(base,mid,unit(1,.21-i*.07,.04));
      aim(mid,end,unit(1,.12-i*.05,-.13));
      const last=world(end).sub(world(mid)).normalize();
      rotate(end,new Quaternion().setFromUnitVectors(last,unit(.65,0,-.7)));
    });
    aim(thumb[0],thumb[1],unit(.48,1,-.44));
    aim(thumb[1],thumb[2],unit(1,.15+swipe*.82,.1));
    const last=world(thumb[2]).sub(world(thumb[1])).normalize();
    rotate(thumb[2],new Quaternion().setFromUnitVectors(last,unit(1,.14+swipe*.45,.14)));
  }
  return {restore,apply};
}
