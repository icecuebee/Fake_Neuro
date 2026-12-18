import assert from 'node:assert/strict';
import {Vector3} from 'three';
import {parseRoleplay} from '../src/play/roleplay.js';
import {createGestureInput} from '../src/play/gestureInput.js';
import {createPlayerCup} from '../src/interaction/playerCup.js';
import {createSceneReader} from '../src/perceive/environment.js';
let count=0;
const eq=(v,w)=>{assert.deepEqual(v,w);count++;};
for(const text of ['递水','递杯','递出杯子','把水递出去','将水杯递给你','伸手递出水杯']){
  const r=parseRoleplay('（'+text+'）给你。');
  eq(r.text,'给你。');eq(r.actions[0].offer,true);eq(r.actions[0].sustain,true);
}
for(const [text,action] of [['收回手','cancel'],['撤回','cancel'],['放下杯子','place'],['放到台座','place'],
  ['把杯子放在台子上','place'],['取回水杯','take'],['拿起杯子','take']]){
  const r=parseRoleplay('好的（'+text+'）');
  eq(r.cupAction,action);eq(r.text,'好的');
}
for(const t of ['（不递杯）','（没有放下杯子）','（取回杯子）（挥手）','（放下杯子）再（拿起杯子）'])eq(!!parseRoleplay(t).error,true);
const input=createGestureInput({seed:23});
input.play('reach_out',0,{sustain:true,offer:true});
const mid=input.sample(0.8).bones;
eq(input.sample(1.33).bones,mid);
input.advance(1.4,()=>{});
eq(input.playing,null);eq(input.held.bones,mid);eq(input.held.offer,true);
input.advance(55,()=>assert.fail('保持时不伪造新的运动序列'));
eq(input.held.bones,mid);
input.play('nod',56);
eq(input.sample(56.4).bones.rightUpperArm,mid.rightUpperArm);
input.advance(58,()=>{});
eq(input.held.bones,mid);
input.play('wave',59);
eq(input.held,null);
input.stop();
input.play('reach_out',60);input.sample(62);
eq(input.held,null);
input.play('reach_out',64,{sustain:true});input.release();eq(input.playing,null);
input.play('reach_out',66,{sustain:true});input.sample(68);input.release();eq(input.held,null);

let point=new Vector3(0,1,1),id='cup-1',hidden=false;
const actor={arms:{right:{length:0.5,shoulder:{x:-0.12},palm:0.08}},
  vrm:{humanoid:{getRawBoneNode:()=>({getWorldPosition:v=>v.set(0,1,1.45)})}},
  readPalm:()=>({point,source:'measured',normal:new Vector3(1,0,0)}),
  getHeadGaze:(eye,f)=>{eye.set(0,1.35,0);f.set(0,0,1);}};
const avatar={visible:true,rig:actor};
const reader=createSceneReader({rig:actor,playerAvatar:avatar,occluder:{query:()=>hidden},
  objects:()=>[{id,type:'cup',point,holder:'player'}]});
const entry={visibility:'clear',seen:true,visibleBones:['rightHand','rightUpperArm']};
const g={certainty:'observed',sequence:['reach_out'],segments:[{sem:'reach_out',conf:0.94}]};
const remember=()=>reader.rememberReach(g,{objects:[{id,type:'cup',holder:'player'}],hand:{toward:0.92}});
const see=()=>reader.continuing(entry);
remember();eq(see(),null);eq(see(),null);eq(see().gesture.continuing,true);
hidden=true;eq(see(),null);hidden=false;eq(see(),null);
remember();see();see();id='cup-2';eq(see(),null);
remember();see();see();point=new Vector3(0,0.6,1.45);eq(see(),null);
remember();eq(reader.continuing(null),null);eq(see(),null);

const body={pos:{x:0,z:1.55},forward:{z:-1},speed:0};
const ctrl=createPlayerCup({avatar,body,input,lab:{},control:{},blocked:()=>hidden,
  scene:{binding:()=>({standPoint:new Vector3(0.21,1,0.68),prop:{type:'cup',width:0.1,depth:0.1,scale:1,handleX:0.09,hands:1,side:'right'},revealStand(){}})}});
hidden=true;eq((await ctrl.start('place')).ok,false);
hidden=false;
const job=ctrl.start('place');
eq(ctrl.active,true);eq((await ctrl.start('take')).ok,false);
body.movingByKey=true;ctrl.before(0.05);
eq((await job).ok,false);eq(ctrl.active,false);
body.movingByKey=false;
// 台座控制器只处理取放。递出由手势层保持，不能让玩家自动走过去。
const next=ctrl.start('place');eq(ctrl.active,true);
ctrl.cancel();eq((await next).ok,false);eq(ctrl.active,false);
eq((await ctrl.start('offer')).ok,false);
const origin={...body.pos};
input.play('reach_out',70,{sustain:true,offer:true});
input.advance(72,()=>{});
eq(input.held?.offer,true);
eq(body.pos,origin);eq(ctrl.active,false);
ctrl.cancel();eq(input.held,null);
console.log(count+' 项通过');
