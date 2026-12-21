import test from 'node:test';
import assert from 'node:assert/strict';
import {planMeal,cookingRequest} from '../src/lounge/cooking.js';

test('装盘后才上桌，锅回到灶台，已装盘时不重复做菜',()=>{
  assert.deepEqual(planMeal({pan:'stove'}).map(s=>s.name),
    ['go-stove','take-stove','cook','drawer','pour','go-bar','serve','invite']);
  assert.deepEqual(planMeal({pan:'missing'}),[]);
  assert.deepEqual(planMeal({pan:'stove',plate:'hand',plated:true,ready:true,at:'bar'}).map(s=>s.name),['serve','invite']);
});
test('做菜指令与停止、追问区分',()=>{
  for(const t of ['去厨房做点菜','炒个菜','做份晚饭','准备午餐'])assert.ok(cookingRequest(t));
  for(const t of ['不要做菜','你会不会做饭','做好了吗','去厨房'])assert.ok(!cookingRequest(t));
});

import * as T from 'three';
import {portions} from '../src/lounge/tableware.js';
import {poseHandoff} from '../src/lounge/temperament.js';

test('盘中数量决定进食，取消归还尚未入口的菜块，空盘不再计数',()=>{
  const food=new T.Group(),spoon=new T.Group();
  for(let i=0;i<12;i++)food.add(new T.Group());
  const meal=portions(food,spoon);
  meal.scoop();meal.scoop();
  assert.deepEqual([meal.left,meal.held],[7,5]);
  meal.cancel();
  assert.deepEqual([meal.left,meal.held,meal.bites],[12,0,0]);
  for(const count of [7,2,0]){
    meal.scoop();meal.swallow();
    assert.equal(meal.left,count);
    assert.equal(spoon.children.length,0);
  }
  meal.scoop();meal.swallow();
  assert.equal(meal.bites,3);
  meal.reset();
  assert.equal(meal.left,12);
});

test('待机转任务时以显示姿势起步，恢复目标骨骼，切回手机时也不跳帧',()=>{
  const arm=new T.Group(),hips=new T.Group();
  const mix=poseHandoff({getNormalizedBoneNode:n=>({rightUpperArm:arm,hips})[n],update(){}});
  arm.rotation.x=1.5;hips.position.x=.07;
  mix.finish(.016,'idle');
  arm.rotation.x=0;hips.position.x=0;
  mix.finish(.016,'task');
  assert.ok(arm.rotation.x>1.47&&hips.position.x>.068);
  mix.restore();
  assert.equal(hips.position.x,0);
  assert.ok(Math.abs(arm.rotation.x)<1e-6);
  mix.finish(.21,'task');
  const middle=arm.rotation.x;
  assert.ok(middle>.6&&middle<.9);
  mix.restore();arm.rotation.x=-.5;mix.finish(.016,'phone');
  assert.ok(Math.abs(arm.rotation.x-middle)<.02);
  for(let i=0;i<32;i++){mix.restore();mix.finish(.016,'phone')}
  assert.ok(!mix.active&&Math.abs(arm.rotation.x+.5)<.001);
});
