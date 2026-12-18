import * as THREE from 'three';
import { relativeMass, createEffort, npcSupport, placementSpeed } from './effort.js';
import { carryArc } from './reachSequence.js';
import { createTravel } from './travel.js';
import { vec, describeProp, grips, socialGrip, measureGrips, driveGrips,
  makeProp, makeStand } from './grasp.js';
import { planContact } from './contactPlan.js';

const progress = x => Math.min(1,Math.max(0,x));
const actorLabel = { player:'玩家', npc:'NPC', stand:'台面', none:'无' };
const labels = {
  present:'抬起手中的杯子',align:'确认站位', wait:'等待玩家伸手', pickup:'对准抓点', close:'合指抓握',
  lift:'抬起物体', carry:'移向高台', place:'放到台面', open:'松开手指', clear:'撤手',
  offer:'递出物体', receive:'接收方靠近', secure:'接收方握紧', release:'递出方松手',
  pull:'接收方收回', ready:'玩家伸手', meet:'双手靠近', contact:'击掌接触',
  shake:'握住并上下摆动', separate:'分开手掌', done:'已完成', abort:'已中止',
};

// 每帧用两具模型的实际掌面验收。按钮只选择任务，计时只用于保持、超时与撤回。
export function createExchangeLab({ stage, rig, playerAvatar, body, stance, playerStance, visiblePalm, blocked, occupied }) {
  const npc = rig, player = playerAvatar.rig, actors = {npc,player};
  const el = key => document.getElementById('pair-'+key);
  const starts = [...el('modes').querySelectorAll('button')];
  const lock = [...document.querySelectorAll('#track-modes button,#track-side,#reach-targets button,#reach-side,#reach-style')];
  const scene = new THREE.Group();
  scene.name='exchangeLab';
  stage.scene.add(scene);
  let j=null, last=null;
  const message = str => { if(el('status').textContent!==str) el('status').textContent=str; };
  function sync() {
    for (const node of [...lock,el('prop'),el('scale'),el('side'),el('height'),el('manual')]) node.disabled=!!j;
    for (const b of starts) {
      b.disabled=!!j;
      b.setAttribute('aria-pressed',String(j?.mode===b.dataset.mode));
    }
    el('act').disabled=j?.phase!=='wait';
    el('stop').disabled=!j;
    el('stop').textContent=['done','abort'].includes(j?.phase) ? '结束归位' : '撤回 / 结束';
  }
  function enter(phase) {
    j.phase=phase;
    j.history.push(phase);
    j.elapsed=j.stable=0;
    sync();
  }
  function snapshot() {
    if (!j) return last;
    const {mode,phase,side,holder,reason,gap,opposed,count,prop,history,changes,peak,elapsed}=j;
    return {mode,phase,side,holder,reason,code:j.code,gap,opposed,count,type:prop?.type,scale:prop?.scale,
      history:history.slice(),changes:changes.slice(),peak,elapsed,
      effort:j.effort && {...j.effort}, plan:j.plan, position:j.mesh?.position.clone(),target:j.goal.clone(), limits:j.limits};
  }
  function removeObjects() {
    scene.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
    scene.clear();
  }
  function finish() {
    if(!j) return;
    last=snapshot();
    npc.reach.reset();
    if(!j.space)stance.reset();
    if(j.paired) {
      player.reach.reset();
      playerStance.reset();
      if(j.space){playerAvatar.root.position.set(body.pos.x,0,body.pos.z);playerAvatar.root.rotation.y=playerAvatar.alignY+body.yaw;playerAvatar.root.updateMatrixWorld(true);}
      const {x,z,yaw,visible}=j.saved;
      if(!j.binding){
        body.teleport(x,z,yaw);
        playerAvatar.setVisible(visible);
      }
    }
    if(!j.binding){
      stage.camera.position.copy(j.saved.camera);
      stage.controls.target.copy(j.saved.look);
      stage.controls.update();
    }
    removeObjects();
    const messageText=j.space?'双方已结束接触':j.binding?'取杯动作已结束':'试演已结束，已恢复原站位';
    j=null;
    sync();
    message(messageText);
  }
  function abort(reason,code='contact_lost') {
    if(!j || ['abort','done'].includes(j.phase)) return;
    j.reason=reason;j.code=code;
    if(!j.binding && j.mesh && j.holder!=='stand') {
      // 撤销试演时回滚到初始台面，不把悬空的道具留在场景中。
      j.mesh.position.copy(j.source);
      owner('stand');
    }
    npc.reach.cancel();
    if(j.paired) player.reach.cancel();
    enter('abort');
    message(reason+' · 已停止，点击结束归位');
  }
  function stop(immediate=false) {
    if(!j) return;
    if(immediate || ['done','abort'].includes(j.phase)) finish();
    else abort('主动撤回','cancelled');
  }
  function owner(who) {
    j.holder=who;
    j.changes.push(who);
  }
  function waitFor(next) {
    if (!j.manual) return enter(next);
    j.next=next;
    enter('wait');
  }
  function confirm() { if(j?.phase==='wait') enter(j.next); }

  function start(mode,options) {
    if(j || occupied() || npc.reach.active || !starts.some(b=>b.dataset.mode===mode)) {
      message('请先结束当前试演或对话'); return false;
    }
    const paired=mode!=='move', social=mode==='five'||mode==='shake';
    const giver=mode==='give' ? 'player':'npc', taker=giver==='npc'?'player':'npc';
    const side=options?.side??el('side').value, sign=side==='right'?-1:1;
    const binding=options?.binding;
    const selfPickup=!!binding && !paired;
    const space=paired && binding && options?.space;
    const prop=social ? null : binding?.prop ?? describeProp(options?.prop??el('prop').value, options?.scale??Number(el('scale').value),giver,side);
    const contacts={};
    for(const who of ['npc','player']) {
      contacts[who]=social?[socialGrip(mode,who,side)]:grips(prop,who,paired||!!binding);
      if ((paired||who==='npc') && contacts[who].some(c=>!actors[who].readPalm(c.side))) {
        message('无法从腕骨确定掌面');return false;
      }
    }
    const plan=paired ? planContact(actors,contacts,mode,giver) : null;
    // 共同站位先在面对面的局部坐标计算。抓点、掌面法线和路径一起转入世界坐标。
    if(space)for(const c of [...contacts.player,...contacts.npc]){
      for(const v of [c.offset,c.normal,c.along])v.applyQuaternion(space.rotation);
    }
    if (paired && !plan) { message('双方没有安全的共同接触范围'); return false; }
    const saved={x:body.pos.x,z:body.pos.z,yaw:body.yaw,visible:playerAvatar.visible,
      camera:stage.camera.position.clone(),look:stage.controls.target.clone()};
    if(binding){
      if(selfPickup){
        if(!binding.point || side!=='right')return false;
      }else if(space){
        if(binding.point || social || !playerAvatar.visible || !space.matches(body))return false;
      }else if(binding.point || !plan || social || !playerAvatar.visible || body.forward.z>-0.96 ||
          Math.hypot(body.pos.x,body.pos.z-plan.distance)>0.035)return false;
    }else{
      const padding=Math.max(1,1.23/stage.camera.aspect);
      stage.controls.target.set(0,paired?plan.height:0.85,paired?plan.distance/2:0.43);
      stage.camera.position.set(paired?1.8:1.64,paired?1.41:1.36,paired?0.66:2.97);
      stage.camera.position.sub(stage.controls.target).multiplyScalar(padding).add(stage.controls.target);
      stage.controls.update();
      if(paired) {
        body.teleport(0,plan.distance,Math.PI);
        playerAvatar.setVisible(true);
      }
    }
    const arm=npc.arms[side];
    const low={chest:arm.shoulder.y-arm.length*0.15,waist:arm.shoulder.y-arm.length*0.72,
      thigh:arm.shoulder.y*0.59,knee:arm.shoulder.y*0.39,floor:prop ? prop.height/2 : 0};
    const startY=low[options?.height??el('height').value] ?? 0.85;
    const at=(y,z)=>space?space.at(y,z):vec(0,y,z);
    const source=paired ? at(plan.sourceY,plan.sourceZ) : binding?.point?.clone() ?? vec(sign*0.19,startY,0.67);
    const dest=selfPickup ? vec(sign*0.12,source.y+0.11,0.34) : vec(-sign*0.20,1.035,0.585);
    const center=plan ? at(plan.height,plan.z) : null;
    const carryHeight = selfPickup ? dest.y : Math.min(Math.max(1.19,source.y+0.07),...contacts.npc.map(c=>{
      const arm=npc.arms[c.side];
      return arm.shoulder.y+arm.length*0.51;
    }));
    const mesh=binding?.mesh??(prop?makeProp(prop):null);
    if(mesh && !binding) {
      mesh.position.copy(source);
      scene.add(mesh);
      if(source.y>prop.height/2+0.03)scene.add(makeStand(source,prop));
      if(!paired) scene.add(makeStand(dest,prop));
    }
    // 物品无真实质量数据。按握持方式和尺寸估计操作节奏，双手托盒需要更长的起停。
    const load=prop ? (prop.hands===2 ? 1 : prop.type==='cup' ? 0.46 : 0.24)*prop.scale : 0;
    const path=createTravel(0.11+0.145*load);
    path.reset(source);
    const headroom=Math.min(...contacts.npc.map(c=>{
      const arm=npc.arms[c.side];
      return arm.shoulder.y+arm.length*0.51-carryHeight;
    }));
    j={binding,space,selfPickup,sample:prop && createEffort(relativeMass(prop)),headroom,drive:options?.drive??npc.motor.snapshot(),path,load,mode,plan,carryHeight,paired,social,giver,taker,side,prop,contacts,mesh,saved,manual:paired&&(options?.manual??el('manual').checked),
      source,dest,center,goal:source.clone(),holder:binding&&paired?giver:prop?'stand':'none',history:[],changes:[],peak:0,
      gap:null,opposed:null,count:0,reason:'',limits:false};
    if(paired) enter('align'); else enter('pickup');
    return true;
  }

  function drive(who,target,fraction,separation=0) {
    if(!driveGrips(actors[who],j.contacts[who],target,fraction,separation,who==='npc' ? j.drive : undefined)) abort('手掌目标无效');
  }
  const read = (who,goal) => measureGrips(actors[who],j.contacts[who],goal);
  function ready(who,measured,tol=0.013) {
    const ok=j.contacts[who].every(c=>{
      const state=actors[who].reach.stateFor(c.side);
      return state?.phase==='hold' && !state.limited;
    });
    j.limits ||= !ok;
    return ok && measured.gap<tol && measured.alignment>0.86;
  }
  function stable(condition,duration,dt) {
    j.stable=condition ? j.stable+dt : 0;
    return j.stable+1e-8>=duration;
  }
  function shift(dest,dt,speed=0.34) {
    // 到位包括减速和余下的位移，之后才允许放手或移交。
    const pace=(1-0.14*j.load)*(j.holder==='npc' ? j.drive.carry : 1);
    return j.path.advance(j.goal,dest,dt,speed*pace);
  }
  function before(dt,entry) {
    if(!j) return;
    if(occupied()) {finish();return;}
    j.elapsed+=dt;
    const {phase,paired,mode,goal,giver,taker,source,dest,center}=j;
    if(phase==='abort'||phase==='done') {
      if (paired && !j.space && phase==='done' && (!playerAvatar.visible || Math.hypot(body.pos.x,body.pos.z-j.plan.distance)>0.06
        || body.forward.z>-0.96)) { finish(); return; }
      if (!paired && !stance.settled) stance.update(null,dt,'both');
      return;
    }
    // 先看抓点。目光领先身体约两到三帧（30 Hz），反应时长不计入手臂时钟。
    if(!paired && phase==='pickup' && j.elapsed<=0.09) return source;
    if(paired) {
      if(j.binding && (j.elapsed>5.5 || !playerAvatar.visible || (j.space?!j.space.matches(body):
          Math.hypot(body.pos.x,body.pos.z-j.plan.distance)>0.045 || body.forward.z>-0.95))){
        abort('双方已离开交接位置或等待超时','player_left');return;
      }
      if(!j.space && (Math.hypot(body.pos.x,body.pos.z-j.plan.distance)>0.12 || body.forward.z>-0.89)) {
        abort('玩家离开接触位置','player_left');return;
      }
      stance.bend(j.plan.drop.npc,dt,true,j.effort);
      playerStance.bend(j.plan.drop.player,dt,true);
      if(!j.contacts.player.every(c=>visiblePalm(entry,c.side))) {
        if (phase!=='align'||j.elapsed>1.5) abort('玩家手掌不可见','occluded');
        return;
      }
    }
    if(phase==='align') {
      if(j.elapsed>=0.18 && stance.aligned && playerStance.aligned) {
        if(j.binding) enter('present');
        else if(j.social) waitFor('ready');
        else if(giver==='player') waitFor('pickup');
        else enter('pickup');
      }
      return center;
    }
    if(phase!=='wait' && j.elapsed>5.5) { abort('未达到接触条件','unreachable');return; }
    if(j.social) {
      if(phase==='wait') return center;
      const p=center.clone();
      const k=progress(j.elapsed/0.22);
      // 只有双方掌面实际贴合后才让位，接触两端速度为零。
      if(phase==='contact'){
        const reach=Math.min(npc.arms[j.side].length,player.arms[j.side].length);
        const yieldBy=Math.min(0.014,reach*0.032);
        p.z+=yieldBy*Math.sin(Math.PI*progress(j.elapsed/0.18))**2;
      }
      if(phase==='shake'){
        const u=progress((j.elapsed-0.2)/1.15);
        const ease=THREE.MathUtils.smoothstep(Math.min(u,1-u),0,0.10);
        p.y+=0.037*ease*Math.sin(4*Math.PI*u);
      }
      const close=phase==='shake'?k:0;
      const apart=phase==='separate'?k*0.105:0;
      // 玩家先伸手，NPC 根据实际玩家掌面接近，不读取按键或手势名称。
      drive('player',p,close,apart);
      if(phase!=='ready') {
        const observed=player.readPalm(j.side).point;
        drive('npc',phase==='separate'?p:observed,close,apart);
      }
      return p;
    }
    if(phase==='present'){
      drive(giver,source,1);
      return source;
    }
    if(phase==='lift') j.atEnd=shift(source.clone().setY(paired?center.y:j.carryHeight),dt);
    if(phase==='carry') {
      j.atEnd=shift(dest.clone().setY(j.carryHeight),dt);
      // path 每帧从内部直线进度重新采样，弧线只应用一次，手掌和道具共用同一目标。
      carryArc(goal,source,dest,j.load,j.headroom);
    }
    if(phase==='place') j.atEnd=shift(dest,dt,placementSpeed(goal.y-dest.y,0.34));
    if(phase==='offer') j.atEnd=shift(center,dt,0.22);
    if(phase==='pull') j.atEnd=shift(j.space?j.space.at(center.y,j.plan.pullZ):center.clone().setZ(j.plan.pullZ),dt,0.23);
    j.effort=j.sample(goal,dt,npcSupport(j),j.contacts.npc,j.drive.brace,paired);
    if(!paired) stance.update(goal,dt,j.prop.hands===2?'both':j.side,blocked,j.contacts[giver],j.effort);
    const k=THREE.MathUtils.smootherstep(j.elapsed,0,0.28);
    if(phase==='wait' && j.next==='pickup') return source;
    if(phase!=='pull') {
      // 落台与交接都先卸力，手指随后打开，掌面最后才撤走。
      const release=THREE.MathUtils.smootherstep(j.elapsed,0.075,phase==='open'?0.30:0.32);
      const grip=phase==='pickup'?0:phase==='close'?k:['release','open'].includes(phase)?1-release:phase==='clear'?0:1;
      const separate=phase==='clear'?k*0.085:phase==='release'?progress((j.elapsed-0.25)/0.25)*0.065:0;
      drive(giver,goal,grip,separate);
    }
    if(['receive','secure','release','pull'].includes(phase)) {
      drive(taker,phase==='pull'?goal:j.mesh.position,phase==='receive'?0:phase==='secure'?k:1);
    }
    if(!paired && (phase==='lift' || phase==='carry')) {
      const h=(goal.y-source.y)/Math.max(0.001,j.carryHeight-source.y);
      const ahead=phase==='carry' ? 1 : THREE.MathUtils.smootherstep(h,0.45,1);
      return goal.clone().lerp(dest,ahead*0.86);
    }
    return goal;
  }

  function after(dt) {
    if (!j || j.phase==='abort') return;
    if (j.phase==='done') {
      if (!j.binding && j.mesh && j.holder!=='stand') j.mesh.position.copy(read(j.holder,j.goal).estimate);
      return;
    }
    const {phase,giver,taker,goal,mesh,center,elapsed,paired}=j;
    j.limits=false;
    if(j.social && !['align','wait'].includes(phase)) {
      const p=read('player',center), n=read('npc',center);
      j.gap=n.estimate.distanceTo(p.estimate);
      j.opposed=-p.actual[0].normal.dot(n.actual[0].normal);
      if(phase==='ready' && stable(ready('player',p),0.05,dt)) enter('meet');
      if(phase==='meet' && stable(ready('npc',n)&&j.gap<0.014&&j.opposed>0.88,0.08,dt)) {
        j.count++;
        enter(j.mode==='shake'?'shake':'contact');
      }
      if(phase==='shake'||phase==='contact') {
        j.peak=Math.max(j.peak,j.gap);
        if(j.gap>0.04 || j.opposed<0.75) {abort('双手已脱离');return;}
        if(elapsed>(phase==='shake'?1.45:0.18)) enter('separate');
      }
      if(phase==='separate' && elapsed>0.38) {
        player.reach.cancel();npc.reach.complete();enter('done');
      }
    } else if(mesh && !['align'].includes(phase)) {
      const giverPose=read(giver,goal);
      if(j.binding)j.binding.update();
      if(phase==='present'){
        if(stable(ready(giver,giverPose),0.09,dt))enter('lift');
        return;
      }
      if(j.holder!=='stand') {
        const binding=read(j.holder,goal);
        j.peak=Math.max(j.peak,binding.spread);
        if(binding.spread>0.038 || binding.alignment<0.65) {abort('抓握位置已脱离');return;}
        if(!j.binding)mesh.position.copy(binding.estimate);
      }
      j.gap=giverPose.gap;
      if(phase==='pickup' && stable(ready(giver,giverPose),0.10,dt)) enter('close');
      if(phase==='close' && elapsed>=0.30 && ready(giver,giverPose)) {
        if(j.selfPickup){
          if(!j.binding.commit('npc')){abort('杯子已变化');return;}
          j.count++;
        }
        owner(giver);
        enter('lift');
      }
      if(['lift','carry','place','offer'].includes(phase) && j.atEnd &&
        stable(ready(giver,giverPose,0.008),0.09,dt)) {
        if(phase==='lift') enter(paired?'offer':'carry');
        if(phase==='carry'){
          if(j.selfPickup){npc.reach.complete();enter('done');}
          else enter('place');
        }
        if(phase==='place') enter('open');
        if(phase==='offer') {
          if(taker==='player') waitFor('receive');
          else enter('receive');
        }
      }
      if(phase==='open' && elapsed>0.3 && giverPose.gap<0.008) {
        owner('stand');mesh.position.copy(j.dest);enter('clear');
      }
      if(phase==='clear'&&elapsed>0.42) { npc.reach.complete();enter('done'); }
      if(['receive','secure','release','pull'].includes(phase)) {
        const receiving=read(taker,phase==='pull'?goal:mesh.position);
        j.gap=receiving.gap;
        if(phase==='receive' && stable(ready(taker,receiving),0.13,dt)) enter('secure');
        if(phase==='secure' && elapsed>=0.3 && stable(ready(taker,receiving,0.009)&&ready(giver,giverPose),0.10,dt)) {
          // 只有接收方握稳才能切换唯一持有者。两组手可以同时接触，物体只跟随一方。
          if(j.binding && !j.binding.commit(taker)){abort('杯子已变化');return;}
          owner(taker);j.count++;enter('release');
        }
        if(phase==='release' && elapsed>0.58) { actors[giver].reach.complete();enter('pull'); }
        if(phase==='pull' && j.atEnd && stable(ready(taker,receiving),0.16,dt)) enter('done');
      }
    }
    const who=j.social ? '' : ' · 持有者 '+actorLabel[j.holder];
    const err=j.gap!=null && !['done','align','wait','separate','clear'].includes(j.phase) ? ' · 相差 '+(100*j.gap).toFixed(1)+' cm' : '';
    const estimated = (j.paired?['npc','player']:['npc']).some(actor=>
      j.contacts[actor].some(c=>actors[actor].arms[c.side]?.palmSource!=='measured'));
    message((j.selfPickup && j.phase==='carry'?'收回杯子':labels[j.phase])+who+err+(estimated?' · 掌面为估算值':''));
  }
  for (const b of starts) b.onclick=()=>start(b.dataset.mode);
  el('stop').onclick=()=>stop();
  el('act').onclick=confirm;
  function describe() {
    const p=describeProp(el('prop').value,+el('scale').value,'npc',el('side').value);
    el('info').textContent=p.name+' · 宽 '+(p.width*100).toFixed(1)+' cm · '+(p.hands===2?'双手侧托':p.type==='cup'?'递出握杯把，接收握杯身':'单手包握');
  }
  el('prop').onchange=el('scale').onchange=describe;
  describe();sync();
  return { start,stop,confirm,before,after,get active(){return !!j;},
    get state(){return snapshot();},get object(){return j?.mesh;} };
}
