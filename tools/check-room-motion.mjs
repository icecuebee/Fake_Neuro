import './room-test-hook.mjs';
import {wireRoom,roomMotion} from './room-motion.mjs';
import {runSequence} from './turn-order.mjs';
import {makeEmbrace,wireEmbrace} from './npc-embrace.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {wirePerformance} from "./npc-performance.mjs";
import {makeDirector,wireBody} from './body-director.mjs';
const root=resolve(process.argv[2]||'npc/npc-web');
for(const file of ['main.js','brain/index.js','play/rig.js']){
 const id='/src/'+file, code=readFileSync(root+id,'utf8');
 wireRoom(wireEmbrace(wireBody(file==='main.js'?wirePerformance(code):code,id),id),id);
}
const load=p=>import(pathToFileURL(resolve(root,p)));
const T=await load('node_modules/three/build/three.module.js');
const {GLTFLoader}=await load('node_modules/three/examples/jsm/loaders/GLTFLoader.js');
const {VRMLoaderPlugin}=await load('node_modules/@pixiv/three-vrm/lib/three-vrm.module.js');
const {alignToForward}=await load('src/avatar/orient.js');
const {createRig}=await load('src/play/rig.js');
globalThis.window=new EventTarget();globalThis.self=globalThis;globalThis.document={getElementById:()=>({})};
const loader=new GLTFLoader();
loader.register(p=>new VRMLoaderPlugin(p));
loader.register(()=>({name:'skipTextures',loadTexture:async()=>new T.Texture()}));

const {createPlayerMotion}=await load('src/play/playerMotion.js');
async function avatar(name){
 const bytes=readFileSync(resolve(root,'public/'+name+'.vrm'));
 const {userData:{vrm}}=await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'');
 vrm.scene.userData.__align=alignToForward(vrm);return vrm;
}
const npc=await avatar('avatar'),player=await avatar('player-preview');
const scene=new T.Scene();scene.add(npc.scene);
const rig=createRig(npc,{scene,reach:true}),motion=createPlayerMotion({vrm:player,scene,npc:rig});
const {body,playerAvatar}=motion;
const director=makeDirector(T,npc);
let obstacle=false,busy=false;
const navCode=wireEmbrace(readFileSync(root+'/src/interaction/npcApproach.js','utf8'),'/src/interaction/npcApproach.js').replace("'three'","'"+pathToFileURL(resolve(root,'node_modules/three/build/three.module.js')).href+"'");
const {createNpcApproach}=await import('data:text/javascript;base64,'+Buffer.from(navCode).toString('base64'));
const nav=createNpcApproach({body,rig,scene:{stand:new T.Vector3(.21,1,.68)},occluder:{query:()=>false}});
const hug=makeEmbrace(T,{rig,body,playerAvatar,director,blocked:(a,b)=>obstacle||nav.blocked(a,b),occupied:()=>busy,note:console.log});
const at=(v,k)=>v.humanoid.getRawBoneNode(k).getWorldPosition(new T.Vector3());
let now=0;
function tick(){
 const dt=1/60;now+=dt;
 body.update(dt,{});motion.advance(now,{seen:false},dt);
 hug.update(dt);director.restore();rig.apply({dt});if(hug.posing)hug.pose();
 npc.update(dt);scene.updateMatrixWorld(true);hug.measure();
}

const {createRoom}=await load('src/interaction/room.js');
const {createSceneReader}=await load('src/perceive/environment.js');
const room=createRoom({stage:{scene,renderer:{domElement:new EventTarget()}},body,avatar:playerAvatar,cups:{},busy:()=>false,notice:()=>{}});
let wall=false;
const reader=createSceneReader({rig,playerAvatar,occluder:{query:()=>wall},objects:room.objects});
const world=()=>reader.capture(null,null,false);
const task=npc.roomMotion=roomMotion(T,{rig,room,world,body,blocked:nav.blocked,notice:()=>{},occupied:()=>false});
const point=k=>at(npc,k);
const dt=1/60;
let turning=0,clearance=Infinity;
async function run(cmd){
 const p=task.run(cmd);
 for(let i=0;i<1500&&task.phase;i++){
   const a=npc.scene.position.clone(),q=npc.scene.quaternion.clone();
   task.update(dt);tick();
   if(task.phase==='walk')clearance=Math.min(clearance,npc.scene.position.distanceTo(room.chair.position));
   if(a.distanceTo(npc.scene.position)>.001&&q.angleTo(npc.scene.quaternion)>.003)turning++;
 }
 assert.equal(task.phase,'');
 const result=await p;
 console.log(cmd,result,turning,point('hips').toArray(),point('leftFoot').toArray());
 return result.ok;
}
tick();
assert.equal(task.intent('坐到椅子上'),'sit');
assert.equal(world().objects[0]?.type,'chair');
assert.ok(await run('sit'));
assert.ok(turning>15);
assert.ok(task.seated&&room.reserved);
const hip=point('hips');
assert.ok(Math.abs(hip.y-.5625)<.01 && Math.abs(hip.z-1.075)<.04);
assert.ok(point('leftLowerLeg').z<hip.z-.25);
assert.ok(point('leftFoot').y<.12);
room.action('chair');assert.equal(room.mode,'idle');
assert.ok(await run('stand'));assert.ok(!room.reserved);
rig.stance.reset();room.chair.position.set(-1,0,-1);tick();
assert.equal(world().objects.length,0);
assert.ok(await run('find'));
rig.stance.reset();tick();clearance=Infinity;
assert.ok(await run('sit'));
assert.ok(clearance>.31);assert.ok(await run('stand'));
wall=true;
assert.equal(await run('find'),false);
wall=false;room.chair.position.set(1.04,0,1.10);rig.stance.reset();tick();
room.action('chair');assert.equal(await run('sit'),false);

room.reset();rig.stance.reset();tick();
const initial=point('hips').y,leftFoot=point('leftFoot');
assert.ok(await run(task.intent('请蹲下')));
assert.ok(task.crouched&&point('hips').y<initial-.3);
for(let i=0;i<120;i++){task.update(dt);tick()}
assert.ok(point('leftFoot').distanceTo(leftFoot)<.005);
const low=point('hips').y;
assert.ok(await run(task.intent('半蹲')));
assert.ok(point('hips').y>low+.08);
assert.ok(await run(task.intent('站起来')));
assert.ok(Math.abs(point('hips').y-initial)<.01);
assert.ok(await run(task.intent('蹲一下再站起来')));
assert.ok(!task.crouched);
assert.ok(await run('sit'));assert.ok(await run('crouch'));assert.ok(!task.seated&&task.crouched);
assert.ok(await run('sit'));assert.ok(task.seated&&!task.crouched);
console.log('squat, hold, half, rise, sit transitions OK');
