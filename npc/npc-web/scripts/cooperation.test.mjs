import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createWorld} from '../src/lounge/world.js';
import {workshopScene} from '../src/lounge/workshop.js';
import {objectGoal} from '../src/lounge/objectLife.js';
import {cooperate,offerFor} from '../src/lounge/cooperation.js';
import {compose} from '../src/lounge/skillPlan.js';

const load=name=>JSON.parse(readFileSync(new URL('../src/lounge/'+name+'.json',import.meta.url),'utf8'));
test('kits stay independent and every loan references a real matching stand',()=>{
  const patch=load('workshop'),room=load('lounge');
  for(const kit of ['loan','large','tasks','tools','garden','small','loan']){
    const world=createWorld(workshopScene(room,patch,kit));
    if(kit==='loan')assert.equal(world.get(world.get('amber').holder).type,'table');
    assert.equal(world.items.has('relay'),['loan','garden'].includes(kit));
    assert.equal(world.items.has('planter'),kit==='garden');
  }
});

const table=(id,relay=false)=>({id,type:'table',relay,possible:['support']});
const cup=()=>({id:'cup',support:'desk',type:'cup',servings:1,capacity:3,refillable:true,
  possible:['pick_up'],skills:['pick_up','pour','put_down']});
function fixture(){
  const resident=(id,...objects)=>({id,name:id,mind:{energy:.7,trust:.6},life:{thirst:5},objects:[table('relay',true),...objects]});
  const a=resident('A',{type:'planter',id:'hidden-plant',dry:true,possible:['water']});
  const b=resident('B',table('desk'),cup());
  const ctrl=new AbortController(),report={status:'pending',decisions:[],legs:[]},moves=[];
  const io={pause:async()=>{},actors:[a,b],signal:ctrl.signal,log(){},refresh(){},speak:async()=>new Set(['A','B']),
    decide:async(who,signal,text,prompt)=>{
      assert(!prompt.includes('hidden-plant')&&!prompt.includes('desk'));
      return {text,decision:'act'};
    },pair:{handle:async(who,job)=>{
      moves.push(job.verb);
      const item=who.objects.find(o=>o.id===job.item);
      if(job.verb==='pick_up'){item.holder='npc';item.support=null}
      if(job.verb==='put_down'){item.holder='stand';item.support=job.table}
      return {ok:true};
    }}};
  return {a,b,io,ctrl,report,moves,start:()=>cooperate(a,objectGoal(a),report,io)};
}

test('only ask when blocked, with a visible shared surface, no automatic borrowing from it',()=>{
  const {a,b}=fixture();
  assert.equal(objectGoal(a).kind,'help');
  a.objects.push(...b.objects.slice(1));
  assert.equal(objectGoal(a).kind,'irrigate');
  a.objects.at(-1).support='relay';
  a.objects[0].possible=[];
  assert.equal(objectGoal(a),null);
  a.objects[1].dry=false;
  a.objects[0].possible=['support'];
  assert.equal(objectGoal(a),null);
});
test('empty cup needs a seen water source and the same object must be used',()=>{
  const {b}=fixture(),v=b.objects,c=v[2];
  c.servings=0;
  assert.equal(offerFor(b,'water'),null);
  v.push({id:'tap',possible:['refill']});
  const loan=offerFor(b,'water');
  c.holder='npc';c.support=null;
  assert.deepEqual(compose(v,loan,{}),[{verb:'refill',item:'cup',table:'tap'}]);
  c.servings=3;
  assert.equal(compose(v,loan,{})[0].table,'relay');
  assert.equal(compose(v.slice(0,2),loan,{}),null);
});
for(const reason of ['no listener','tired','distrust','lost sight','denied','question','contradiction','unclear','network','no confirmation','cancel','desk busy']){
  test(reason+' stops both actors before any physical action',async()=>{
    const f=fixture(),{b,io,ctrl,report,moves}=f;
    if(reason==='no listener')io.speak=async()=>new Set(['A']);
    if(reason==='tired')b.mind.energy=.1;
    if(reason==='distrust')b.mind.trust=.1;
    if(reason==='lost sight')b.objects.pop();
    if(reason==='desk busy')b.objects[0].possible=[];
    const decide=io.decide;
    io.decide=async(...args)=>{
      if(args[0]===b){
        if(reason==='denied')return {decision:'decline',text:'我现在想休息。'};
        if(reason==='question')return {decision:'ask',text:'什么桌子？'};
        if(reason==='contradiction')return {decision:'act',text:'我不借，你自己去共用桌拿。'};
        if(reason==='unclear')return {decision:'act',text:'天气很好。'};
        if(reason==='network')return {decision:'act',text:'放共用桌。',failure:'timeout'};
        if(reason==='cancel')ctrl.abort();
      }
      if(report.decisions.length===2&&reason==='no confirmation')return {decision:'decline',text:'先不用了。'};
      return decide(...args);
    };
    assert.equal(await f.start(),false);
    assert.equal(report.status,'paused');
    assert.deepEqual(moves,[]);
    assert(!b.task);
    if(reason==='no listener')assert.equal(report.decisions.length,1);
  });
}
test('an interrupted magnetic loan cannot silently turn into a solo task',()=>{
  const {a}=fixture();
  const box={id:'box',container:true,support:'right',latched:true,requires:'magnetic',possible:[]};
  const tool={id:'magnet',toolFor:'magnetic',skills:['release'],possible:['pick_up'],support:'relay'};
  a.objects=[{...table('relay',true),possible:[]},table('right'),{...table('display'),receives:'ball'},box,tool];
  assert.equal(objectGoal(a),null);
  const g={kind:'inspect',item:'box',from:'right',to:'display'};
  assert.equal(compose(a.objects,g,{}),null);
  assert.equal(compose(a.objects,{...g,borrowed:tool.id},{})[0].item,tool.id);
});
test('delivery receipt never replaces the second resident actually seeing the loan',async()=>{
  const f=fixture();
  assert.equal(await f.start(),false);
  assert.deepEqual(f.moves,['pick_up','put_down']);
  assert.equal(f.report.legs.length,1);
  assert(!f.b.handlingObjects);
});
