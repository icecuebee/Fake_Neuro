import * as T from 'three';

export const profiles={
  直接:{poses:['抱臂','叉腰','偏站'],seconds:32,voice:'干脆、务实。先给结论再说理由，不绕弯，不用叠词。',greeting:'来了？有事直说。',accept:'行，尝一口。',cook:'行，我去炒菜。',invite:'菜好了，过来吃。',chat:'你想先解决哪件事？'},
  活泼:{poses:['叉腰','偏站','搭腕'],seconds:21,voice:'热情好奇，喜欢发起活动和接梗，常带具体的追问。',greeting:'嗨！今天有什么新鲜事？',accept:'好呀，我来尝尝！',cook:'好呀，今天我掌勺！',invite:'做好啦，大家快来吃呀！',chat:'快讲讲，今天最开心的事是什么？'},
  温柔:{poses:['搭腕','偏站','轻抱'],seconds:36,voice:'先听出对方的感受，再给一个具体的小建议。说话舒缓，不挖苦。',greeting:'你来了，今天过得还好吗？',accept:'谢谢，辛苦啦。我尝尝。',cook:'好，我去做菜，你歇一会儿吧。',invite:'菜做好了，趁热一起吃吧。',chat:'你慢慢说，我在听。'},
  内敛:{poses:['轻抱','搭腕','抱臂'],seconds:39,voice:'谨慎安静，回答简短，先观察再开口。很少反问，不用感叹号。',greeting:'嗯，你好。',accept:'嗯，尝一点。',cook:'嗯，我来做。',invite:'可以吃了。',chat:'我想先听听你的想法。'},
  慵懒:{poses:['偏站','抱臂','叉腰'],seconds:42,voice:'松弛随性，喜欢省力的做法，有点冷幽默。短句，偶尔自嘲。',greeting:'来了啊，找个地方坐吧。',accept:'那我就不客气了。',cook:'行吧，做个快手菜。',invite:'开饭了，晚了可就凉了。',chat:'要不坐下来慢慢聊？'}
};
const key=id=>'npc.lounge.trait.v1.'+id;
export function initialProfile(actor){
  try{const value=localStorage.getItem(key(actor.id));if(Object.hasOwn(profiles,value))return value}catch{}
  return Object.hasOwn(profiles,actor.style)?actor.style:'直接';
}
export function setProfile(a,style,persist=true){
  if(!Object.hasOwn(profiles,style))return;
  const p=profiles[style];
  a.style=style;a.profile=p;a.greeting=p.greeting;
  a.persona.personality=[style,p.voice];
  a.persona.speech_style={length:style==='内敛'?'一句短句':'一至两句自然口语',
    taboos:a.persona.speech_style?.taboos,example_lines:[p.greeting,p.chat,p.invite]};
  a.persona.gesture_style={summary:p.voice+' 站立时习惯'+p.poses.join('、')};
  a.relax.select(p);
  if(persist)try{localStorage.setItem(key(a.id),style)}catch{}
}

const V=T.Vector3;
// Blend displayed local transforms only. Never feed the interpolated pose back into
// a controller, delay its clock, or change the root used by navigation.
export function poseHandoff(hum){
  const names=['hips','spine','chest','upperChest','neck','head'];
  for(const side of ['left','right']){
    for(const joint of ['Shoulder','UpperArm','LowerArm','Hand','UpperLeg','LowerLeg','Foot'])
      names.push(side+joint);
    for(const finger of ['Index','Middle','Ring','Little','Thumb'])
      for(const joint of finger==='Thumb'?['Metacarpal','Proximal','Distal']:['Proximal','Intermediate','Distal'])
        names.push(side+finger+joint);
  }
  const bones=names.map(n=>hum.getNormalizedBoneNode(n)).filter(Boolean).map(b=>({
    b,last:b.quaternion.clone(),from:b.quaternion.clone(),target:b.quaternion.clone()
  }));
  const hips=hum.getNormalizedBoneNode('hips');
  const last=new V(),from=new V(),target=new V();
  let mode,elapsed=1,dirty=false;
  const duration=.46;
  function restore(){
    if(!dirty)return;
    for(const item of bones)item.b.quaternion.copy(item.target);
    if(hips)hips.position.copy(target);
    dirty=false;
  }
  function finish(dt,next){
    if(mode&&mode!==next){
      for(const item of bones)item.from.copy(item.last);
      from.copy(last);elapsed=0;
    }
    mode=next;
    elapsed+=dt;
    const w=T.MathUtils.smoothstep(elapsed,0,duration);
    for(const item of bones){
      if(w<1){
        item.target.copy(item.b.quaternion);
        item.b.quaternion.slerpQuaternions(item.from,item.target,w);
      }
      item.last.copy(item.b.quaternion);
    }
    if(hips){
      if(w<1){target.copy(hips.position);hips.position.lerpVectors(from,target,w)}
      last.copy(hips.position);
    }
    if(w<1){dirty=true;hum.update()}
  }
  return {restore,finish,get active(){return dirty}};
}

export function relaxedStance(a){
  const hum=a.vrm.humanoid,node=n=>hum.getNormalizedBoneNode(n);
  const hips=node('hips'),spine=node('spine');
  const handoff=poseHandoff(hum);
  let saved,profile,pose,elapsed=0,limit=0,weight=0,side=1,change=false;
  function select(p){profile=p;change=true}
  function restore(){
    handoff.restore();
    if(!saved)return;
    hips.position.copy(saved.pos);spine.quaternion.copy(saved.spine);saved=null;
  }
  function apply(dt,blocked,otherPose){
    if(!hips||!spine||!profile)return;
    if(blocked){weight=0;return}
    elapsed+=dt;
    if(elapsed>limit||pose===otherPose)change=true;
    weight=T.MathUtils.clamp(weight+(change?-1:1)*dt*1.24,0,1);
    if(change&&weight===0){
      const choices=profile.poses.filter(x=>x!==pose&&x!==otherPose);
      pose=limit===0?choices[0]:choices[Math.floor(Math.random()*choices.length)];
      side=limit===0?(a.id==='lin'?1:-1):-side;
      elapsed=0;limit=profile.seconds+Math.random()*10;change=false;
    }
    if(!weight)return;
    const w=T.MathUtils.smoothstep(weight,0,1);
    const yaw=a.rig.stance.state.yaw,front=new V(Math.sin(yaw),0,Math.cos(yaw)),right=new V(-front.z,0,front.x);
    const sides=['left','right'],feet=sides.map(s=>node(s+'Foot').getWorldPosition(new V()));
    saved={pos:hips.position.clone(),spine:spine.quaternion.clone()};
    const amount=(pose==='偏站'?.072:pose==='轻抱'?.038:.057)*w;
    const center=hips.getWorldPosition(new V()).addScaledVector(right,side*amount);
    center.y-=amount*.3;
    hips.position.copy(hips.parent.worldToLocal(center.clone()));
    const axis=front.clone().applyQuaternion(spine.parent.getWorldQuaternion(new T.Quaternion()).invert());
    spine.quaternion.premultiply(new T.Quaternion().setFromAxisAngle(axis,-side*amount*1.65));
    sides.forEach((s,i)=>a.directorIK.leg(s,feet[i],front,1));
    const phone=a.phone&&a.phone.mode!=='pocket';
    const at=n=>node(n).getWorldPosition(new V());
    const span=at('leftUpperArm').distanceTo(at('rightUpperArm'));
    const waist=T.MathUtils.clamp(span*.46,.112,.158);
    const crossed=!phone&&(pose==='抱臂'||pose==='轻抱');
    // Start with crossed forearms, then fit each palm against the other elbow.
    const start=new Map();
    if(crossed)for(const s of sides)for(const joint of ['UpperArm','LowerArm','Hand']){
      const b=node(s+joint);start.set(b,b.quaternion.clone());
    }
    for(const hand of sides){
      const sign=hand==='right'?1:-1;
      if(phone&&sign===1)continue;
      let x,y,z,dir,palm;
      if(phone&&(pose==='轻抱'||pose==='搭腕'||pose==='抱臂')){
        // Leave the phone hand and gaze entirely to the phone controller.
        x=.012;y=.124;z=.185;dir=[1,.24,.03];palm=[0,1,0];
      }else if(phone||pose==='叉腰'||pose==='偏站'){
        if(!phone&&sign!==side)continue;
        x=(waist+.025)*sign;y=pose==='叉腰'?.145:.085;z=.015;
        dir=[-sign*.23,-.75,.68];palm=[-sign,0,0];
      }else{
        x=(pose==='搭腕'?.013:-.087)*sign;
        y=pose==='搭腕'?-.015:pose==='轻抱'?.142:.225;
        y+=sign*.035;z=pose==='搭腕'?.193:.192+sign*.024;
        dir=[-sign,pose==='搭腕'?-.52:.3,-.22];palm=[0,-.2,-1];
      }
      const vec=([x,y,z])=>right.clone().multiplyScalar(x).addScaledVector(front,z).setY(y);
      a.directorIK.solve({target:'front',offset:[0,0,0],fingers:'11111',worldGoal:center.clone().add(vec([x,y,z])),
        worldDir:vec(dir).normalize(),worldPalm:vec(palm).normalize(),worldPole:vec([sign*(pose==='叉腰'?1.6:.7),-1,pose==='叉腰'?-.65:.12])},hand,crossed?1:w);
    }
    if(crossed){
      for(let pass=0;pass<3;pass++)for(const hand of sides){
        const sign=hand==='right'?1:-1;
        const other=hand==='right'?'left':'right';
        const elbow=at(other+'LowerArm');
        const rest=elbow.lerp(at(other+'UpperArm'),sign>0?.22:.08).addScaledVector(front,.042);
        const dir=right.clone().multiplyScalar(-sign).addScaledVector(front,-.34).setY(sign*.23).normalize();
        const wrist=rest.addScaledVector(dir,-.074);
        wrist.y=T.MathUtils.clamp(wrist.y,center.y+(pose==='抱臂'?.21:.15)+sign*.038,center.y+.34);
        a.directorIK.solve({target:'front',offset:[0,0,0],fingers:'11111',worldGoal:wrist,worldDir:dir,
          worldPalm:front.clone().negate(),worldPole:right.clone().multiplyScalar(sign*.46).addScaledVector(front,.62).setY(-1)},hand,1);
      }
      for(const [bone,q] of start)bone.quaternion.slerp(q,1-w);
    }
    hum.update();
  }
  return {select,restore,apply,handoff,get reserved(){return pose},get pose(){return weight>.1?pose:null}};
}
