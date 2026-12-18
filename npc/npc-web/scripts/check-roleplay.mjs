import assert from 'node:assert/strict';
import {parseRoleplay} from '../src/play/roleplay.js';
import {createGestureInput, PLAYER_ACTIONS} from '../src/play/gestureInput.js';
import {ACTION_CN} from '../src/brain/memory.js';
import {buildUserMessage} from '../src/brain/prompt.js';

let count=0;
function eq(a,b) { assert.deepEqual(a,b); count++; }
const moves = text => parseRoleplay(text).actions.map(a=>a.token);
for (const {token,label} of PLAYER_ACTIONS) eq(moves('（'+label+'）'),[token]);
for (const [word,token] of Object.entries({
  '点了点头':'nod','摇了摇头':'shake','竖起大拇指':'thumbs_up','耸了耸肩':'shrug',
  '举起右手':'raise_hand','摊开双手':'palm_up','把手放在胸口':'hand_chest',
  '身体向前倾':'lean_forward','往后仰':'lean_back','挥了挥手':'wave',
  '低头思考':'look_down','抬起头':'look_up','用左手挥手':'wave_left','向前指':'point_forward',
})) {
  eq(moves('('+word+')'),[token]);
  eq(typeof ACTION_CN[token],'string');
}
eq(moves('（先点头，再摇头）'),['nod','shake']);
eq(moves('我觉得……（低头思考）还是算了吧。(轻轻摇头)'),['look_down','shake']);
eq(parseRoleplay('我觉得……（低头思考）还是算了吧。(轻轻摇头)').text,'我觉得……还是算了吧。');
eq(parseRoleplay('  （点头）  ').text,'');
eq(parseRoleplay('（挥手）！').text,'');
eq(parseRoleplay('我叫阿明').actions,[]);
eq(parseRoleplay('这 句（点头）！').actions[0].offset,3);
for (const invalid of ['（没有点头）','（挥手，飞起来）你好','（跳跃）','（（摇头））','（挥手','好）','（）',
  '（快速慢慢摇头）','（大力轻轻挥手）','（点头）'.repeat(7),'（缓慢挥手）'.repeat(5)]) eq(!!parseRoleplay(invalid).error,true);
const sample=text=>{
  const g=createGestureInput({seed:11});
  const [style]=parseRoleplay('（'+text+'）').actions;
  const start=g.play(style.token,0,style);
  return {dur:start.dur,angle:g.sample(start.dur*0.43).bones.head[0].deg};
};
const slow=sample('缓慢地轻轻点头'),normal=sample('点头'),fast=sample('快速用力点头');
eq(slow.dur>normal.dur && normal.dur>fast.dur,true);
eq(slow.angle<normal.angle && normal.angle<fast.angle,true);
const gesture={reason:'ok',sem:'nod',conf:0.9,seenRatio:1,certainty:'observed',sequence:['nod','shake'],offsets:[0,3]};
const msg=buildUserMessage('好吧。',1,gesture);
eq(msg.includes('开口时')&&msg.includes('句末'),true);
eq(buildUserMessage('好吧。',1,{...gesture,certainty:'glimpsed'}).includes('句末'),false);
console.log(count+' 项通过');
