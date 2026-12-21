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
function room(tools=false){
  const patch=load('workshop'),base=variant(load('lounge'),patch);
  base.objects.push(...patch.extras);
  const spec=variant(base,{objects:patch.tasks});
  spec.objects.push(...patch.contents);
  if(tools)spec.objects.push(...patch.equipment);
  const w=createWorld(tools?variant(spec,{objects:patch.tools}):spec);
  const props=['right','storage','parcel','orb','left','cup','fountain',...(tools?patch.equipment.map(o=>o.id):[])].map(w.get);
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

test('a latched container needs a compatible visible tool; defects are not clairvoyant',()=>{
  const {w,view}=room(true),g=goal(view(),0);
  const before=view();
  assert.equal(g.kind,'inspect');
  assert(!w.place('parcel','yu'));
  assert(!view().some(o=>o.id==='orb'));
  assert.deepEqual(view().find(o=>o.id==='parcel').possible,[]);
  w.get('amber').fault=true;
  w.get('fountain').fault=true;
  assert.deepEqual(view(),before);
  assert.equal(compose(view().reverse(),g,{})[0].item,'amber');
  assert.equal(compose(view(['nearStand']),g,{})[0].item,'violet');
  assert.equal(goal(view(['violet','amber']),0),null);
  w.get('violet').toolFor='other';
  assert.equal(compose(view(['amber']),g,{}),null);
  assert.equal(compose(view(),g,{tried:new Set(['amber'])}),null);
});
test('a tool must be held, tried and returned before opening',()=>{
  const {w,view}=room(true),g=goal(view(),0),mem={tool:'amber',home:'nearStand'};
  assert(w.place('amber','yu'));
  assert.deepEqual(verbs(view(),g,mem),['release']);
  assert.deepEqual(verbs(view(['parcel']),g,mem),['put_down']);
  assert(!compose(view(['parcel','nearStand','farStand','left']),g,mem));
  w.get('parcel').latched=false;
  assert.deepEqual(verbs(view(),g,mem),['put_down']);
  assert(w.place('amber','nearStand'));
  assert.deepEqual(verbs(view(),g,mem),['open']);
});
test('only confirmed equipment failures replan; no retry on abort or interference',async()=>{
  for(const cause of ['fault','abort','interference','hidden']){
    const {w,view}=room(true),ac=new AbortController(),jobs=[];
    const a={name:'测试',life:{},mind:{},objects:view()};
    const g=goal(view());
    const ok=await pursue(a,g,{signal:ac.signal,log(){},refresh(){
      a.objects=view(cause==='hidden'&&jobs.length>=2?['reserve']:[]);
    },pair:{async handle(actor,job){
      jobs.push(job.verb+'-'+job.table);
      if(job.verb==='pick_up')return {ok:w.place(job.item,'yu')};
      if(job.verb==='put_down')return {ok:w.place(job.item,job.table)};
      if(job.verb==='look')return {ok:true};
      if(job.table==='fountain'){
        if(cause==='abort')ac.abort();
        w.get('fountain').failed=true;
        return {ok:false,contact:true,blocked:'未出水',recoverable:cause!=='interference'};
      }
      return {ok:false};
    }}});
    assert(!ok);
    assert.equal(jobs.filter(v=>v==='refill-fountain').length,1);
    assert.equal(jobs.includes('refill-reserve'),cause==='fault');
    if(cause==='hidden')assert.equal(w.get('cup').holder,'left');
    assert.equal(w.get('cup').servings,0);
  }
});

test('when a backup only comes into view during a search, replan from this observation',()=>{
  const {w,view}=room(true),g=goal(view()),memory={tried:new Set(['fountain'])};
  assert(w.place('cup','yu'));
  w.get('fountain').failed=true;
  assert.deepEqual(verbs(view(['reserve']),g,memory),['look']);
  memory.looked=true;
  assert.equal(compose(view(),g,memory)[0].table,'reserve');
  w.get('reserve').failed=true;
  assert.deepEqual(verbs(view(),g,memory),['put_down']);
  assert.equal(compose(view(['left','storage','right','nearStand','farStand']),g,memory),null);
});
