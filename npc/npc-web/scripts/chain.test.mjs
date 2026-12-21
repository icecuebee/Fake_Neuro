import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Group,Vector3} from 'three';
import {createWorld,variant} from '../src/lounge/world.js';
import {senseTargets,perceivedItems,descriptions,resolveObject,requestObject} from '../src/lounge/objects.js';
import {readEnvironment} from '../src/perceive/environment.js';
import {compose,pursue} from '../src/lounge/skillPlan.js';
import {objectGoal} from '../src/lounge/objectLife.js';

const load=name=>JSON.parse(readFileSync(new URL('../src/lounge/'+name+'.json',import.meta.url),'utf8'));
function room(){
  const patch=load('workshop'),base=variant(load('lounge'),patch);
  base.objects.push(...patch.extras);
  const spec=variant(base,{objects:patch.tasks});
  spec.objects.push(...patch.contents);
  const w=createWorld(spec);
  const props=['right','storage','parcel','orb','left','cup','fountain'].map(w.get);
  const nodes=new Map(props.map(o=>{
    const node=new Group();
    node.position.set(0,1,2);
    if(o.type==='dispenser'){const spout=new Group();spout.name='spout';node.add(spout)}
    return [o.id,node];
  }));
  function view(hidden=[]){
    const raw=senseTargets(props,nodes,w,{id:'yu'},{id:'player_1'});
    const objects=raw.filter(o=>!hidden.includes(o.id)).map(o=>({...o,point:new Vector3(0,1,2)}));
    return perceivedItems(readEnvironment({objects,eye:new Vector3(0,1.6,0),forward:new Vector3(0,0,1),
      occluded:()=>false}).objects,w);
  }
  return {w,view};
}
const goal=(objects,thirst=80)=>objectGoal({objects,mind:{energy:.8,trust:.7},life:{thirst}});
const verbs=(objects,g,m={})=>compose(objects,g,m)?.map(x=>x.verb);
test('water level, observed supply and skills change the plan',()=>{
  const {w,view}=room(),g=goal(view());
  assert.equal(g.kind,'drink');
  assert.deepEqual(verbs(view(),g),['pick_up','sip','refill','put_down']);
  w.get('cup').servings=0;
  assert.deepEqual(verbs(view(),g),['pick_up','refill','sip','put_down']);
  assert.deepEqual(verbs(view(['fountain']),g),['look']);
  w.get('fountain').stock=0;
  assert.equal(compose(view(),g,{looked:true}),null);
  w.get('fountain').stock=3;
  w.get('cup').skills=['pick_up','put_down'];
  assert.equal(compose(view(),g,{}),null);
  assert.equal(goal(view(['cup','parcel'])),null);
});
test('opening is an observation step, not advance knowledge of a hidden ball',()=>{
  const {w,view}=room(),g=goal(view(),0),box=w.get('parcel');
  assert.equal(g.kind,'inspect');
  assert(!descriptions(view()).includes('小球'));
  assert(!w.place('orb','yu'));
  assert.deepEqual(verbs(view(),g),['open']);
  box.lid=.8;
  assert(!view().some(o=>o.id==='orb'));
  box.lid=1;
  assert(!view(['parcel']).some(o=>o.id==='orb'));
  assert.equal(compose(view(['orb']),g,{}),null);
  assert.deepEqual(verbs(view(),g),['pick_up','put_down']);
  assert.equal(resolveObject(view(),requestObject('拿起橙色小球')).table,'parcel');
  assert(w.place('orb','yu'));
  assert.equal(compose(view(['storage']),g,{payload:'orb'}),null);
  assert(!w.place('cup','parcel'));
  assert(w.place('orb','storage'));
  const back=goal(view(),0);
  assert.equal(back.kind,'store');
  assert.deepEqual(verbs(view(),back),['pick_up','put_down','close']);
  assert(w.place('orb','yu'));
  assert.equal(resolveObject(view(),requestObject('把橙色小球放回收纳盒上')).table,'parcel');
  assert(w.place('orb','parcel'));
  assert.deepEqual(verbs(view(),back,{payload:'orb'}),['close']);
  box.lid=0;
  assert(!view().some(o=>o.id==='orb'));
});
test('recheck after opening, never take an unseen object or continue after cancellation',async()=>{
  for(const stop of [false,true]){
    const {w,view}=room(),ac=new AbortController(),jobs=[];
    const a={name:'测试',life:{},mind:{},objects:view()};
    const ok=await pursue(a,goal(a.objects,0),{signal:ac.signal,log(){},refresh(){a.objects=view(['orb'])},
      pair:{async handle(actor,job){
        jobs.push(job.verb);w.get('parcel').lid=1;
        if(stop)ac.abort();
        return {ok:true};
      }}});
    assert(!ok);
    assert.deepEqual(jobs,['open']);
    assert.equal(w.get('orb').holder,'parcel');
  }
});
