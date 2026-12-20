import assert from 'node:assert/strict';
import {Scene,PerspectiveCamera,Group,Mesh,BoxGeometry,Vector3} from 'three';
import {createRoom} from '../src/interaction/room.js';
import {createBody} from '../src/play/body.js';
import {playerLegs,gait} from '../src/play/playerLegs.js';
globalThis.window=new EventTarget();
const scene=new Scene(),body=createBody({scene});
const canvas=new EventTarget();
canvas.getBoundingClientRect=()=>({left:0,top:0,width:800,height:600});
const camera=new PerspectiveCamera(35,4/3,.01,100);
camera.position.set(0,1.4,6);
camera.lookAt(0,.9,0);
camera.updateMatrixWorld();
const nodes={};
function add(name,parent,x,y,z){
  const obj=nodes[name]=new Group();
  parent.add(obj);obj.position.set(x,y,z);
  return obj;
}
const hip=add('hips',scene,0,1.008,0);
for(const side of ['left','right']){
  const upper=add(side+'UpperLeg',hip,side==='left'?-.08:.08,-.044,0);
  const shin=add(side+'LowerLeg',upper,0,-.387,0);
  add(side+'Foot',shin,0,-.456,0);
}
const legs=playerLegs({humanoid:{getNormalizedBoneNode:key=>nodes[key]}},body);
const cup=new Mesh(new BoxGeometry(.12,.14,.12)),standMesh=new Group();
cup.position.set(.21,1,.68);scene.add(cup,standMesh);
const commands=[];
const cups={cup,standMesh,holder:'stand'};
let blocked=false;
const room=createRoom({stage:{scene,camera,renderer:{domElement:canvas}},body,avatar:{rig:{legs}},cups,
  busy:()=>false,blocked:()=>blocked,notice(){},send:t=>commands.push(t)});
function tick(n=1){
  for(let i=0;i<n;i++){
    room.update(1/60);
    const prev=body.pos.clone();
    body.update(1/60,{enabled:!room.seated,approach:room.approach});
    const offset=body.pos.clone().sub(prev);
    if(room.approach && offset.length()>.005){
      offset.normalize();
      assert.ok(offset.x*body.forward.x+offset.z*body.forward.z>.77, 'sliding sideways');
    }
    legs.restore();legs.apply(1/60,legs.seat);
  }
}
function key(code,down){
  window.dispatchEvent(Object.assign(new Event(down?'keydown':'keyup'),{code}));
}
function click(x,y,z,drag=0){
  scene.updateMatrixWorld();
  const p=new Vector3(x,y,z).project(camera);
  for(const type of ['pointerdown','pointerup'])canvas.dispatchEvent(Object.assign(new Event(type),
    {button:0,clientX:400*(1+p.x)+(type==='pointerup'?drag:0),clientY:300*(1-p.y)}));
}
for(const code of ['KeyW','KeyS','ArrowUp','ArrowDown']){
  const z=body.pos.z;
  key(code,true);tick(16);
  assert.equal(body.pos.z<z,code==='KeyW'||code==='ArrowUp');
  assert.ok(nodes.leftUpperLeg.quaternion.angleTo(nodes.rightUpperLeg.quaternion)>.01);
  key(code,false);tick(80);
  assert.ok(Math.abs(hip.position.y-1.008)<.001);
}
for(let i=0;i<120;i++){
  const phase=i*Math.PI/60;
  const drop=.843-Math.sqrt(.843**2-(.2*Math.sin(phase))**2)+.006;
  const p=gait(phase,1,1,'left',.387,.456,.2,drop);
  const foot=drop+.387*Math.cos(p.thigh)+.456*Math.cos(p.thigh-p.knee);
  assert.ok(foot<=.8430001);
  if(Math.cos(phase)<0)assert.ok(Math.abs(foot-.843)<.00001);
}
click(-1.24,1.4,.23,24);assert.equal(room.lit,false);
click(-1.24,1.4,.23);assert.equal(room.lit,true);
click(1.04,.45,1.1);tick(440);
assert.equal(room.mode,'sit');assert.equal(legs.seat,1);
assert.ok(Math.abs(hip.position.y-.633)<.005);
click(.21,1,.68);tick(55);
assert.equal(room.mode,'idle');assert.deepEqual(commands,['（拿起杯子）']);
cups.holder='player';click(.21,1,.68);assert.equal(commands.at(-1),'（放下杯子）');
room.action('chair');tick(90);key('KeyS',true);tick(60);
assert.equal(room.mode,'idle');key('KeyS',false);
cups.holder='stand';cups.stand={x:.21,z:.68};
body.teleport(-3,3,0);
room.action('cup');tick(600);
assert.equal(room.mode,'idle');assert.equal(commands.at(-1),'（拿起杯子）');
blocked=true;room.action('chair');tick();assert.equal(room.mode,'idle');
console.log('Room, picking, gait and sit/stand checks passed');
