import { Group, Vector3, Matrix4, Quaternion } from 'three';
import { describeProp, makeProp, makeStand, grips } from '../play/grasp.js';
import { planContact } from '../play/contactPlan.js';

const up=new Vector3(0,1,0);
function frame({normal,along}){
  const y=normal.clone().cross(along).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(normal,y,normal.clone().cross(y)));
}

// 把握点坐标系对齐到实测掌面。保留水平转向，限制杯口倾斜，避免手垂下时杯子翻转。
export function cupPose(cup,palm,grip){
  const delta=frame(palm).multiply(frame(grip).invert()).normalize();
  const yaw=new Quaternion(0,delta.y,0,delta.w).normalize();
  const tilt=yaw.clone().invert().multiply(delta);
  const angle=tilt.angleTo(new Quaternion());
  const limit=0.30;
  cup.quaternion.copy(yaw).multiply(new Quaternion().slerp(tilt,angle>0?limit*Math.tanh(angle/limit)/angle:0));
  cup.position.copy(palm.point).sub(grip.offset.clone().applyQuaternion(cup.quaternion));
}

export function createIntentScene({stage,rig,playerAvatar,interactions,reset}){
  const actors={npc:rig,player:playerAvatar.rig};
  const group=new Group();
  let prop=describeProp('cup',1,'player');
  const cup=makeProp(prop);
  const place=new Vector3(0.21,Math.max(0.5,(rig.arms.right?.shoulder.y??1.25)-0.18),0.68);
  const stand=makeStand(place,prop);
  group.add(cup,stand);
  stage.scene.add(group);
  const picker=document.getElementById('intent-object');
  let holder='none',standPlaced=false,version=0,contacts,plan;
  function configure(giver){
    prop=describeProp('cup',1,giver);
    cup.scale.x=Math.sign(prop.handleX);
    contacts={npc:grips(prop,'npc',true),player:grips(prop,'player',true)};
    plan=rig.arms.right && playerAvatar.rig.arms.right && planContact(actors,contacts,'give',giver);
  }
  function update(){
    const lab=interactions.exchange.active && interactions.exchange.object!==cup || interactions.tracking.active;
    group.visible=holder!=='none' && !lab;
    if(!group.visible)return;
    stand.visible=standPlaced;
    if(holder==='stand'){
      cup.position.copy(place);
      cup.quaternion.identity();
    } else {
      const palm=actors[holder].readPalm('right');
      if(!palm || (holder==='player'&&!playerAvatar.visible)){group.visible=false;return;}
      cupPose(cup,palm,contacts[holder][0]);
    }
  }
  function set(value){
    if(!['none','npc','player','stand'].includes(value))return false;
    if(interactions.exchange.object===cup)interactions.exchange.stop(true);
    holder=value;picker.value=value;version++;standPlaced=value==='stand';
    configure(holder==='player'?'player':'npc');
    reset();update();
    return true;
  }
  function objects(){
    update();
    if(group.visible)return [{id:'cup-'+version,type:'cup',holder,point:cup.position}];
    const exchange=interactions.exchange;
    if(exchange.active && exchange.object && exchange.object!==cup){
      const {type,holder}=exchange.state;
      return [{id:'exchange-'+type,type,holder,point:exchange.object.getWorldPosition(new Vector3())}];
    }
    const ball=interactions.tracking.object;
    return ball ? [{id:'tracking-ball',type:'ball',holder:interactions.tracking.state.held?'npc':'free',
      point:ball.getWorldPosition(new Vector3())}] : [];
  }
  // 交接后保留同一只杯、同一杯把侧和物体编号。反向递回时重算双方的收回距离。
  function binding(id,from){
    if(id!=='cup-'+version || from!==holder || !group.visible || !['npc','player','stand'].includes(holder))return null;
    return {prop,mesh:cup,standPoint:place.clone(),revealStand(){standPlaced=true;},point:from==='stand'?place.clone():null,update,commit(who){
      if(!['npc','player','stand'].includes(who) || from===who)return false;
      if(holder!==from || id!=='cup-'+version)return false;
      if(who==='stand' && from!=='player')return false;
      if(who==='stand')standPlaced=true;
      holder=who;picker.value=who;
      plan=rig.arms.right && playerAvatar.rig.arms.right && planContact(actors,contacts,'give',who==='stand'?'npc':who);
      update();
      return true;
    }};
  }
  picker.onchange=()=>set(picker.value);
  set('none');
  return {cup,standMesh:stand,objects,update,set,binding,get stand(){return standPlaced?place:null;},get id(){return 'cup-'+version;},get distance(){return plan?.distance;},get holder(){return holder;},
    get pose(){return {position:cup.position.toArray(),rotation:cup.quaternion.toArray(),
      tilt:Math.acos(Math.min(1,up.clone().applyQuaternion(cup.quaternion).y))*180/Math.PI};}};
}
