import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {Scene,Vector3,Texture} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {VRMLoaderPlugin} from '@pixiv/three-vrm';
import {alignToForward} from '../src/avatar/orient.js';
import {createRig} from '../src/play/rig.js';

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
import {createPhone} from '../src/lounge/phone.js';
const vrm=await load('avatar');
scene.add(vrm.scene);
const rig=createRig(vrm,{scene,reach:true}),phone=createPhone({vrm,rig});
const pos=name=>vrm.humanoid.getNormalizedBoneNode(name).getWorldPosition(new Vector3());
const tick=called=>{
 const pose=phone.update(1/60,true,called,false);
 rig.apply({dt:1/60,gestureBones:pose,expressions:phone.feed.expressions({}),headWant:0,gazeTarget:phone.target});
 phone.attach();
};
for(let i=0;i<455;i++)tick(false);
const screen=vrm.scene.getObjectByName('yuPhone');
const wrist=pos('rightHand');
assert.equal(phone.mode,'scrolling');
assert(wrist.y>pos('chest').y&&wrist.y<pos('rightUpperArm').y&&Math.abs(wrist.x)<.1&&wrist.z>.22);
assert(vrm.expressionManager.getValue('happy')>.2);
assert(phone.feed.answer('你刚才刷到了什么').includes('猫咪第一次见雪'));
const rows=[];
for(let i=0;i<155;i++){
  tick(false);
  const normal=screen.getWorldDirection(new Vector3()).negate();
  const eyes=pos('leftEye').lerp(pos('rightEye'),.5);
  assert(normal.dot(eyes.sub(screen.getWorldPosition(new Vector3())).normalize())>.999);
  const point=screen.worldToLocal(vrm.lookAt.target.position.clone());
  assert(Math.abs(point.y)<.07&&Math.abs(point.x)<.035&&Math.abs(point.z)<.025);
  for(const digit of ['Index','Middle','Ring','Little']){
    const mid=screen.worldToLocal(pos('right'+digit+'Intermediate'));
    assert(mid.z>.006&&mid.z<.024&&Math.abs(mid.x)<.04&&Math.abs(mid.y)<.077);
  }
  const thumb=screen.worldToLocal(pos('rightThumbDistal'));
  assert(thumb.z<-.009&&thumb.z>-.032);
  rows.push(point.y);
}
assert(Math.max(...rows)-Math.min(...rows)>.06);
for(let i=0;i<60;i++)tick(true);
const lowered=pos('rightHand');
assert.equal(phone.mode,'listening');
assert(!phone.target&&lowered.x<wrist.x-.1&&lowered.y<wrist.y-.06&&lowered.y>wrist.y-.18);
assert(lowered.z>pos('rightLowerArm').z+.14);
assert(vrm.expressionManager.getValue('happy')<.01);
assert(phone.feed.answer('刚刚刷到了啥').includes('猫咪第一次见雪'));
for(let i=0;i<35;i++){
  phone.update(1/60,false,false,true);
  rig.apply({dt:1/60,headWant:0});phone.attach();
}
assert.equal(phone.mode,'pocket');
assert(!screen.visible);
assert(phone.feed.answer('刚刚刷到了什么').includes('猫咪第一次见雪'));
console.log('Phone grip, reading gaze, smile, listening, stowing and recall passed');
