import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {wirePerformance} from "./npc-performance.mjs";
import {makeDirector,wireBody} from './body-director.mjs';
const root=resolve(process.argv[2]||'npc/npc-web');
for(const file of ['main.js','brain/index.js','play/rig.js']){
 const id='/src/'+file, code=readFileSync(root+id,'utf8');
 wireBody(file==='main.js'?wirePerformance(code):code,id);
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
const bytes=readFileSync(resolve(root,'public/avatar.vrm'));
const {userData:{vrm}}=await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'');
vrm.scene.userData.__align=alignToForward(vrm);
const scene=new T.Scene();scene.add(vrm.scene);
const rig=createRig(vrm,{scene,reach:true});
const d=makeDirector(T,vrm);
const pos=b=>b.getWorldPosition(new T.Vector3());
const raw=k=>vrm.humanoid.getRawBoneNode(k);
const norm=k=>vrm.humanoid.getNormalizedBoneNode(k);
const run=(s)=>{d.restore();rig.apply({dt:1/60});const result=d.solve(s,s.hand,1);vrm.update(1/60);scene.updateMatrixWorld(true);return result};
assert.equal(d.local('指一下你自己的眼睛')[0].target,'eye');
assert.equal(d.local('不要指你的眼睛').length,0);
assert.equal(d.local('用左手指一下右眼，然后指鼻子').length,2);
assert.equal(d.validate([{target:'space',position:[Infinity,0,0]},{target:'bad'}]).length,0);
for(const hand of ['right','left']){
 for(const target of ['eye','nose','mouth','ear','shoulder','chest','up','front','side','waist','forehead','chin','head']){
 const step=d.validate([{hand,target}])[0];
 const {target:t,tip}=run(step);
 const finger=pos(raw(hand+'IndexDistal')),dir=finger.clone().sub(pos(raw(hand+'IndexIntermediate'))).normalize();
 const end=finger.addScaledVector(dir,.016);
 assert.ok(end.distanceTo(tip)<.025);
 assert.ok(dir.dot(t.clone().sub(end).normalize())>.7);
 assert.ok(norm(hand+'MiddleIntermediate').quaternion.angleTo(new T.Quaternion())>1);
 assert.ok(norm(hand+'IndexIntermediate').quaternion.angleTo(new T.Quaternion())<.05);
 const bend=norm(hand+'LowerArm').quaternion.angleTo(new T.Quaternion());
 const wrist=norm(hand+'Hand').quaternion.angleTo(new T.Quaternion());
 assert.ok(wrist<=1.391);
 console.log(hand,target,'err mm',Math.round(end.distanceTo(tip)*1000),'aim',dir.dot(t.clone().sub(end).normalize()).toFixed(2),'elbow/wrist',Math.round(bend*57),Math.round(wrist*57),Math.round(dir.angleTo(pos(raw(hand+'Hand')).sub(pos(raw(hand+'LowerArm'))))*57));
 }
}

const index=wireBody(readFileSync(root+'/src/brain/index.js','utf8'),'/src/brain/index.js')
  .replace(/from '(\.[^']+)'/g,(_,path)=>"from '"+pathToFileURL(resolve(root,'src/brain',path)).href+"'");
const {createBrain}=await import('data:text/javascript;base64,'+Buffer.from(index).toString('base64'));
const body=[{hand:'left',target:'eye',side:'right',shape:'point'}];
const content=JSON.stringify({turn_id:1,intent:'指右眼',utterance:{text:'我的右眼在这里。',execution:{decision:'act',order:'after'},body},timeline:[],gaze:[],expression:[]});
let count=0;
globalThis.fetch=async(url,init)=>{
  const payload=JSON.parse(init.body);
  assert.match(payload.messages[0].content,/utterance\.body/);
  assert.match(payload.messages[0].content,/distanceCm/);
  assert.match(payload.messages[0].content,/execution/);
  count++;
  if(!payload.stream)return Response.json({choices:[{message:{content}}]});
  const chunks=[content.slice(0,-20),content.slice(-20)];
  return new Response(chunks.map(value=>'data: '+JSON.stringify({choices:[{delta:{content:value}}]})+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
};
for(const stream of [false,true]){
 let early;
 const brain=createBrain({mode:'llm',persona:{},llmConfig:{endpoint:'http://localhost/test',model:'fixture'}});
 const result=await brain.think('用左手指右眼',{bodyContext:'distanceCm:120',stream,onPartial:p=>early=p.body});
 assert.equal(result.execution.order,'after');
 assert.deepEqual(result.body,body);
 if(stream)assert.deepEqual(early,body);
}
assert.equal(count,2);
console.log('API fixtures OK');

d.restore();
d.prepare('请做这个动作');
d.accept([...body,{hand:'both',target:'space',position:[10,0,30],direction:[0,1,0],shape:'01100'}]);
d.start();
for(let i=0;i<250;i++){
 d.restore();rig.apply({dt:1/60});d.frame(1/60,false);vrm.update(1/60);
 if(i===55){
   assert.ok(pos(raw('leftIndexDistal')).distanceTo(pos(raw('rightEye')))<.2);
   assert.ok(norm('leftRingIntermediate').quaternion.angleTo(new T.Quaternion())>1);
 }
 if(i===170)for(const h of ['left','right']){
   assert.ok(norm(h+'MiddleIntermediate').quaternion.angleTo(new T.Quaternion())<.05);
   assert.ok(norm(h+'LittleIntermediate').quaternion.angleTo(new T.Quaternion())>1);
 }
}
assert.equal(d.active,false);
d.prepare('指一下你自己的眼睛');d.start();d.frame(.02,true);assert.equal(d.active,false);
console.log('multi-step, cross-side, bilateral and lock OK');
