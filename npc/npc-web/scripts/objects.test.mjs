import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Vector3} from 'three';
import {createWorld,variant,supportPoint} from '../src/lounge/world.js';
import {descriptions,perceivedItems,resolveObject,requestObject} from '../src/lounge/objects.js';
import {readEnvironment} from '../src/perceive/environment.js';
import {grips} from '../src/play/grasp.js';
import {createPair} from '../src/lounge/pair.js';

const load=name=>JSON.parse(readFileSync(new URL('../src/lounge/'+name+'.json',import.meta.url),'utf8'));
const patch=load('workshop');
function make(small=false){
  const spec=variant(load('lounge'),patch);
  spec.objects.push(...patch.extras);
  return createWorld(small?variant(spec,{objects:patch.compact}):spec);
}
const observe=(world,objects,occluded=()=>false)=>perceivedItems(readEnvironment({
  objects,eye:new Vector3(0,1.6,0),forward:new Vector3(0,0,1),occluded
}).objects,world);
const point=new Vector3(0,1,2);
const box={id:'parcel',type:'box',holder:'stand',point,inspect:true};
const table={id:'right',type:'table',holder:'free',point:new Vector3(0,.92,2)};
const chair={id:'east',type:'chair',holder:'free',point};
const resolve=(seen,text)=>resolveObject(seen,requestObject(text));

test('data controls grips, tabletop height, ownership and seat reservation',()=>{
  for(const small of [true,false]){
    const w=make(small),parcel=w.get('parcel'),cup=w.get('cup');
    assert.equal(grips(parcel.prop,'npc').length,small?1:2);
    assert.equal(grips(cup.prop,'npc').length,1);
    assert.equal(cup.prop.scale,small?.82:1.15);
    assert.equal(supportPoint(parcel,w.get('left')).y,.75+parcel.prop.height/2+.009);
    assert(w.reserve('east','yu'));
    assert(!w.reserve('east','lin'));
    assert(!w.reserve('left','lin'));
    assert(w.place('parcel','yu'));
    assert(!w.place('cup','yu'));
    assert(!w.place('parcel','left'));
    assert(!w.place('parcel','west'));
    w.get('right').size=[.08,.08];
    assert(!w.place('parcel','right'));
    assert.equal(w.held('yu'),parcel);
  }
});
test('only individually seen supports and objects can form a job',()=>{
  const w=make();
  const seen=observe(w,[box,table,chair]);
  assert.deepEqual(resolve(seen,'拿起盒子'),{verb:'pick_up',item:'parcel',table:'right'});
  assert.equal(resolve(seen,'拿起杯子'),null);
  assert.equal(resolve(observe(w,[box]),'拿起收纳盒'),null);
  assert.equal(resolve(observe(w,[box,table],(_,p)=>p===point),'拿起盒子'),null);
  assert(!descriptions(observe(w,[box,table],(_,p)=>p===point)).includes('收纳盒'));
  assert.equal(observe(w,[{...box,point:new Vector3(0,1,-2)}]).length,0);
  assert.equal(observe(w,[{...box,holder:'player'}]).length,0);
  assert.deepEqual(observe(w,[{...box,holder:'peer'}])[0].possible,[]);
  assert.deepEqual(observe(w,[{...chair,occupied:true}])[0].possible,[]);
  assert.deepEqual(seen.find(o=>o.id==='right').possible,[]);
});
test('held item needs a visible unambiguous support and blocks a second pickup or sitting',()=>{
  const w=make();
  w.place('parcel','yu');
  const own={...box,holder:'npc'},other={...table,id:'left'};
  const seen=observe(w,[own,table,other,chair,{...box,id:'cup',type:'cup'}]);
  assert.equal(resolve(seen,'拿起陶瓷杯'),null);
  assert.deepEqual(seen.find(v=>v.id==='east').possible,[]);
  assert.deepEqual(resolve(seen,'把盒子放在右桌上'),{verb:'put_down',item:'parcel',table:'right'});
  assert.equal(resolve(seen,'把盒子放到左桌上'),null);
  assert.equal(resolve(observe(w,[own,table,other]),'放下盒子'),null);
  assert.equal(resolve(observe(w,[own]),'放下盒子'),null);
});
test('abort before contact leaves the object on its support',async()=>{
  const world=make();
  const a={id:'yu',rig:{stance:{supported:true},reach:{complete(){}}},vrm:{scene:{position:new Vector3()}}};
  const pair=createPair({actors:[a],world,log(){}});
  const controller=new AbortController();
  const promise=pair.handle(a,resolve(observe(world,[box,table]),'拿起盒子'),controller.signal);
  assert(pair.active);
  controller.abort();
  assert.equal((await promise).ok,false);
  assert.equal(world.get('parcel').holder,'right');
  assert.equal(pair.active,false);
});
