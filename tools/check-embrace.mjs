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
 wireEmbrace(wireBody(file==='main.js'?wirePerformance(code):code,id),id);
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
for(let i=0;i<20;i++)tick();
console.log('start',body.pos.toArray(),body.forward,playerAvatar.visible);
assert.ok(!hug.request('不要抱我'));
assert.ok(hug.request('你能抱我一下吗'));
let held=0,phase='';
for(let i=0;i<780;i++){
 tick();
 if(hug.phase!==phase){phase=hug.phase;console.log(phase,now,npc.scene.position.toArray())}
 if(phase==='hold' && ++held===60){
  const center=at(player,'leftUpperArm').lerp(at(player,'rightUpperArm'),.5);
  console.log('center',center.toArray(),'facing',rig.frame.forward.dot(new T.Vector3(body.forward.x,0,body.forward.z)));
  for(const side of ['left','right']){
   for(const name of ['LowerArm','Hand','MiddleDistal']){
    const diff=at(npc,side+name).sub(center);
    if(name==='Hand'){
      assert.ok(-diff.dot(new T.Vector3(body.forward.x,0,body.forward.z))>.055);
      assert.ok(diff.dot(rig.frame.right)*(side==='left'?-1:1)>.11);
    }
    console.log(side,name,'depth',-diff.dot(new T.Vector3(body.forward.x,0,body.forward.z)),'height',diff.y,'lateral',diff.dot(rig.frame.right));
   }
  }
 }
}
assert.ok(held>90);assert.equal(hug.phase,'');

obstacle=true;assert.ok(!hug.request('抱抱我'));obstacle=false;
busy=true;assert.ok(!hug.request('抱我一下'));busy=false;
assert.ok(hug.request('抱抱我'));
for(let i=0;i<35;i++)tick();
hug.request('停下');
for(let i=0;i<280;i++)tick();
assert.equal(hug.phase,'');
rig.stance.reset();body.teleport(-.75,1.15,-.578);tick();
assert.ok(hug.request('过来抱我一下'));
let i=0;
while(hug.phase==='approach'&&i++<1080){
 tick();
 assert.ok(nav.distance()>.26);
}
assert.equal(hug.phase,'hold');
for(let i=0;i<50;i++)tick();
body.teleport(-.75,1.36,-.578);tick();
assert.equal(hug.phase,'release');
console.log('walk around, interruption, obstacle, occupied and step away OK');

for(let i=0;i<400;i++)tick();
function reset(){
  rig.stance.reset();body.reset();
  for(let i=0;i<15;i++)tick();
}
function evaluate(text,plan){
  reset();hug.begin(text);assert.ok(hug.accept(plan),text);
  const samples=[];let seq=-1,prev='';
  for(let i=0;i<1450 && hug.phase;i++){
    tick();
    if(hug.phase==='hold'){
      if(prev!=='hold')seq++;
      const hand=at(npc,'rightHand').lerp(at(npc,'rightMiddleDistal'),.61);
      const head=at(player,'head').add(new T.Vector3(0,.175,0));
      const ankle=at(npc,'rightFoot'),shin=at(player,'leftLowerLeg').lerp(at(player,'leftFoot'),.46);
      samples.push({seq,toes:at(npc,'rightToes').distanceTo(shin),head:hand.distanceTo(head),leg:ankle.distanceTo(shin),lift:ankle.y,
        left:at(npc,'leftHand').distanceTo(at(player,'rightUpperArm')),
        nose:at(npc,'rightIndexDistal').distanceTo(at(npc,'head')),
        planted:at(npc,'leftFoot').y});
    }
    prev=hug.phase;
  }
  assert.equal(hug.phase,'');
  const min=(key,n=0)=>Math.min(...samples.filter(s=>s.seq===n).map(s=>s[key]));
  const max=key=>Math.max(...samples.map(s=>s[key]));
  console.log(text,seq,'head',min('head'),'toes',min('toes'),'leg',min('leg'),'lift',max('lift'),'support',max('planted')-min('planted'),'left',min('left'),'nose',min('nose',1));
  return {min,max,seq};
}
const pat=evaluate('摸一下我的头');
assert.match(hug.context(),/rightHand/);
const kick=evaluate('踢我一脚');
assert.match(hug.context(),/rightFoot/);
const seq=evaluate('先拍肩再指鼻子',[{who:'player',target:'shoulder',hand:'left',side:'right',repeat:2,path:[[0,5,0],[0,0,0],[0,5,0]]},{who:'self',target:'nose',shape:'point'}]);

assert.ok(pat.min('head')<.05);
assert.ok(kick.min('toes')<.14 && kick.min('toes')>.04);
assert.ok(kick.max('lift')>.3 && kick.max('planted')-kick.min('planted')<.01);
assert.equal(seq.seq,1);assert.ok(seq.min('left')<.11&&seq.min('nose',1)<.2);
const authored=[
 {who:'player',move:true,approach:'front',distance:48,hold:.5},
 {who:'player',hand:'left',side:'right',target:'shoulder',shape:'01001',path:[[0,3,0],[-3,1,0],[0,3,0]],hold:1.5},
 {who:'self',target:'forehead',shape:'peace'},
 {who:'player',foot:'right',target:'shin'}];
const patched=wireBody(readFileSync(root+'/src/brain/index.js','utf8'),'/src/brain/index.js')
  .replace(/from '(\.[^']+)'/g,(_,p)=>"from '"+pathToFileURL(resolve(root,'src/brain',p)).href+"'");
const {createBrain}=await import('data:text/javascript;base64,'+Buffer.from(patched).toString('base64'));
const input='演示刚才约定的暗号';
const content=JSON.stringify({turn_id:1,intent:'执行动作',utterance:{text:'好，看这里。',body:authored},timeline:[],gaze:[],expression:[]});
globalThis.fetch=async(url,init)=>{
 const prompt=JSON.parse(init.body).messages[0].content;
 assert.match(prompt,/previousReach/);assert.match(prompt,/approach/);
 const chunks=[content.slice(0,-20),content.slice(-20)];
 return new Response(chunks.map(value=>'data: '+JSON.stringify({choices:[{delta:{content:value}}]})+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
};
const brain=createBrain({mode:'llm',persona:{},llmConfig:{endpoint:'http://localhost/test',model:'fixture'}});
let early;
const result=await brain.think(input,{stream:true,bodyContext:hug.context(),onPartial:p=>early=p.body});
assert.deepEqual(early,authored);assert.deepEqual(result.body,early);
const arbitrary=evaluate(input,early);
assert.equal(arbitrary.seq,3);
assert.ok(arbitrary.min('left',1)<.12 && arbitrary.min('toes',3)<.15);
console.log('mixed four-step plan OK');

const extreme=evaluate('摸一下我的头',[{who:'player',target:'head',hand:'right',distance:52,path:[[0,15,0],[0,0,0],[0,12,0]]}]);
assert.ok(extreme.min('head')<.055);
for(const api of [false,true]){
 reset();
 hug.begin('走到我的身后。');
 const arrived=hug.execute(api?[{who:'player',target:'back',move:true,approach:'back'}]:undefined,'嗯。');
 for(let i=0;i<1250&&hug.phase;i++)tick();
 assert.ok(await arrived);
 const dir=npc.scene.position.clone().sub(body.pos).normalize();
 assert.ok(dir.dot(new T.Vector3(body.forward.x,0,body.forward.z))<-.98);
 assert.ok(rig.frame.forward.dot(dir)<-.98);
 assert.ok(nav.distance()>.5&&nav.distance()<.85);
}
console.log('API head reach and both behind moves OK');

reset();
async function sequence(text,execution,bodyPlan){
 const events=[];
 hug.begin('踢我一脚');
 let done=false,peak=0;
 const turn=runSequence({execution,text,body:bodyPlan,valid:true,source:'llm',controller:hug,
   current:()=>true,say:async(s,start)=>{events.push([s,hug.phase]);start?.()}}).then(x=>{done=true;return x});
 for(let i=0;i<1100&&!done;i++){
   await Promise.resolve();tick();
   peak=Math.max(peak,at(npc,'rightFoot').y);
 }
 assert.ok(done);return {outcome:await turn,events,peak};
}
const proposed=[{who:'player',foot:'right',target:'shin'}];
const ask=await sequence('你认真的？你先说个理由我再考虑考虑',{decision:'act',order:'during'},proposed);
assert.ok(!ask.outcome.acted&&ask.outcome.wait&&ask.peak<.1);
const follow=await sequence('准备好。',{decision:'act',order:'split',after:'这样可以吗？',wait:true},proposed);
assert.deepEqual(follow.events,[['准备好。',''],['这样可以吗？','']]);
assert.ok(follow.outcome.wait&&follow.outcome.acted&&follow.peak>.3);
console.log('VRM ask without kick and speech-motion-speech OK');
