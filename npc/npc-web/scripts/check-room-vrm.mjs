import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {Scene,Vector3,Texture} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {VRMLoaderPlugin} from '@pixiv/three-vrm';
import {alignToForward} from '../src/avatar/orient.js';
import {createRig} from '../src/play/rig.js';
import {createPlayerMotion} from '../src/play/playerMotion.js';
import {createPlayerCup} from '../src/interaction/playerCup.js';
import {createIntentScene} from '../src/interaction/intentScene.js';

globalThis.window=new EventTarget();
globalThis.self=globalThis;
globalThis.document={getElementById:()=>({})};
const scene=new Scene();
async function load(name){
  const loader=new GLTFLoader();
  loader.register(parser=>new VRMLoaderPlugin(parser));
  loader.register(()=>({name:'skipTextures',loadTexture:async()=>new Texture()}));
  const bytes=readFileSync('public/'+name+'.vrm');
  const {userData:{vrm}}=await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'');
  vrm.scene.userData.__align=alignToForward(vrm);
  return vrm;
}
const npc=await load('npc-preview'),vrm=await load('player-preview');
scene.add(npc.scene);
const rig=createRig(npc,{scene,reach:true});
const motion=createPlayerMotion({vrm,scene,npc:rig});
const {body,playerAvatar,playerGesture}=motion;
const lab={exchange:{active:false},tracking:{active:false},active:false};
const cups=createIntentScene({stage:{scene},rig,playerAvatar,interactions:lab,reset(){}});
cups.set('stand');
const pc=createPlayerCup({body,avatar:playerAvatar,scene:cups,input:playerGesture,blocked:()=>false,lab,control:{active:false}});
let now=0;
function tick(){
  const dt=1/60;
  now+=dt;
  body.update(dt,{approach:pc.approach});
  pc.before(dt);
  motion.advance(now,{seen:false},dt);
  pc.after(dt);
  cups.update();
}
const bone=name=>vrm.humanoid.getNormalizedBoneNode(name).getWorldPosition(new Vector3());
for(let i=0;i<10;i++)tick();
const start=bone('hips').y;
body.teleport(1.04,.74,Math.PI);
playerAvatar.rig.legs.seat=1;tick();tick();
const knee=bone('leftLowerLeg'),hip=bone('hips');
assert.ok(knee.z<hip.z-.28 && hip.y<start-.25);
console.log('Seated hips/knee/foot',hip.toArray(),knee.toArray(),bone('leftFoot').toArray());
playerAvatar.rig.legs.seat=0;
body.reset();
for(const action of ['take','place']){
  for(let i=0;i<75;i++)tick();
  const promise=pc.start(action);
  for(let i=0;i<1200 && pc.active;i++)tick();
  assert.ok(!pc.active);
  const result=await promise;
  console.log(action,result,cups.holder);
  assert.ok(result.ok);
  assert.equal(cups.holder,action==='take'?'player':'stand');
}

import {createExchangeLab} from '../src/play/exchangeLab.js';
const fields=new Map();
document.querySelectorAll=()=>[];
document.getElementById=id=>{
  if(!fields.has(id))fields.set(id,{querySelectorAll:()=>['move','take','give'].map(mode=>({dataset:{mode},setAttribute(){}})),
    value:({'pair-prop':'cup','pair-scale':'1','pair-side':'right'})[id]});
  return fields.get(id);
};
for(let i=0;i<80;i++)tick();
body.reset();
tick();
const exchange=createExchangeLab({stage:{scene,camera:{position:new Vector3()},controls:{target:new Vector3(),update(){}}},rig,playerAvatar,body,stance:rig.stance,
  playerStance:playerAvatar.rig.stance,visiblePalm:()=>playerAvatar.rig.readPalm("right")?.point,blocked:()=>false,occupied:()=>false});
lab.exchange=exchange;
const binding=cups.binding(cups.id,'stand');
assert.ok(exchange.start('move',{binding,side:'right',manual:false}));
const phases=new Set();
for(let i=0;i<1000;i++){
  const dt=1/60;
  tick();
  const target=exchange.before(dt);
  rig.apply({dt,gaze:'player',gazeTarget:target||new Vector3(0,1,1),headWant:1});
  exchange.after(dt);
  phases.add(exchange.state.phase);
  if(['done','abort'].includes(exchange.state.phase))break;
}
console.log('NPC',Array.from(phases),cups.holder);
assert.equal(cups.holder,'npc');
assert.equal(exchange.state.phase,'done');
assert.equal(exchange.state.count,1);

import {createNpcApproach} from '../src/interaction/npcApproach.js';
exchange.stop(true);
const nav=createNpcApproach({rig,body,scene:cups,occluder:{query:()=>false}});
for(const mode of ['take','give','take']){
  const dt=1/60;
  for(let i=0;i<70;i++){tick();rig.apply({dt});}
  const start=playerAvatar.root.quaternion.clone();
  console.log(mode,nav.issue(),body.pos.toArray(),body.yaw);
  nav.begin();
  let space;
  for(let i=0;i<1400&&!space;i++){
    tick();space=nav.step(dt);rig.apply({dt});
  }
  assert.ok(space);
  assert.ok(exchange.start(mode,{binding:cups.binding(cups.id,cups.holder),space,side:'right',manual:false}));
  let peak=0;
  for(let i=0;i<1300;i++){
    tick();
    const target=exchange.before(dt,{seen:true});
    rig.apply({dt,gaze:'player',gazeTarget:target||new Vector3(0,1,1),headWant:1});
    exchange.after(dt);
    peak=Math.max(peak,start.angleTo(playerAvatar.root.quaternion));
    if(['done','abort'].includes(exchange.state.phase))break;
  }
  console.log(mode,cups.holder,exchange.state.phase,exchange.state.reason);
  assert.equal(exchange.state.phase,'done');
  exchange.stop(true);
  nav.finish();
  for(let i=0;i<600&&nav.returning;i++){
    tick();nav.retreat(dt);rig.apply({dt});
    peak=Math.max(peak,start.angleTo(playerAvatar.root.quaternion));
  }
  console.log('max yaw error',peak*180/Math.PI);
  assert.ok(peak<.001);
}
