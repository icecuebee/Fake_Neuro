import test from 'node:test';
import {Quaternion} from 'three';
import {connectPose,restoreLive,applyLive,live,takeSample} from '../src/link/live.js';
import assert from 'node:assert/strict';
import { createInbox, toPlayerLine } from '../src/link/inbox.js';

const event = (id, session = 'a') => ({
  version:1, session, id, kind:'text', utterance:'你好（递杯）', actions:['右手挥手','微笑'],
  text:'不要使用场景描述', analysis:{ interpretation:'不要使用推测' },
});
const batch = (latest, ids = [], session = 'a', oldest = 1) => ({
  version:1, session, latest, oldest, events:ids.map(id => event(id, session)),
});

test('原话不解析为操作，标签仅驱动玩家，未支持的动作不猜测', () => {
  const input = toPlayerLine(event(1));
  assert.equal(input.text, '你好（递杯）');
  assert.deepEqual(input.actions.map(a => a.token), ['wave']);
  assert.equal(input.cupAction, undefined);
  assert.doesNotMatch(JSON.stringify(input), /不要使用/);
  const motion = toPlayerLine({...event(1), kind:'motion', actions:['双手比心']});
  assert.equal(motion.text, '');
  assert.equal(motion.actions[0].token, 'hands_clasp');
  assert.equal(toPlayerLine({...event(1), kind:'motion', actions:['微笑']}), null);
  assert.equal(toPlayerLine({...event(1), kind:'voice', utterance:'再见'}).text, '再见');
  assert.equal(toPlayerLine({...event(1), version:2}), null);
});

test('首次跳过缓存，重复拉取与旧会话事件不重复入队', () => {
  const box = createInbox();
  assert.equal(box.path,'/health');
  box.ingest(batch(3,[1,2,3]));
  assert.equal(box.pending,0);
  assert.equal(box.path,'/events?after=3');
  const next = batch(5,[1,3,4,4,5]);
  next.events.unshift(event(5,'b'));
  box.ingest(next);
  box.ingest(next);
  assert.equal(box.take().id,4);
  assert.equal(box.take().id,5);
  assert.equal(box.pending,0);
  assert.throws(()=>box.ingest({version:2}));
  assert.equal(box.path,'/events?after=5');
});

test('换会话清除旧排队，按零重读，可重用事件编号', () => {
  const box = createInbox();
  box.ingest(batch(0));
  box.ingest(batch(3,[1,2,3]));
  assert.equal(box.take().id,1);
  box.ingest(batch(1,[],'b'));
  assert.equal(box.pending,0);
  assert.equal(box.skipped,2);
  assert.equal(box.path,'/events?after=0');
  box.ingest(batch(1,[1],'b'));
  assert.equal(box.take().id,1);
  assert.equal(box.pending,0);
});

test('缓存缺口、未知事件与队列容量', () => {
  const box = createInbox();
  box.ingest(batch(1));
  box.ingest(batch(5,[],'a',6));
  assert.equal(box.missed,4);
  const many = batch(25,Array.from({length:20},(_,i)=>6+i),'a',6);
  many.events[0].kind='future';
  box.ingest(many);
  assert.equal(box.skipped,1);
  assert.equal(box.pending,16);
  assert.equal(box.path,'/events?after=22');
  const ids=[];
  while (box.pending) ids.push(box.take().id);
  box.ingest(many);
  while (box.pending) ids.push(box.take().id);
  assert.deepEqual(ids, Array.from({length:19},(_,i)=>i+7));
});

test('real HTTP forwarding preserves voice and motion round tickets, excludes recordings',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {playerLink}=await import('./link-server.mjs');
  const serve=async handler=>{
    const s=createServer(handler);
    s.listen(0,'127.0.0.1');await once(s,'listening');
    t.after(()=>s.close());
    return s.address().port;
  };
  const upstream=await serve((req,res)=>{
    const events=[1,2].map(id=>({...event(id),oneShot:true,kind:id===1?'voice':'motion',
      utterance:id===1?'你好':'',actions:['鼓腮'],
      analysis:{interpretation:'可能在开玩笑',timeline:['private']}}));
    res.end(JSON.stringify({version:1,session:'a',latest:2,oldest:1,events}));
  });
  let route;
  playerLink({port:upstream}).configureServer({middlewares:{use(_,handler){route=handler}}});
  const proxy=await serve(route);
  const inbox=createInbox();
  inbox.ingest({version:1,session:'a',oldest:1,latest:0});
  const response=await fetch('http://127.0.0.1:'+proxy+'/events?after=0',
    {headers:{'sec-fetch-site':'same-origin','x-npc-link':'v1'}});
  assert.equal(response.status,200);
  const batch=await response.json();
  assert.equal(batch.events[0].analysis,undefined);
  inbox.ingest(batch);
  assert.equal(inbox.take().line.ticket,'a/1');
  assert.equal(inbox.take().line.ticket,'a/2');
  assert.equal(inbox.pending,0);
});

import { linkedInput, sampleVision } from '../src/link/vision.js';

test('视野外、遮挡、余光和模型隐藏都不能泄露动作或表情，仍能听见原话', () => {
  for (const visibility of ['out_of_fov','occluded','partial','peripheral','clear']) {
    const sample = () => sampleVision({
      entry:{visibility,seen:true}, rendered:visibility !== 'clear',
      recognize:assert.fail, expression:assert.fail,
    });
    const external = {text:'',actions:[],visualTurn:true,observation:'挥手。推测：打招呼'};
    assert.equal(linkedInput(external,true,sample),null);
    const spoken = linkedInput({...external,text:'你好',ticket:'a/1'},true,sample);
    assert.equal(spoken.text,'你好');
    assert.equal(spoken.vision,null);
    assert.doesNotMatch(JSON.stringify(spoken),/挥手|打招呼/);
  }
});

test('只采信可见模型的清晰动作，未知动作、跟踪过期与外部推测不补全', () => {
  const entry = {seen:true,visibility:'clear',visibleBones:['head']};
  const line = {text:'',actions:[],visualTurn:true,observation:'挥手'};
  const measured = {reason:'ok',certainty:'observed',sequence:['nod']};
  const read = (gesture,smile = 0) => () => sampleVision({
    entry, rendered:true, recognize:()=>gesture, expression:key=>key==='happy'?smile:0,
  });
  assert.equal(linkedInput(line,false,assert.fail),null);
  assert.equal(linkedInput(line,true,read({...measured,certainty:'glimpsed'})),null);
  const input = linkedInput(line,true,read(measured,.8));
  assert.deepEqual(input.vision.gesture.sequence,['nod']);
  assert.equal(input.vision.face,'露出笑容');
  entry.visibleBones = ['leftHand'];
  assert.equal(linkedInput(line,true,read(null,.9)),null);
  assert.doesNotMatch(JSON.stringify(input),/挥手/);
});

test('单轮语音只保留文字和确认标记，动作供离线模型播放，实时跟踪不重复播放', () => {
  const box=createInbox();
  box.ingest(batch(0));
  const data=batch(1,[1]);
  Object.assign(data.events[0],{kind:'voice',oneShot:true});
  box.ingest(data);
  const {line}=box.take();
  assert.equal(line.ticket,'a/1');
  assert.equal(line.actions[0].token,'wave');
  assert.doesNotMatch(JSON.stringify(line),/不要使用|微笑|推测/);
  assert.equal(linkedInput(line,true,()=>null).actions.length,0);
});

test('举手断帧、错帧和恢复，保留手动与抓握优先级',t=>{
  let time=1000,receive;
  t.mock.method(Date,'now',()=>time);
  t.mock.method(globalThis,'setInterval',()=>0);
  globalThis.parent={postMessage(){}};
  globalThis.window={addEventListener:(type,handler)=>{if(type==='message')receive=handler;}};
  t.after(()=>{delete globalThis.window;delete globalThis.parent;});
  connectPose();
  const node={quaternion:new Quaternion()};
  const vrm={humanoid:{getNormalizedBoneNode:n=>n==='rightUpperArm'?node:null}};
  const send=(dt,angle)=>{
    time+=dt;
    const bones=angle==null?{}:{leftUpperArm:[0,0,Math.sin(angle/2),Math.cos(angle/2)]};
    receive({source:parent,origin:'http://127.0.0.1:4180',data:{type:'vrm-pose',at:time,bones,face:{}}});
  };
  const draw=(grip=false,manual=false)=>{
    restoreLive(vrm);
    applyLive(vrm,grip,manual);
    return node.quaternion.angleTo(new Quaternion());
  };
  send(0,1.6);
  assert(takeSample());
  assert.equal(draw(true),0);
  assert(Math.abs(draw()-1.6)<1e-6);
  time+=530;
  assert(!live()&&!takeSample());
  assert(Math.abs(draw()-1.6)<1e-6);
  assert.equal(draw(false,true),0);
  send(10,1.6);
  for(let i=0;i<20;i++){
    send(25,i%2?1.6:0);
    assert(Math.abs(draw()-1.6)<1e-6);
  }
  send(25,null);
  assert(Math.abs(draw()-1.6)<1e-6);
  for(let i=0;i<18;i++)send(25,0);
  assert(draw()<.01);
  send(500,1.6);
  time+=900;
  assert(Math.abs(draw()-.8)<1e-6);
  time+=160;
  assert.equal(draw(),0);
});
