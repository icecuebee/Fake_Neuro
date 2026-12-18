import * as THREE from 'three';
import { createEffort, placementSpeed } from './effort.js';
import { createTravel } from './travel.js';

const v = (x=0,y=0,z=0) => new THREE.Vector3(x,y,z);
const R = 0.042;
const clamp = THREE.MathUtils.clamp;
const cm = m => (m * 100).toFixed(1) + ' cm';

export function createTrackingLab({ stage, rig, stance, visiblePalm, blocked, occupied }) {
  const { scene, camera, renderer, controls } = stage;
  const canvas = renderer.domElement, reach = rig.reach;
  const get = id => document.getElementById('track-' + id);
  const buttons = [...get('modes').querySelectorAll('button')];
  const fixed = [...document.querySelectorAll('#reach-targets button, #reach-side, #reach-style')];
  const ball = new THREE.Mesh(new THREE.SphereGeometry(R, 32, 22),
    new THREE.MeshStandardMaterial({ color: 0xff8a34, roughness: 0.38, emissive: 0x4a1700 }));
  ball.name = 'trackingBall';
  ball.castShadow = true;
  const mark = new THREE.Mesh(new THREE.SphereGeometry(0.012, 14, 10),
    new THREE.MeshBasicMaterial({color:0x50e3cb,depthTest:false,transparent:true}));
  mark.renderOrder = 110;
  const group = new THREE.Group();
  group.name = 'trackingLab';
  group.visible = false;
  group.add(ball, mark);
  scene.add(group);
  const stations = [0,1].map(i => {
    const base = new THREE.Group();
    const material = new THREE.MeshStandardMaterial({color:i ? 0x398c81 : 0x47628b});
    for (const [radius, height, y] of [[0.104,0.022,-0.011],[0.022,1,-0.51],[0.085,0.022,-1]]) {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius,radius,height,32),material);
      mesh.position.y = y;
      mesh.receiveShadow = true;
      base.add(mesh);
    }
    group.add(base);
    return base;
  });
  let sample, supportHand;
  const carryPath = createTravel(0.145);
  const aim = v(), goal = v(), wrist = v(), carry = v(), low = v(), high = v();
  const ray = new THREE.Raycaster(), plane = new THREE.Plane(), grabOffset = v();
  let drive, drag = null, mode = '', phase = '', side, t = 0, elapsed = 0, grip = 0;
  let liftHeight = 0, followHeight = 0;
  let settled = 0, gap = null, missing = false, first = true, held = false;
  const status = text => { if (get('status').textContent !== text) get('status').textContent = text; };
  const isPlayer = () => mode === 'player';
  const contact = () => rig.readPalm(side,{span:true, radius:isPlayer()?0:R});
  const station = (base,p) => {
    base.position.copy(p); base.position.y -= R;
    base.children[1].scale.y = base.position.y;
    base.children[1].position.y = -base.position.y/2;
    base.children[2].position.y = 0.011 - base.position.y;
  };

  function setPhase(next) {
    phase = next;
    settled = elapsed = 0;
  }
  function endDrag() {
    if (drag === null) return;
    if (canvas.hasPointerCapture(drag)) canvas.releasePointerCapture(drag);
    controls.enabled = true;
    drag = null;
  }
  function stop(immediate=false) {
    if (!mode) return;
    endDrag();
    held = false;
    group.visible = false;
    reach.cancel(immediate);
    if (immediate) {
      stance.reset();
      mode = phase = '';
      status('试演已结束');
    } else setPhase('return');
    sync();
  }
  function sync() {
    const active = !!mode;
    for (const b of fixed) b.disabled = active;
    for (const b of buttons) {
      b.disabled = active && mode !== b.dataset.mode;
      b.setAttribute('aria-pressed', String(mode === b.dataset.mode));
    }
    get('stop').disabled = !active || phase === 'return';
    get('side').disabled = active;
    get('grip').disabled = !(phase === 'follow' && !isPlayer() || phase === 'carry');
    get('grip').textContent = held ? '放上高台' : '抓住小球';
    get('depth').disabled = !(mode && !isPlayer() && ['follow','carry'].includes(phase));
  }
  function start(type,options) {
    if (mode || reach.active || occupied()) { status('请先结束当前动作'); return; }
    side = options?.side ?? get('side').value;
    if (!contact() || !stance.supported) { status('模型缺少手指或腿部骨骼'); return; }
    const s = side === 'right' ? -1 : 1;
    drive = options?.drive ?? rig.motor.snapshot();
    mode = type;
    held = missing = false;
    first = true;
    t = grip = 0;
    sample=createEffort(0.24);
    supportHand=[{side}];
    gap = null;
    low.set(s*0.46,0.755,0.79);
    high.set(-s*0.21,1.025,0.65);
    const arm = rig.arms[side];
    // 台面和物品尺寸不变。掌心向下时，手腕还要比球心高出球的半径。
    const ceiling = arm.shoulder.y + arm.length*0.56;
    liftHeight = Math.min(high.y+0.145,ceiling);
    followHeight = Math.min(1.08,ceiling-0.115);
    station(stations[0],low); station(stations[1],high);
    stations[0].visible = stations[1].visible = type === 'transfer';
    ball.visible = !isPlayer(); mark.visible = false;
    group.visible = true;
    goal.set(s*0.19,Math.min(1.12,followHeight+0.04),0.46);
    if (type === 'transfer') goal.copy(low);
    ball.position.copy(goal);
    aim.copy(goal);
    get('depth').value = Math.round(goal.z*100);
    setPhase(type === 'transfer' ? 'approach' : 'follow');
    sync();
    return true;
  }
  function gripAction() {
    if (phase === 'carry') {
      endDrag();
      stations[1].visible = true;
      setPhase('lift');
    } else if (phase === 'follow' && !isPlayer()) {
      endDrag();
      setPhase('approach');
    }
    sync();
  }

  // 在穿过球心的相机平面拖动，滚轮或滑杆独立调节场景纵深。
  function pointer(e) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera({x:(e.clientX-r.left)*2/r.width-1,y:1-(e.clientY-r.top)*2/r.height},camera);
  }
  function draggable() { return mode && !isPlayer() && ['follow','carry'].includes(phase); }
  function manual() {
    if (mode === 'auto') { mode = 'drag'; sync(); }
  }
  function moveTo(p) {
    manual();
    goal.set(clamp(p.x,-0.83,0.83),clamp(p.y,0.65,1.49),clamp(p.z,0.24,1.16));
    get('depth').value = Math.round(goal.z*100);
  }
  canvas.addEventListener('pointerdown', e => {
    if (!draggable() || e.button !== 0 || drag !== null) return;
    pointer(e);
    if (ray.ray.distanceToPoint(ball.position) > 0.068) return;
    e.stopImmediatePropagation(); e.preventDefault();
    manual(); controls.enabled = false;
    canvas.setPointerCapture(e.pointerId); drag = e.pointerId;
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(v()),ball.position);
    grabOffset.copy(goal).sub(ray.ray.intersectPlane(plane,v()));
  },true);
  canvas.addEventListener('pointermove',e => {
    if (e.pointerId !== drag) return;
    pointer(e);
    const p = ray.ray.intersectPlane(plane,v());
    if (p) moveTo(p.add(grabOffset));
    e.stopImmediatePropagation();
  },true);
  for (const name of ['pointerup','pointercancel','lostpointercapture']) {
    canvas.addEventListener(name,e=>{ if (e.pointerId === drag) endDrag(); },true);
  }
  canvas.addEventListener('wheel',e=>{
    if (!draggable()) return;
    pointer(e);
    if (ray.ray.distanceToPoint(ball.position)>0.085) return;
    e.preventDefault(); e.stopImmediatePropagation();
    moveTo(goal.clone().add(v(0,0,Math.sign(e.deltaY)*0.04)));
  },{capture:true,passive:false});
  get('depth').oninput = () => { if (draggable()) moveTo(goal.clone().setZ(+get('depth').value/100)); };
  for (const b of buttons) b.onclick = () => { if (!mode) start(b.dataset.mode); };
  get('stop').onclick = () => stop();
  get('grip').onclick = gripAction;
  sync();

  function before(dt, entry) {
    if (!mode) return;
    if (occupied()) { stop(true); return; }
    elapsed += dt; t += dt;
    if (phase === 'return') {
      stance.update(null,dt,side);
      status('收手归位中');
      if (stance.settled && !reach.active) stop(true);
      return;
    }
    if (phase === 'done') {
      if (!stance.settled) stance.update(null,dt,side);
      return;
    }
    if (phase==='approach' && mode==='transfer' && first && elapsed<=0.09) return goal;
    if (isPlayer()) {
      const p = visiblePalm(entry,'right',{span:true});
      missing = !p;
      if (missing) {
        reach.cancel(); mark.visible = false; first = true; gap = null;
        stance.update(null,dt,side,blocked);
        status('看不到玩家右掌，等待重新出现');
        return;
      }
      goal.copy(p);
    } else if (mode === 'auto' && phase === 'follow') {
      const sign = side === 'right' ? -1 : 1;
      goal.set(sign*(0.23+0.16*Math.sin(1.7*t)),followHeight+0.115*Math.sin(2.2*t),0.5+0.065*Math.sin(1.1*t));
      get('depth').value = Math.round(goal.z*100);
    }
    if (phase === 'lift') goal.copy(carry);
    if (phase === 'transport') goal.copy(high).setY(liftHeight);
    if (phase === 'place' || phase === 'open') goal.copy(high);
    if (phase === 'clear') {
      // 松手后球留在台面，先向上抬掌再向身体收回。
      goal.copy(high).add(v(0,0.14,0)).addScaledVector(rig.frame.forward,-0.115*clamp((elapsed-0.23)/0.26,0,1));
    }
    if (!held && phase !== 'clear') ball.position.copy(goal);
    // 持物时目标可以比手快，物体仍只能随实际手掌移动。
    // 持球后惯性作用于手的目标。物体仍在骨骼回写后贴合掌面，绝不单独滞后。
    if (held) {
      const speed=phase==='place'?placementSpeed(aim.y-high.y,0.52):0.52;
      carryPath.advance(aim,goal,dt,speed*drive.carry);
    }
    else aim.add(goal.clone().sub(aim).clampLength(0,dt*1.15));
    const support=phase==='close'?grip:phase==='open'?1-clamp(elapsed/0.19,0,1):held?1:0;
    const effort=sample(aim,dt,support,supportHand,drive.brace);
    stance.update(phase === 'clear' ? high : aim,dt,side,blocked,null,effort);
    const {point:palm,wrist:hand} = contact();
    const offset = first ? rig.frame.forward.clone().multiplyScalar(0.05).add(v(0,-0.05,0))
      : palm.sub(hand);
    const next = aim.clone().sub(offset);
    if (first) wrist.copy(next);
    else wrist.add(next.sub(wrist).clampLength(0,dt*1.35));
    first = false;
    if (phase === 'close') grip = Math.min(1,grip+dt*4);
    if (phase === 'open') grip = 1-clamp((elapsed-0.055)/0.195,0,1);
    reach.track(side,wrist,isPlayer() ? 'natural' : 'down',grip,null,drive);
    if (phase==='transport') return aim.clone().lerp(high,0.75);
    return aim;
  }

  function after(dt) {
    if (!mode || missing || phase === 'return' || phase === 'done') return;
    const palm = contact().point;
    mark.visible = true;
    mark.position.copy(palm);
    gap = palm.distanceTo(goal);
    if (held) ball.position.copy(palm);
    const s = reach.state;
    const near = gap < 0.012 && !s?.limited && s?.phase === 'hold';
    settled = near ? settled + dt : 0;
    if (phase === 'approach' && settled > 0.11) setPhase('close');
    if (phase === 'close' && grip >= 1 && near) {
      // 闭合当帧就随实际掌心移动，不能让球在原目标上多留一帧。
      held = true;
      ball.position.copy(palm);
      carryPath.reset(aim);
      carry.copy(goal); carry.y = Math.max(carry.y,liftHeight);
      setPhase(mode === 'transfer' ? 'lift' : 'carry');
      sync();
    }
    if (phase === 'lift' && settled > 0.08) setPhase('transport');
    if (phase === 'transport' && settled > 0.08) setPhase('place');
    if (phase === 'place' && gap < 0.005 && settled > 0.12) setPhase('open');
    if (phase === 'open' && grip === 0 && gap < 0.008) {
      held = false;
      ball.position.copy(high);
      setPhase('clear');
      sync();
    }
    if (phase === 'clear' && elapsed > 0.62) {
      mark.visible = false;
      reach.complete();
      setPhase('done');
      status('已放上高台 · 点击结束归位');
      sync();
      return;
    }
    if (elapsed > 5 && !['carry','follow'].includes(phase)) {
      if (held) { setPhase('carry'); sync(); }
      else if (mode !== 'transfer') { grip = 0; setPhase('follow'); sync(); }
      status('当前目标够不到，请移近小球或结束试演');
      return;
    }
    const label = { follow: isPlayer() ? '跟随玩家右掌' : '追球', approach:'对准球心', close:'合拢手指',
      clear:'抬手离开台面', lift:'抬起小球', transport:'转向高台', place:'放低小球', open:'松开手指', carry:'已抓住 · 可拖动' }[phase];
    status(label + ' · ' + (s?.limited ? '超出手臂范围 · ' : '') + '相差 ' + cm(gap));
  }
  return { before, after, stop, start, gripAction, ball,
    get active() { return !!mode; },
    get object() { return group.visible && ball.visible ? ball : null; },
    get state() { return { mode,phase,side,held,missing,grip,gap,target:goal.clone(), ...stance.state }; } };
}
