import {objectGoal,useObject,sameGoal} from '../src/lounge/objectLife.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {disposition} from '../src/lounge/disposition.js';
import {needs,feed,digest,priority,shareMeal,willingGuest,chooseCook,appetite} from '../src/lounge/life.js';

const actor=(id,style)=>({id,style,mind:disposition(style),life:needs(id)});
const free=()=>false;
const table={id:'desk',name:'边桌',type:'table',possible:[]};
const cup={id:'cup',name:'水杯',use:'drink',type:'cup',servings:1,possible:['pick_up'],support:'desk'};
const box={...cup,id:'box',name:'茶叶盒',type:'box',use:'tidy',hands:1};
const storage={...table,id:'store',receives:'box',possible:['support']};
const seat={name:'椅子',id:'chair',use:'rest',possible:['sit']};
test('需要和性格只对看清的可操作物品排序，空杯、遮挡或忙碌时不启动',()=>{
  const a=actor('lin','直接');
  a.life.thirst=95;
  for(const objects of [[cup],[table],[table,{...cup,servings:0}],[table,cup,{holder:'npc'}]]){
    a.objects=objects;assert.equal(objectGoal(a),null);
  }
  a.objects=[table,cup,seat];
  assert.equal(objectGoal(a).kind,'drink');
  a.mind.energy=.19;assert.equal(objectGoal(a).kind,'rest');
  a.mind.boundary=true;assert.equal(objectGoal(a),null);
  a.mind.boundary=false;a.objects=[table,cup,{...seat,occupied:true}];
  assert.equal(objectGoal(a),null);
});
test('只有能看到专属空位且有余力时主动整理，物品到位后不循环搬动',()=>{
  const a=actor('yu','活泼');
  a.objects=[table,box];assert.equal(objectGoal(a),null);
  a.objects.push(storage);
  const g=objectGoal(a);
  assert.equal(g.to,'store');assert.equal(g.hands,1);
  a.mind.state='shy';assert.equal(objectGoal(a),null);
  a.mind.state='eager';a.objects=[table,box,{...storage,possible:[]}];
  assert(!sameGoal(g,objectGoal(a)));
  a.objects=[table,{...box,support:'store'},storage];assert.equal(objectGoal(a),null);
});
test('模型返回时失去视野不摸取，举杯未入口不解渴，目的地失效不盲放',async()=>{
  const a=actor('lin','直接');a.life.thirst=93;a.objects=[table,cup];
  const g=objectGoal(a);
  let count=0;
  const deps={signal:new AbortController().signal,log(){},refresh(){},pair:{
    handle(){count++;a.objects=[{...cup,holder:'npc',possible:['put_down']}];return {ok:true}}
  }};
  a.objects=[table];assert(!await useObject(a,g,deps));assert.equal(count,0);
  a.objects=[table,cup];assert(!await useObject(a,g,deps));
  assert.equal(count,1);assert.equal(a.life.thirst,93);assert.equal(a.life.sips,0);
});

test('同一灶台一次选一人，交换饥饿值会交换主动做饭的角色',()=>{
  const a=actor('lin','直接'),b=actor('yu','活泼');
  assert.equal(chooseCook([a,b],free),b);
  a.life.hunger=98;
  assert.equal(chooseCook([a,b],free),a);
  assert.equal(chooseCook([a,b],x=>x===a),b);
  a.life.cooldown=30;b.mind.boundary=true;
  assert.equal(chooseCook([a,b],free),null);
  digest(a,31);
  assert.equal(chooseCook([a,b],free),a);
  assert.equal(a.life.hunger,100);
});
test('疲劳、戒备和性格影响做饭与邀请，饱腹后不会再次接餐',()=>{
  const a=actor('lin','慵懒');
  a.life.hunger=73;
  assert.equal(priority(a,false).score,0);
  a.style='直接';
  assert.ok(priority(a,false).score>0);
  a.mind.energy=.15;
  assert.equal(chooseCook([a],free),null);
  assert.equal(shareMeal(a),false);
  a.mind.energy=.8;a.mind.trust=.2;
  assert.equal(shareMeal(a),false);
  a.mind.trust=.7;
  assert.ok(willingGuest(a));
  for(let i=0;i<3;i++)feed(a);
  assert.equal(a.life.hunger,0);
  assert.equal(a.life.bites,3);
  assert.equal(willingGuest(a),false);
  assert.match(appetite(a),/吃饱/);
  assert.equal(a.mind.energy,1);
});
test('只累计当前角色的生活时间，刷新仅恢复个人饥饿和口渴，不恢复任务',()=>{
  const storage=new Map();
  const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  try{
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
    const a=actor('lin','直接'),b=actor('yu','活泼');
    digest(a,30);feed(a);
    assert.equal(a.life.hunger,30);
    assert.equal(b.life.hunger,78);
    assert.deepEqual(needs('lin'),{hunger:30,cooldown:0,goal:'',bites:0,
      thirst:36.2,waterKey:'lounge.needs.v1.lin.room',sips:0,objectDelay:0,restSeat:null,lastUse:null});
    assert.equal(needs('lin',true).thirst,86);
    assert.equal(needs('yu').hunger,78);
    assert.equal(needs('yu').thirst,32);
  }finally{if(previous===undefined)delete globalThis.sessionStorage;else Object.defineProperty(globalThis,'sessionStorage',previous)}
});