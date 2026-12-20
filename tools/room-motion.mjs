// A foot in stance stays in world space. The other foot aims beyond the predicted hip
// at touchdown, so the next stride begins without waiting for a distance threshold.
export function walkingFeet(T,legs,home,turn){
  let swing=null,next=0,velocity=new T.Vector3(),spin=0,lastYaw=0,phase=0;
  function reset(){swing=null;velocity.setScalar(0);spin=lastYaw=phase=next=0}
  function advance(dt,offset,before,yaw,goalYaw,delta,arrived,frame,obstacle){
    const v=offset.clone().sub(before).divideScalar(Math.max(.001,dt));
    velocity.lerp(v,1-Math.exp(-dt*17));
    spin=T.MathUtils.damp(spin,(yaw-lastYaw)/Math.max(dt,.001),14,dt);lastYaw=yaw;
    const speed=velocity.length(),drive=Math.min(1,(speed+.115*Math.abs(spin))/.72);
    const duration=.405-.082*drive;
    const rest=(leg,angle,where)=>leg.home.clone().sub(home).applyQuaternion(turn(angle)).add(home).add(where);
    if(!swing){
      const remaining=delta.clone().sub(offset);
      const correction=legs.map(l=>Math.max(l.anchor.distanceTo(rest(l,yaw,offset)),.1*Math.abs(l.yaw-yaw)));
      const moving=(!arrived&&remaining.length()>.018)||Math.abs(goalYaw-yaw)>.07;
      if(moving||Math.max(...correction)>.003){
        const i=moving?next:correction.indexOf(Math.max(...correction)),leg=legs[i];
        const ahead=velocity.clone().multiplyScalar(duration*1.36).clampLength(0,remaining.length());
        if(ahead.dot(remaining)<0)ahead.setScalar(0);
        const landing=offset.clone().add(ahead);
        if(obstacle?.(home.clone().add(landing),home.clone().add(offset)))landing.copy(offset);
        const heading=yaw+T.MathUtils.clamp(goalYaw-yaw,-.48,.48);
        swing={i,age:0,duration:moving?duration:.275,start:leg.anchor.clone(),end:rest(leg,heading,landing),
          from:leg.yaw,heading};
        next=1-i;
      }
    }
    const shift=new T.Vector3();
    if(swing){
      const a=swing,l=legs[a.i];
      a.age+=dt;
      const u=Math.min(1,a.age/a.duration),s=u*u*(3-2*u);
      const span=a.start.distanceTo(a.end),lift=Math.min(.059,.011+span*.102);
      l.anchor.lerpVectors(a.start,a.end,s);
      l.anchor.y+=lift*16*u*u*(1-u)*(1-u)*(1.15-.3*u);
      l.yaw=T.MathUtils.lerp(a.from,a.heading,s);
      phase=(a.i+u)*Math.PI;
      shift.addScaledVector(frame.right,.024*Math.sin(phase)*drive);
      shift.y=-.009*drive*(1+Math.cos(2*phase));
      if(u===1)swing=null;
    }
    return {shift,swing};
  }
  return {advance,reset};
}

// Feed a short steering target into the existing planted-foot IK, retaining its obstacle checks.
export function steer(root,point,heading,yaw,front){
  const dx=point.x-root.position.x,dz=point.z-root.position.z;
  const d=Math.hypot(dx,dz), angle=Math.atan2(dx,dz);
  const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
  const smooth=t=>{t=Math.min(1,Math.max(0,t));return t*t*(3-2*t)};
  const turn=wrap(angle-yaw),error=Math.abs(turn);
  const travel=d>.025;
  const blend=smooth((.28-d)/.255);
  const goal=yaw+wrap((travel?angle+wrap(heading-angle)*blend:heading)-yaw);
  let speed=(.22+.78*smooth(d/.36))*(1-.91*smooth(error/2.42)*(1-blend));
  const aim=point.clone();
  if(d>.20){
    const lead=Math.min(.24,d*.78);
    const steerAngle=angle-Math.max(-1.1,Math.min(1.1,turn))*.62*smooth((d-.2)/.32);
    aim.set(root.position.x+Math.sin(steerAngle)*lead,point.y,root.position.z+Math.cos(steerAngle)*lead);
  }
  return {point:aim,yaw:goal,speed,travel};
}

export function roomMotion(T,{rig,room,world,body,blocked,notice,occupied}){
  const V=T.Vector3,Q=T.Quaternion,up=new V(0,1,0),root=rig.vrm.scene;
  const node=k=>rig.vrm.humanoid.getNormalizedBoneNode(k);
  const pos=b=>b.getWorldPosition(new V()),rot=b=>b.getWorldQuaternion(new Q());
  const hips=node('hips'),spine=node('spine'),head=node('head');
  const ground=p=>new V(p.x,0,p.z);
  const smooth=t=>T.MathUtils.smootherstep(t,0,1);
  const legs=['left','right'].map(s=>[node(s+'UpperLeg'),node(s+'LowerLeg'),node(s+'Foot')]);
  const backup=new Map();
  let savedHip=null,phase='',seat=0,crouch=0,fromDepth=0,depth=.9,following=null,elapsed=0,resolve,command,route=[],scanYaw=0,baseYaw=0;
  let settle=null,speed=0,swing=0,last=ground(root.position),chairGoal=null,heading=0;
  function save(b){if(!backup.has(b))backup.set(b,b.quaternion.clone())}
  function restore(){
    for(const [b,q] of backup)b.quaternion.copy(q);
    backup.clear();if(savedHip)hips.position.copy(savedHip);savedHip=null;
  }
  function rotate(b,axis,radians){
    if(!b)return;
    save(b);
    const local=axis.clone().applyQuaternion(rot(b.parent).invert());
    b.quaternion.premultiply(new Q().setFromAxisAngle(local,radians));
  }
  function align(b,child,target){
    const origin=pos(b);
    const diff=new Q().setFromUnitVectors(pos(child).sub(origin).normalize(),target.clone().sub(origin).normalize());
    const goal=diff.multiply(rot(b));
    save(b);b.quaternion.copy(rot(b.parent).invert().multiply(goal));
  }
  function apply(dt){
    const front=rig.frame.forward,right=rig.frame.right;
    const p=ground(root.position);
    const v=Math.min(1,p.distanceTo(last)/Math.max(dt,.001)/.68);last=p;
    speed=T.MathUtils.damp(speed,v,10,dt);
    if(Math.abs(scanYaw)>.001)rotate(head,up,scanYaw);
    if(speed>.002&&!rig.reach.active&&!seat&&!rig.vrm.embrace?.posing){
      const stride=pos(legs[0][2]).sub(pos(legs[1][2])).dot(front);
      swing=T.MathUtils.damp(swing,T.MathUtils.clamp(stride*1.3,-.31,.31),14,dt);
      rotate(spine,up,swing*speed*.25);
      rotate(spine,right,-.052*speed);
      for(const s of ['left','right'])rotate(node(s+'UpperArm'),right,(s==='left'?1:-1)*swing*speed);
    }
    if(!seat&&!crouch)return;
    const k=crouch||smooth(seat),bend=Math.sin(k*Math.PI);
    const start=pos(hips),target=crouch?start.clone().addScaledVector(front,-.135):chairGoal.clone().addScaledVector(front,.025);
    target.y=crouch?start.y-(start.y-pos(legs[0][2]).y)*.50:chairGoal.y+.068;
    const feet=legs.map(([a,b,c])=>({p:pos(c),q:rot(c),a:pos(a).distanceTo(pos(b)),b:pos(b).distanceTo(pos(c))}));
    savedHip=hips.position.clone();
    const pelvis=start.lerp(target,k).addScaledVector(front,.045*bend);
    hips.position.copy(hips.parent.worldToLocal(pelvis));
    rotate(spine,right,crouch?-.45*k-.12*bend:-.28*bend-.045*k);
    if(crouch)for(const side of ['left','right']){
      rotate(node(side+'UpperArm'),right,.56*k);
      rotate(node(side+'LowerArm'),right,.32*k);
    }
    legs.forEach(([a,b,c],i)=>{
      const ankle=feet[i],origin=pos(a),dir=ankle.p.clone().sub(origin);
      const d=Math.min(dir.length(),ankle.a+ankle.b-.00001);
      dir.normalize();
      const pole=front.clone().addScaledVector(dir,-front.dot(dir)).normalize();
      const x=(ankle.a**2-ankle.b**2+d*d)/(2*d);
      const knee=origin.clone().addScaledVector(dir,x).addScaledVector(pole,Math.sqrt(Math.max(0,ankle.a**2-x*x)));
      align(a,b,knee);align(b,c,ankle.p);
      save(c);c.quaternion.copy(rot(c.parent).invert().multiply(ankle.q));
    });
  }
  function intent(text){
    const t=(text||'').replace(/\s/g,'');
    if(/别坐|不要|别去|别站|别蹲|不用|不许|我想坐|我要坐|我在蹲/.test(t))return '';
    if(/蹲/.test(t))return /半蹲|蹲低一点|蹲一点/.test(t)?'half':/深蹲|蹲一下|蹲.*再.*(起|站)/.test(t)?'squat':'crouch';
    if(/站起|起来|起身|站直|站好|离开椅/.test(t))return 'stand';
    if(/坐下|坐一会|坐坐|坐吧|坐好|坐到|坐在|椅.*坐|坐.*椅|凳.*坐/.test(t))return 'sit';
    if(/椅子|凳子|座椅/.test(t))return /走|过去|靠近/.test(t)?'walk':'find';
    return '';
  }
  const change=name=>{phase=name;elapsed=0};
  function finish(ok,message){
    if(phase==='scan'||phase==='walk')settle={point:ground(root.position),yaw:rig.stance.state.yaw,ttl:1.2};
    change('');route=[];room.reserved=seat>0;
    notice(message,!ok);const done=resolve;resolve=null;done?.({ok,message});
  }
  function reset(){cancel();restore();seat=crouch=0;following=null;settle=null;scanYaw=0;room.reserved=false}
  function cancel(){if(phase){seat=seat>=.5?1:0;finish(false,'已停止。')}}
  function run(kind){
    cancel();settle=null;command=kind;
    return new Promise(done=>{
      resolve=done;following=null;
      if(crouch&& !['crouch','half','squat'].includes(kind)){
        fromDepth=crouch;following=kind==='stand'?null:kind;change('extend');return;
      }
      if(['crouch','half','squat'].includes(kind)){
        if(occupied()||!rig.stance.supported)return finish(false,'手上的事情还没完成。');
        if(seat){following=kind;change('rise');return}
        fromDepth=crouch;depth=kind==='half'?.51:kind==='squat'?1:.90;
        change('squat');notice('正在蹲下');return;
      }
      if(kind==='stand'){if(!seat)return finish(true,'我已经站着了。');change('rise');return}
      if(seat)return finish(true,'我就在椅子上。');
      if(occupied()||!rig.stance.supported)return finish(false,'现在还不能走过去。');
      // Reuse the last inspected seat when still directly in front of it.
      if(kind==="sit"&&chairGoal&&room.chair.visible&&ground(root.position).distanceTo(ground(chairGoal))<.48&&
          ground(room.chair.position).distanceTo(ground(chairGoal))<.01){
        found({occupied:room.mode!=='idle'});return;
      }
      baseYaw=rig.stance.state.yaw;change('scan');notice('正在找椅子');
    });
  }
  function obstruction(a,b){
    if(blocked(a,b))return true;
    if(chairGoal){
      const ab=ground(b).sub(ground(a)),offset=ground(chairGoal).sub(ground(a));
      const nearest=T.MathUtils.clamp(offset.dot(ab)/(ab.lengthSq()||1),0,1);
      if(offset.clone().addScaledVector(ab,-nearest).length()<.32 && offset.dot(ab)>0)return true;
    }
    const delta=ground(b).sub(ground(a)),to=ground(body.pos).sub(ground(a));
    const progress=T.MathUtils.clamp(to.dot(delta)/(delta.lengthSq()||1),0,1);
    return to.clone().addScaledVector(delta,-progress).length()<.31 && delta.dot(to)>0;
  }
  function found(chair){
    if(command==='find')return finish(true,chair.occupied?'看到了，椅子上有人。':'找到椅子了。');
    if(chair.occupied||room.mode!=='idle')return finish(false,'椅子已经有人用了。');
    room.reserved=true;
    const obj=room.chair;
    chairGoal=obj.localToWorld(new V(0,.4945,0));
    const outward=new V(0,0,-1).applyQuaternion(rot(obj));
    heading=Math.atan2(outward.x,outward.z);
    const end=ground(chairGoal).addScaledVector(outward,.36);
    const start=ground(root.position);
    route=[end];
    if(obstruction(start,end)){
      const mid=start.clone().lerp(end,.5),center=ground(chairGoal);
      const side=new V(end.z-start.z,0,start.x-end.x).normalize();
      const across=new V(outward.z,0,-outward.x);
      const routes=start.clone().sub(center).dot(outward)<.05?[]:[.46,-.46,.78,-.78].map(n=>[mid.clone().addScaledVector(side,n),end]);
      for(const n of [.59,-.59,.83,-.83]){
        const flank=center.clone().addScaledVector(across,n);
        routes.push([flank.clone().addScaledVector(outward,-.39),flank.clone().addScaledVector(outward,.62),end]);
      }
      const length=path=>path.reduce((d,p,i)=>d+(i?path[i-1]:start).distanceTo(p),0);
      const best=routes.filter(path=>path.every((p,i)=>!obstruction(i?path[i-1]:start,p)))
        .sort((a,b)=>length(a)-length(b))[0];
      if(!best)return finish(false,'到椅子的路被挡住了。');
      route=best;
    }
    change('walk');notice('正在走向椅子');
  }
  function resumeOrFinish(){
    if(!following)return finish(true,'我站起来了。');
    const done=resolve,kind=following;
    change('');room.reserved=false;resolve=null;run(kind).then(done);
  }
  function update(dt){
    if(phase!=='scan')scanYaw=T.MathUtils.damp(scanYaw,0,8,dt);
    if(!phase){
      if(settle && (occupied()||rig.vrm.embrace?.phase||(settle.ttl-=dt)<0||rig.stance.walkTo(settle.point,settle.yaw,dt)))settle=null;
      return;
    }
    elapsed+=dt;
    if(phase==='squat'){
      crouch=T.MathUtils.lerp(fromDepth,depth,smooth(elapsed/.77));
      if(elapsed>=.77){
        if(command==='squat'){if(elapsed>=1.24){fromDepth=crouch;change('extend')}}
        else finish(true,'蹲好了。');
      }
    }else if(phase==='extend'){
      crouch=fromDepth*(1-smooth(elapsed/.72));
      if(!crouch)resumeOrFinish();
    }else if(phase==='scan'){
      const chair=world().objects.find(o=>o.type==='chair');
      if(chair)return found(chair);
      if(elapsed>7)return finish(false,'我环顾了一圈，暂时没找到椅子。');
      scanYaw=.73*Math.sin(elapsed*3.7);
      if(elapsed>1.5)rig.stance.walkTo(ground(root.position),baseYaw+Math.min(Math.PI*2,(elapsed-1.5)*1.5),dt);
    }else if(phase==='walk'){
      if(elapsed>16||room.seated||!room.chair.visible)return finish(false,'现在没法走到椅子前。');
      const [next,end]=route;
      if(end&&ground(root.position).distanceTo(next)<.14){route.shift();return}
      const face=end?Math.atan2(end.x-next.x,end.z-next.z):heading;
      if(rig.stance.walkTo(next,face,dt,(p,q)=>obstruction(q,p))){
        route.shift();
        if(!route.length){
          if(command==='walk')return finish(true,'我到椅子旁边了。');
          change('lower');notice('正在坐下');
        }
      }
    }else if(phase==='lower'){
      seat=Math.min(1,elapsed/.88);
      if(seat===1)finish(true,'坐好了。');
    }else if(phase==='rise'){
      seat=Math.max(0,1-elapsed/.78);
      if(!seat)resumeOrFinish();
    }
  }
  return {run,intent,update,restore,apply,cancel,reset,get scanYaw(){return scanYaw},get seated(){return seat>0},get crouched(){return crouch>0},get phase(){return phase}};
}

export function wireRoom(code,id){
  const edit=(a,b)=>{if(!code.includes(a))throw Error('Room hook missing: '+a);code=code.replace(a,()=>b)};
  if(id.endsWith('/src/play/reachStance.js')){
    const i=code.indexOf('  function walkTo('),j=code.indexOf('\n  }',i);
    if(i<0||j<i)throw Error('Walking hook missing');
    code=steer.toString()+'\n'+code.slice(0,i)+`  function walkTo(point,heading,dt,obstacle){
    const path=steer(root,point,heading,yaw,front);
    const arrived=update(null,dt,'both',obstacle,null,0,path);
    return !path.travel && arrived;`+code.slice(j);
    const start=code.indexOf('    if (!step) {'),end=code.indexOf('    // 单手伸向物体',start);
    if(start<0||end<0)throw Error('Stance hook missing');
    const reachOnly=code.slice(start,end).replace('const shift = new Vector3();','shift = new Vector3();');
    code='import * as GaitMath from "three";\n'+walkingFeet.toString()+'\n'+code.slice(0,start)+`    let shift;
    if(walk){
      const gait=walkCycle.advance(dt,offset,before,yaw,goalYaw,delta,arrived,frame,obstacle);
      step=gait.swing;shift=gait.shift;
    }else{
      if(step?.start)step=null;
      walkCycle.reset();
      `+reachOnly+'    }\n'+code.slice(end);
    edit('const stride=createTravel(0.14)', 'const walkCycle=walkingFeet(GaitMath,legs,home,turn);\n  const stride=createTravel(0.14)');
    edit('stride.reset(); posture.reset();','walkCycle.reset();stride.reset(); posture.reset();');
  }else if(id.endsWith('/src/play/body.js')){
    edit('const facing=THREE.MathUtils.smoothstep(Math.cos(delta),.68,.99);',`const facing=.10+.90*THREE.MathUtils.smoothstep(Math.cos(delta),-.68,.99);
      const arc=THREE.MathUtils.clamp(delta,-1.15,1.15)*.58*THREE.MathUtils.smoothstep(distance,.09,.48);`);
    edit('multiplyScalar(distance>.012?facing:1);','multiplyScalar(distance>.012?facing:1).applyAxisAngle(new THREE.Vector3(0,1,0),-arc);');
  }else if(id.endsWith('/src/brain/handIntent.js')){
    edit("const actions={track:", "const actions={sit:'走近并坐下',track:");
  }else if(id.endsWith('/src/interaction/room.js')){
    edit("  function action(kind){",`  function action(kind){
    if(kind==='chair' && api.reserved){notice('NPC 正在使用椅子');return}`);
    edit("  return {update,action,reset,get mode()",`  const api={chair,reserved:false,objects(){
    return chair.visible?[{id:'room-chair',type:'chair',holder:'free',occupied:mode!=='idle'||api.reserved,
      point:chair.localToWorld(new Vector3(0,.805,.21))}]:[];
  },update,action,reset,get mode()`);
    edit('get lit(){return light.intensity>0;}};', 'get lit(){return light.intensity>0;}};return api;');
  }else if(id.endsWith('/src/perceive/environment.js')){
    edit('if (!Object.hasOwn(PROPS,type)',`if(type==='chair'&&point){
      const {h,v}=angleOf({eye,forward},point);
      if(Math.abs(h)<=55 && v>=-DEFAULTS.fovHalfVDown && v<=DEFAULTS.fovHalfVUp &&
          point.distanceTo(eye)<=DEFAULTS.maxDist && !occluded(eye,point))
        visible.push({id,type,name:'椅子',holder,position:xyz(point),occupied:o.occupied,
          possible:o.occupied?[]:['sit'],range:'outside_arm'});
      continue;
    }
    if (!Object.hasOwn(PROPS,type)`);
  }else if(id.endsWith('/src/play/rig.js')){
    edit('function apply(p) {','function apply(p) { vrm.roomMotion?.restore();');
    edit('    vrm.update(dt);','    vrm.roomMotion?.apply(dt);\n    vrm.update(dt);');
    edit('applyAxisAngle(frame.up, lastYaw * D2R)','applyAxisAngle(frame.up, lastYaw * D2R+(vrm.roomMotion?.scanYaw||0))');
  }else if(id.endsWith('/src/main.js')){
    edit('const sceneReader = createSceneReader','let roomObjects=()=>[]; const sceneReader = createSceneReader');
    edit('objects:()=>intentScene.objects()', 'objects:()=>[...intentScene.objects(),...roomObjects()]');
    edit("if(linked && !demo && parent!==window)intentScene.set('stand');",`roomObjects=room.objects;
  const furniture=vrm.roomMotion=roomMotion(BodyMath,{rig,room,body,world:()=>senseWorld(null),
    blocked:navigation.blocked,notice:showNote,occupied:()=>interactions.active||cupControl.active||playerCup.active||navigation.returning||intentScene.holder==='npc'});
  window.addEventListener('keydown',e=>{if(e.key==='Escape')furniture.cancel()});
  if(linked && !demo && parent!==window)intentScene.set('stand');`);
    edit('if (busy) interrupt.run', 'furniture.cancel();if (busy) interrupt.run');
    edit('if(stance.walkTo(way,Math.atan2(next.x-way.x,next.z-way.z),dt,(p,q)=>blocked(q,p)))route.shift();',
      'if(ground(root.position).distanceTo(way)<.13 || stance.walkTo(way,Math.atan2(next.x-way.x,next.z-way.z),dt,(p,q)=>blocked(q,p)))route.shift();');
    edit('rig.reset();','furniture.reset();rig.reset();');
    edit('playerAvatar.rig.getHeadWorld(gazeTarget);',`playerAvatar.rig.getHeadWorld(gazeTarget);
      if(furniture.phase==='walk')gazeTarget.copy(room.chair.localToWorld(new BodyMath.Vector3(0,.805,.21)));`);
    edit('const headWant = focusCup ?', "const headWant = furniture.phase==='scan'||furniture.phase==='lower' ? 0 : furniture.phase==='walk' ? .58 : focusCup ?");
    edit('if(initiativeToggle.checked&&!embrace.waiting)', 'if(initiativeToggle.checked&&!embrace.waiting&&!furniture.seated&&!furniture.crouched&&!furniture.phase)');
    edit('if(linked)embrace.begin(playerText);','if(linked){furniture.cancel();embrace.begin(playerText);}');
    edit('function execute(data,reply){',`function execute(data,reply){
    const job=Array.isArray(data)&&data.find(x=>x?.who==='scene'&&['chair','posture'].includes(x.target));
    if(job&&['sit','walk','stand','find','crouch','half','squat'].includes(job.action))return rig.vrm.roomMotion.run(job.action).then(r=>r.ok);`);
    edit('return Boolean(execution ||', "return Boolean(execution || (Array.isArray(data)&&data.some(x=>x?.who==='scene')) ||");
    edit('bodyContext:linked?embrace.context():null',`bodyContext:linked?embrace.context()+' 当前座椅：'+(furniture.seated?'自己已坐下':world.objects.some(o=>o.type==='chair')?'看见椅子':'视野内未确认，可转身寻找')+'。可在 utterance.body 单独给出 {who:"scene",target:"chair",action:"sit"}，action 可为 sit、walk、stand、find。姿态用 who=scene、target=posture，action 选 crouch 保持蹲下、half 半蹲、squat 蹲起或 stand 站起。':null`);
    edit('room.update(dt);','room.update(dt);furniture.update(dt);');
    edit("if(line.cupAction==='cancel'){",`const roomCommand=linked && furniture.intent(playerText);
    if(roomCommand){
      directorIK.reset();npcWait.end('切换场景动作');
      try{
        const outcome=await furniture.run(roomCommand);
        if(!turns.isCurrent(myTurn))return;
        readout.textContent=outcome.message;ui.setBrainStatus(outcome.ok?'完成':'未完成');
        ui.showSpeech(outcome.message,'',2400);
        await tts.speak(outcome.message,{}, {onStart:()=>lipsync.begin(outcome.message,performance.now()),
          onBoundary:ev=>lipsync.word(ev),onEnd:()=>lipsync.end()});
      }finally{if(turns.isCurrent(myTurn))busy=false}
      return true;
    }
    if((furniture.seated||furniture.crouched) && (line.cupAction||embrace.relevant()||/杯子|过来|靠近/.test(playerText)))await furniture.run('stand');
    if(line.cupAction==='cancel'){`);
    edit('const prox = proximity.update({allowClose:', 'const prox = proximity.update({allowClose:!furniture.phase&&!furniture.seated&&');
    edit('const act=acting.frame(dt,conversation,idleSample.bones,playback.expressions,locked ||', 'const act=acting.frame(dt,conversation,idleSample.bones,playback.expressions,locked || !!furniture.phase ||');
    code=roomMotion.toString()+'\n'+code;
  }
  return code;
}
