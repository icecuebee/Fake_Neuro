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
