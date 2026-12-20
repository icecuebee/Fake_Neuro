// 由 Playwright 在隔离的实际应用中执行。所有距离指标用厘米，方向用单位向量点积。
export async function runProbes({npc,player}) {
  if(!window.__npc)throw Error(document.body.innerText.slice(0,220));
  const n=window.__npc;
  const {rig,body,playerAvatar:p,exchange:x,tracking:t,vrm,stage}=n;
  n.setReaction(false);n.setIdle(false);n.setRecall(false);
  const {createGate}=await import('/src/perceive/gate.js');
  const {measureGrips,grips,describeProp}=await import('/src/play/grasp.js');
  const raw=(k,m=vrm)=>m.humanoid.getRawBoneNode(k);
  const vec=()=>vrm.scene.position.clone().setScalar(0);
  const pos=(k,m=vrm)=>raw(k,m).getWorldPosition(vec());
  const num=m=>Number.isFinite(m)?+m.toFixed(5):null;
  const cm=m=>m==null?null:num(100*m);
  const get=k=>document.getElementById(k);
  const report={npc,player,interactions:[],reach:[],tracking:[],gestures:[],face:[],safety:[]};
  const images={};report.images=images;
  const solo=npc===player;
  const gate=createGate({occluder:(a,b)=>n.occluder.query(a,b)});
  let time=0;
  function view(){
    const eye=vec(),forward=vec();
    rig.getHeadGaze(eye,forward);
    return gate.update({eye,forward},[body.entity()],time);
  }
  function renderPlayer(dt,gestureBones={},gestureEpoch=null){
    p.frame({now:time,dt,pos:body.pos,yaw:body.yaw,gestureBones,gestureEpoch});
  }
  function reset(){
    if(x.active)x.stop(true);
    if(t.active)t.stop(true);
    body.teleport(-0.75,1.15,Math.PI);
    rig.reset();p.reset();time+=1;
    renderPlayer(1/30);
    rig.apply({dt:1/30});
  }
  // 接触检查独立于站姿求解器，记录每次落地到下次离地期间的脚踝漂移与脚掌扭转。
  function monitorFeet() {
    const feet=['leftFoot','rightFoot'].map(key=>({key,y:pos(key).y}));
    let floor=0, slip=0, turn=0;
    return {
      sample() {
        let low=Infinity;
        for (const f of feet) {
          const p=pos(f.key), height=p.y-f.y;
          low=Math.min(low,height);
          if (height>0.0001) {f.anchor=null;continue;}
          const node=raw(f.key), q=node.getWorldQuaternion(node.quaternion.clone());
          if (!f.anchor) { f.anchor=p; f.rotation=q; }
          slip=Math.max(slip,f.anchor.distanceTo(p));
          turn=Math.max(turn,f.rotation.angleTo(q));
        }
        floor=Math.max(floor,Math.abs(low));
      },
      result() {return {floorCm:cm(floor),slipCm:cm(slip),turnDeg:num(turn*180/Math.PI)};},
    };
  }
  function lengths(m,side='right'){
    const d=(a,b)=>raw(side+a,m)&&raw(side+b,m)?cm(pos(side+a,m).distanceTo(pos(side+b,m))):null;
    return {upper:d('UpperArm','LowerArm'),forearm:d('LowerArm','Hand'),palm:d('Hand','MiddleProximal'),
      shoulderY:cm(pos(side+'UpperArm',m).y),footY:cm(pos(side+'Foot',m).y),thigh:d('UpperLeg','LowerLeg'),shin:d('LowerLeg','Foot')};
  }
  rig.reset();p.reset();
  report.geometry={npc:lengths(vrm),player:lengths(p.vrm),left:lengths(vrm,'left'),missing:rig.frame.missing,
    version:vrm.meta.metaVersion,expressions:[...rig.availableExpressions]};
  const tasks=[['five',null],['shake',null],...['give','take',...(solo?['move']:[])].flatMap(mode=>['cup','box','ball'].map(prop=>[mode,prop]))];
  for(const [mode,prop] of tasks)for(const side of ['left','right']) {
    const sizes=!prop?[1]:[0.85,1,1.15];
    for(const scale of sizes){
      const hz=30,dt=1/hz;
      reset();
      get('pair-prop').value=prop??'cup'; get('pair-side').value=side;get('pair-scale').value=String(scale);
      const test=mode+'-'+(prop??'hand')+'-'+side+'-'+scale;
      if(!x.start(mode)) throw Error('未启动 '+test+' '+get('pair-status').textContent);
      const giver=mode==='give'?'player':'npc';
      const desc=prop?describeProp(prop,scale,giver,side):null;
      let s,prev,phase='',hold=0,peak=0,jump=0,opp=1,gateFrame,touch=null,diag=null;
      const support=mode==='move' ? monitorFeet() : null;
      let last=x.object?.position.clone();
      for(let i=0;i<hz*14;i++){
        time+=dt;renderPlayer(dt);
        if(i%2===0)gateFrame=view();
        n.interactions.apply({dt},gateFrame.entities[0]);
        support?.sample();
        s=x.state;
        if(s.phase==='abort'||s.phase==='done')break;
        if (side==='right' && scale===1 && (mode==='five'||mode==='shake'||mode==='take'&&prop==='box') &&
          ['GR','RG','GG','RR','GE','HR'].includes(npc+player) && !images[mode] &&
          ['contact','shake','secure'].includes(s.phase) && s.elapsed>=0.1) {
        const {camera,controls,renderer}=stage;
        const framing=Math.max(1.3,Math.max(pos('head').y,pos('head',p.vrm).y)+0.22);
        const focus=vec().set(0,framing/2,s.plan.distance/2);
        const cameraDepth=framing*0.57/Math.tan(camera.fov*Math.PI/360);
        camera.position.copy(focus).add(vec().set(cameraDepth,0.21,0.23*cameraDepth));
        controls.target.copy(focus);controls.update();
        renderer.setSize(610,620,false);camera.aspect=610/620;camera.updateProjectionMatrix();
        stage.render(0);
        images[mode]=renderer.domElement.toDataURL('image/jpeg',0.93).split(',')[1];
      }
      if(s.phase!==phase){phase=s.phase;diag=null;}
        if(s.phase==='secure')touch=s.gap;
        if(['shake','contact'].includes(s.phase)){hold++;peak=Math.max(peak,s.gap);opp=Math.min(opp,s.opposed);}
        if(last){jump=Math.max(jump,last.distanceTo(s.position));last.copy(s.position);}
        if(s.elapsed>2 && !diag){
          diag={};
          for(const [who,r] of [['npc',rig],['player',p.rig]]){
            const arms={};
            for(const hand of ['left','right']){
              const a=r.reach.stateFor(hand);
              if(a&&a.phase!=='done')arms[hand]={limited:a.limited,protected:a.protected,phase:a.phase,error:cm(a.error)};
            }
            const measure=prop&&Object.keys(arms).length?measureGrips(r,grips(desc,who,mode!=='move'),s.target):null;
            diag[who]={arms,alignment:num(measure?.alignment),gap:cm(measure?.gap)};
          }
        }
        prev=s;
      }
      const dest=vec().set(side==='right'?0.20:-0.20,1.035,0.585);
      const landing=mode==='move'?cm(s.position.distanceTo(dest)):null;
      const metrics=!prop ? s.count===1&&hold>2&&peak<0.015&&opp>0.88
        :s.peak<0.016&&jump<0.025&&(mode==='move'?landing<0.1&&s.changes.join()==='npc,stand':
          s.count===1&&touch!=null&&touch<0.01&&s.changes.join()===(giver==='player'?'player,npc':'npc,player'));
      x.stop(true);
      const resetOk=!x.object&&!rig.reach.active&&!p.rig.reach.active&&body.pos.distanceTo(vec().set(-0.75,0,1.15))<0.0001;
      report.interactions.push({test,plan:s.plan,mode,prop,side,scale,hz,pass:s.phase==='done'&&metrics&&resetOk,
        phase:s.phase==='done'?'done':phase,reason:s.reason,gap:cm(prev?.gap),peak:cm(peak),opposition:num(opp),
        support:support?.result(),jump:cm(jump),touch:cm(touch),landing,resetOk,diag});
    }
  }
  // 每对分别验证被遮挡和走开时中止，没有把“看得见”写成常量。
  for(const reason of ['wall','withdraw']){
    reset();get('pair-prop').value='cup';get('pair-scale').value='1';
    if(!x.start('take'))throw Error('未能开始安全检查');
    let hit=false,s;const dt=1/30;
    const panel=n.partition.mesh, saved=panel.position.clone(), angle=panel.rotation.y;
    try{
      for(let i=0;i<330;i++){
        if(!hit&&x.state.phase==='offer'){
          hit=true;
          if(reason==='wall'){panel.position.set(0,0.9,0.29);panel.rotation.y=0;panel.updateMatrixWorld(true);n.occluder.add(panel);}
          else body.teleport(0,1.35,Math.PI);
        }
        time+=dt;renderPlayer(dt);
        n.interactions.apply({dt},view().entities[0]);
        s=x.state;if(['done','abort'].includes(s.phase))break;
      }
      report.safety.push({reason,hit,result:s.reason,pass:hit&&s.phase==='abort'&&s.holder==='stand'&&s.count===0&&
        s.reason.includes(reason==='wall'?'不可见':'离开')});
    }finally{n.occluder.remove(panel);panel.position.copy(saved);panel.rotation.y=angle;panel.updateMatrixWorld(true);x.stop(true);}
  }
  if(!solo)return report;
  for(const side of ['left','right'])for(const hz of [30,60]){
    const dt=1/hz, r=rig.reach;
    const lens=lengths(vrm,side), len=lens.upper+lens.forearm;
    // 保留原距离探测，在超出短臂能力时另测按臂长缩放的近、远目标。
    const scale = Math.min(1,len*0.95/42);
    for(const [test,d,out=0,style='natural',dy=0] of [
      ['near',30*scale],['far',42*scale],['side',32*scale,15*scale],['absolute42',42],['fixed49',49,0,'fixed'],['reach49',49],['limit',60],
      ['relative85',len*.85],['relative110',len*1.10],['up',42*scale,0,'up'],['down',42*scale,0,'down'],
      ['cancel',42*scale],['redirect',30*scale],['guard',6,-8,'natural',-11],['lean',30*scale]]){
      reset();let target=r.preset(side,d,out,dy);
      if(!r.start(side,target,style))throw Error('伸手无法开始');
      let peak=0,alignment=1,count=0,maxVel=0;
      const keys=['UpperArm','LowerArm','Hand'].map(k=>side+k);
      const qs=keys.map(k=>raw(k).quaternion.clone());
      for(let i=0;i<4*hz&&r.active;i++){
        if(i===Math.round(hz*0.37)){
          if(test==='redirect'){target=r.preset(side,32*scale,15*scale);r.start(side,target);}
          if(test==='cancel')r.cancel();
        }
        const idleBones=test==='lean'?{chest:[{axis:'right',deg:-4*Math.sin(3*i/hz)},{axis:'up',deg:8*Math.sin(2*i/hz)}]}:{};
        rig.apply({dt,idleBones});
        keys.forEach((k,j)=>{const q=raw(k).quaternion;maxVel=Math.max(maxVel,q.angleTo(qs[j])*hz*180/Math.PI);qs[j].copy(q);});
        if(r.state.phase==='hold'){
          count++;peak=Math.max(peak,pos(side+'Hand').distanceTo(target));
          if(['up','down'].includes(test))alignment=Math.min(alignment,rig.readPalm(side).normal.y*(test==='up'?1:-1));
        }
      }
      const outcome=r.state.outcome;
      const expected=({cancel:'cancelled',guard:'protected',limit:'limited',relative110:'limited'})[test]??'reached';
      const pass=outcome===expected && (test==='cancel'||count/hz>=0.5) &&
        (outcome!=='reached'||peak<=0.02)&&alignment>=0.97;
      report.reach.push({side,hz,test,cm:num(d),outcome,peak:count?cm(peak):null,alignment:num(alignment),
        maxDegSec:num(maxVel),pass,rangeProbe:['absolute42','fixed49','reach49'].includes(test)});
    }
    for(const mode of ['auto','transfer','drag']){
      reset(); get('track-side').value=side;t.start(mode);
      if(!t.active)throw Error('动态追踪无法开始');
      const support=monitorFeet();
      const feet=['leftFoot','rightFoot'].map(k=>pos(k).y);
      let foot=0,peak=0,limited=0,steps=0,s,heldFrames=0,attachment=0;
      const phases=[];
      for(let i=0;i<8*hz;i++){
        if(mode==='drag'&&(i===1.5*hz||i===2.5*hz))t.gripAction();
        n.interactions.apply({dt},null);s=t.state;
        if(phases.at(-1)!==s.phase)phases.push(s.phase);
        support.sample();
        if (s.held) {
          const palm=rig.readPalm(side,{span:true,radius:0.042});
          attachment=Math.max(attachment,t.ball.position.distanceTo(palm.point));
          heldFrames++;
        }
        foot=Math.max(foot,Math.abs(Math.min(pos('leftFoot').y-feet[0],pos('rightFoot').y-feet[1])));
        if(mode==='auto'&&i/hz>1.35){peak=Math.max(peak,s.gap);steps++;limited+=Number(!!r.state?.limited);}
      }
      const landing=mode==='auto'?null:cm(t.ball.position.distanceTo(vec().set(side==='right'?0.21:-0.21,1.025,0.65)));
      t.stop(true);rig.reset();
      report.tracking.push({mode,hz,side,heldFrames,attachmentCm:cm(attachment),support:support.result(),foot:cm(foot),peak:cm(peak),limited,steps,phases,landing,
        pass:foot<0.01&&attachment<0.00001&&(mode==='auto'||heldFrames>0)&&(mode==='auto'?peak<0.02:s.phase==='done'&&landing<0.1&&phases.includes('close'))});
    }
  }
  // 表情通道必须使蒙皮网格的实际形变权重改变，不能只看预设名称。
  reset(); const dt=1/30;
  const weights=()=>{const a=[];vrm.scene.traverse(o=>{if(o.isMesh&&o.morphTargetInfluences)a.push(...o.morphTargetInfluences);});return a;};
  for(const key of ['blink','aa','ih','ou','ee','oh','happy','angry','sad','surprised','relaxed']){
    rig.reset();rig.apply({dt});const base=weights();
    const props=key==='blink'?{blink:1}:key.length===2?{mouth:{shape:key,open:1}}:{expressions:{[key]:1}};
    rig.apply({dt,...props});
    const delta=weights().reduce((acc,v,i)=>Math.max(acc,Math.abs(v-base[i])),0);
    report.face.push({key,listed:rig.availableExpressions.has(key),maxWeightChange:num(delta),responded:delta>1e-4});
  }
  const {createGestureInput,PLAYER_ACTIONS}=await import('/src/play/gestureInput.js');
  const {createPipeline}=await import('/src/perceive/pipeline.js');
  const {observePlayerFrame}=await import('/src/play/playerMotion.js');
  const stream=createGestureInput({seed:310}), pipe=createPipeline({templates:n.observation.templates});
  report.gestureSource='raw VRM joints';
  report.calibration=rig.arms;
  report.unbound=rig.unboundExpressions;
  for(const action of PLAYER_ACTIONS){
    reset();body.teleport(0,1.35,Math.PI);renderPlayer(dt);
    const start=time, info=stream.play(action.token,start);pipe.reset();
    const keys=['Head','UpperArm','LowerArm','Shoulder','Hand','Chest'].map(k=>['Head','Chest'].includes(k)?k.toLowerCase():'right'+k);
    const available=keys.filter(k=>raw(k,p.vrm));
    const rest=available.map(k=>raw(k,p.vrm).quaternion.clone());
    let turn=0,travel=0,classification,frame;
    const origin=pos('rightHand',p.vrm);
    for(let i=0;i<=Math.floor(info.dur*30);i++){
      time=start+i*dt;frame=view();
      const g=stream.advance(time,(bones,t0,epoch)=>observePlayerFrame(p,n.observation,pipe,{
        now:t0,dt:0,pos:body.pos,yaw:body.yaw,gestureBones:bones,gestureEpoch:epoch,
      },frame.entities[0]));
      renderPlayer(dt,g?.bones,g?.epoch);
      travel=Math.max(travel,origin.distanceTo(pos('rightHand',p.vrm)));
      available.forEach((k,j)=>{turn=Math.max(turn,rest[j].angleTo(raw(k,p.vrm).quaternion)*180/Math.PI);});
      classification=pipe.observe({gateFrame:frame,entityId:'player_1',now:time});
    }
    report.gestures.push({action:action.token,result:classification.sem,reason:classification.reason,conf:num(classification.conf),
      correct:classification.sem===action.token&&classification.reason==='ok',maxJointDegrees:num(turn),wristTravel:cm(travel)});
  }
  // 回放只保留两个关节的局部旋转，手势输入停用，也不传 epoch。
  reset();body.teleport(0,1.35,Math.PI);renderPlayer(dt);
  const joints=['head','neck'].map(key=>raw(key,p.vrm));
  const recording=[];
  const nod=stream.play('nod',time);
  for(let i=0;i<=Math.floor(nod.dur*30);i++){
    renderPlayer(dt,stream.sample(time+i*dt)?.bones,nod.epoch);
    recording.push(joints.map(j=>j.quaternion.clone()));
  }
  stream.stop();p.reset();renderPlayer(dt);pipe.reset();
  let result;
  for(const qs of recording){
    time+=dt;
    joints.forEach((j,i)=>j.quaternion.copy(qs[i]));
    const frame=view();
    pipe.push(n.observation.read(),time,undefined,frame.entities[0]);
    result=pipe.observe({gateFrame:frame,now:time});
  }
  report.jointReplay=result.sem;
  // 同一套调用里把角色锁在原地，输入挥手。读到的应是静止。
  p.reset();renderPlayer(dt);pipe.reset();
  const frozen={frame(){},visible:true};
  const start=time,wave=stream.play('wave',start);
  for(let i=0;i<=Math.floor(wave.dur*30);i++){
    time=start+i*dt;
    const frame=view();
    observePlayerFrame(frozen,n.observation,pipe,{now:time,dt,pos:body.pos,yaw:body.yaw,
      gestureBones:stream.sample(time)?.bones,gestureEpoch:wave.epoch},frame.entities[0]);
    result=pipe.observe({gateFrame:frame,now:time});
  }
  report.frozenWave=result.sem;
  return report;
}
