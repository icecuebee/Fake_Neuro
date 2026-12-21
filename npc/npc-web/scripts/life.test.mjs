import test from 'node:test';
import assert from 'node:assert/strict';
import {disposition} from '../src/lounge/disposition.js';
import {needs,feed,digest,priority,shareMeal,willingGuest,chooseCook,appetite} from '../src/lounge/life.js';

const actor=(id,style)=>({id,style,mind:disposition(style),life:needs(id)});
const free=()=>false;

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
test('只累计当前角色的生活时间，刷新仅恢复个人饥饿值',()=>{
  const storage=new Map();
  const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  try{
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
    const a=actor('lin','直接'),b=actor('yu','活泼');
    digest(a,30);feed(a);
    assert.equal(a.life.hunger,30);
    assert.equal(b.life.hunger,78);
    assert.deepEqual(needs('lin'),{hunger:30,cooldown:0,goal:'',bites:0});
    assert.equal(needs('yu').hunger,78);
  }finally{if(previous===undefined)delete globalThis.sessionStorage;else Object.defineProperty(globalThis,'sessionStorage',previous)}
});