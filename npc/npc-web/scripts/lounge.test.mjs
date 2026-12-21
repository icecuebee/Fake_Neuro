import {Vector3} from 'three';
import {findPath} from '../src/lounge/player-route.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createWorld,createNotebook} from '../src/lounge/world.js';

const spec=JSON.parse(readFileSync(new URL('../src/lounge/lounge.json',import.meta.url),'utf8'));
test('exclusive seat ownership and release',()=>{
  const w=createWorld(spec);
  assert.equal(w.reserve('west','lin'),true);
  assert.equal(w.reserve('west','yu'),false);
  assert.equal(w.reserve('east','lin'),false);
  assert.equal(w.release('west','yu'),false);
  assert.equal(w.reserve('light','yu'),false);
  assert.equal(w.release('west','lin'),true);
  assert.equal(w.reserve('west','yu'),true);
});
test('one cup, shared surfaces, no mutation of the preset',()=>{
  const w=createWorld(spec);
  assert.equal(w.place('cup','screen'),false);
  assert.equal(w.place('cup','player_1'),true);
  assert.equal(w.place('cup','right'),true);
  assert.equal(w.get('cup').holder,'right');
  assert.equal(createWorld(spec).get('cup').holder,'left');
  assert.throws(()=>createWorld({...spec,objects:[...spec.objects,spec.actors[0]]}),/重复/);
});
test('swept collision and independent screen switch',()=>{
  const w=createWorld(spec);
  const a={x:-1,z:0},b={x:1,z:0};
  assert(w.blocked(a,b));
  assert(w.switchItem('screen',false));
  assert(!w.blocked(a,b));
  assert(w.blocked(a,{x:4,z:0}));
  assert(w.blocked(a,{x:-1,z:1.6}));
  assert(!w.switchItem('west',false));
  assert(w.get('light').enabled);
});
test('another layout needs no new collision or ownership code',()=>{
  const w=createWorld({bounds:{x:4,z:4},actors:[{id:'third',x:0,z:0}],
    objects:[{id:'bench',type:'glb',actions:['sit'],x:1,z:1,size:[1.5,.5]}]});
  assert(w.reserve('bench','third'));
  assert(w.blocked({x:0,z:0},{x:2,z:2}));
});
test('facts identify observer and source and survive changes out of view',()=>{
  const a=createNotebook(),b=createNotebook();
  a.see('cup','left');
  assert.equal(b.recall('cup'),undefined);
  b.hear('cup','left','lin');
  a.see('cup','right');
  assert.deepEqual(b.recall('cup'),{where:'left',source:'lin'});
  b.see('cup','right');
  assert.deepEqual(b.recall('cup'),{where:'right',source:'self'});
  a.clear();
  assert.equal(b.recall('cup').where,'right');
});

test('partition forces a detour even at shoulder clearance, folding restores direct travel',()=>{
  const w=createWorld(spec),from=new Vector3(-1,0,0),to=new Vector3(1,0,0);
  const clear=(a,b)=>!w.blocked(a,b,.155);
  assert(!clear(from,to));
  assert(!clear(new Vector3(-1,0,-.7),new Vector3(1,0,-.7)));
  const path=findPath(from,to,clear);
  assert(path.length>1);
  assert(path.every((p,i)=>clear(i?path[i-1]:from,p)));
  assert(path.at(-1).equals(to));
  w.switchItem('screen',false);
  assert.deepEqual(findPath(from,to,clear),[to]);
});
test('cup pickup remains accessible from the table edge',()=>{
  const w=createWorld(spec);
  for(const id of ['left','right']){
    const t=w.get(id),p=new Vector3(t.x+.10,0,t.z-.48);
    assert(!w.blocked(p,p,.13));
  }
});

import {sunset,selectSeat} from '../src/lounge/sunset.js';
import {buildSunset} from '../src/lounge/sunset-decor.js';
import {Scene} from 'three';

test('sunset room seats, kitchen clearance and static triangle budget',()=>{
  const w=createWorld(sunset(spec)),scene=new Scene();
  buildSunset(scene,w);
  const seats=[...w.items.values()].filter(o=>o.type==='chair');
  assert.equal(seats.length,7);
  const start=new Vector3(0,0,1.95),clear=(p,q)=>!w.blocked(p,q,.15);
  for(const o of seats){
    const end=new Vector3(o.x-Math.sin(o.yaw)*o.approach,0,o.z-Math.cos(o.yaw)*o.approach);
    assert(findPath(start,end,clear),o.id);
  }
  assert(findPath(start,new Vector3(-3,0,-2.4),clear));
  const yu=w.actors.get('yu'),lin=w.actors.get('lin');
  assert.equal(selectSeat(lin,'去坐单人沙发',w),'solo');
  assert.equal(selectSeat(yu,'坐到吧台中间的椅子上',w),'bar1');
  assert(w.reserve(selectSeat(lin,'坐到三人沙发上',w),lin.id));
  assert(w.reserve(selectSeat(yu,'坐到三人沙发上',w),yu.id));
  assert(scene.userData.roomTriangles<22000);
  console.log('Sunset static triangles',scene.userData.roomTriangles);
});

import {roomTargets} from '../src/lounge/player-navigation.js';
test('player seat and kitchen click destinations remain outside all furniture',()=>{
  const w=createWorld(sunset(spec));
  const targets=roomTargets(w);
  assert.deepEqual(targets.filter(t=>t.seat).map(t=>t.id),['sofa0','bar0','sofa1','bar1','sofa2','bar2','solo']);
  assert.equal(targets.filter(t=>!t.seat).length,6);
  for(const t of targets){
    const start=new Vector3(0,0,1.95);
    const clear=(p,q)=>!w.blocked(p,q,.19);
    assert(findPath(start,t.end,clear),t.id);
    const toward=t.box.getCenter(new Vector3()).sub(t.end).setY(0).normalize();
    if(t.seat&&w.get(t.id).style!=='stool')toward.negate(); // sit facing away from the backrest
    assert(toward.dot(new Vector3(Math.sin(t.yaw),0,Math.cos(t.yaw)))>.99,t.id);
  }
  assert(w.reserve('sofa1','player_1'));
  assert(!w.reserve('sofa1','yu'));
  assert(w.release('sofa1','player_1'));
  assert(w.reserve('sofa1','yu'));
});
