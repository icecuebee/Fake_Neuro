import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bookmark,canResume,soloPlan,reconsider} from '../src/lounge/resume.js';
import {compose,pursue} from '../src/lounge/skillPlan.js';
import {cooperate} from '../src/lounge/cooperation.js';
import {invitationReply} from '../src/lounge/social.js';
import {createInbox} from '../src/link/inbox.js';

test('waiting for pickup after returning an item is distinct from conditional consent',()=>{
  const reply=(text,decision='act',wait=false)=>invitationReply({source:'llm',validation:{ok:true},
    execution:{decision,wait},plan:{utterance:{text}}},{handoff:true}).decision;
  const text='行，水我来浇，用完就放回共用桌，等你来收。';
  assert.equal(reply(text),'act');
  assert.equal(reply(text,'decline'),'decline');
  assert.equal(reply(text,'act',true),'decline');
  assert.equal(reply('我等你来收再浇。'),'decline');
  assert.equal(reply('我不想浇，放回共用桌，等你来收。'),'decline');
});
const desk=id=>({id,type:'table',relay:id==='relay',name:id,possible:['support']});
const cup=()=>({id:'cup',name:'杯子',type:'cup',holder:'npc',use:'drink',skills:['sip','pour','put_down'],
  possible:['put_down'],capacity:3,servings:2,refillable:true});
const person=(id,...objects)=>({id,name:id,objects,mind:{trust:.65,energy:.8,rest:0},life:{thirst:85}});
const drink={kind:'drink',item:'cup',from:'left',to:'left'};

test('interruption before a sip can finish it, after a sip only the return is left',()=>{
  const a=person('a',cup(),desk('left')),book=bookmark(a,drink);
  assert.equal(soloPlan(a,book).proposal,'喝水');
  book.drank=true;
  assert.equal(soloPlan(a,book).goal.kind,'transport');
  a.objects[1].possible=[];a.objects.push(desk('relay'),desk('spare'));
  assert.equal(soloPlan(a,book).goal.to,'spare');
  a.objects.shift();
  assert.equal(soloPlan(a,book),null);
});
test('an already consumed last sip may refill but not repeat the sip',()=>{
  const v=[{...cup(),servings:0},desk('left'),{id:'tap',possible:['refill']}];
  const plan=compose(v,drink,{drank:true});
  assert.deepEqual(plan.map(x=>x.verb),['refill','put_down']);
});
test('a pour committed during cancellation must not be repeated',async()=>{
  const plant={id:'plant',type:'planter',dry:true,possible:['water']};
  const a=person('a',cup(),desk('relay'),plant);
  const g={kind:'irrigate',item:'cup',plant:'plant',from:'relay',to:'relay'};
  const book=bookmark(a,g),ctrl=new AbortController();
  const pair={handle:async(who,job)=>{
    assert.equal(job.verb,'pour');
    ctrl.abort();return {ok:false,contact:true,watered:true};
  }};
  assert(!await pursue(a,g,{book,pair,signal:ctrl.signal,refresh(){},log(){}}));
  assert.equal(compose(a.objects,g,book.skill)[0].verb,'put_down');
});
test('a stored payload is not taken back out when the lid still needs closing',()=>{
  const box={id:'box',support:'left',opened:true,possible:['close']};
  const g={kind:'store',item:'box',from:'left',to:'right'};
  assert.equal(compose([box],g,{placed:true})[0].verb,'close');
  box.opened=false;box.closed=true;
  assert.deepEqual(compose([box],g,{placed:true}),[]);
});
test('a queued utterance can interrupt but camera action labels alone cannot',()=>{
  const inbox=createInbox(),batch={version:1,session:'s',oldest:1,latest:0};
  const e={session:'s',version:1,actions:['挥手'],kind:'motion',utterance:'',id:1};
  inbox.ingest(batch);
  inbox.ingest({...batch,latest:1,events:[e]});
  assert.equal(inbox.hasSpeech,false);
  inbox.ingest({...batch,latest:2,events:[{...e,id:2,kind:'voice',utterance:'你好'}]});
  assert(inbox.hasSpeech);
  inbox.take();inbox.take();
  assert(!inbox.hasSpeech);
});
for(const decision of ['ask','decline','timeout','abort']){
  test('reassessment never turns '+decision+' into consent',async()=>{
    const a=person('a'),book=bookmark(a,drink),ctrl=new AbortController();
    const ok=await reconsider(a,'继续喝水',{book,signal:ctrl.signal,refresh(){},
      speak:async()=>{},decide:async()=>{
        if(decision==='abort')ctrl.abort();
        return {text:'我想喝水。',decision:['ask','decline'].includes(decision)?decision:'act',
          failure:decision==='timeout'?'timeout':undefined};
      }});
    assert.equal(ok,false);
  });
}
test('personal boundaries and available energy remain binding',()=>{
  const a=person('a');
  assert(canResume(a));
  a.mind.boundary=true;
  assert(!canResume(a));
  a.mind.boundary=false;a.mind.energy=.1;
  assert(!canResume(a));assert(canResume(a,true));
});
test('a missing loan triggers a new, audible request without revealing the other side',async()=>{
  const a=person('A',desk('relay'),{id:'plant',type:'planter',dry:true,possible:['water']});
  const b=person('B',desk('relay'),desk('secret'));
  const g={kind:'help',item:'plant',need:'water',relay:'relay'};
  const report={status:'pending',decisions:[],legs:[]};
  const book={...bookmark(a,g),attempts:1,stage:'work',peer:b.id,loan:{item:'cup',to:'relay',from:'secret'}};
  const ok=await cooperate(a,g,report,{actors:[a,b],book,refresh(){},pause:async()=>{},
    signal:new AbortController().signal,pair:{handle:()=>assert.fail('no imagined delivery')},
    decide:async(who,signal,text,prompt)=>{
      assert.equal(who,a);
      assert(!prompt.includes('secret'));
      return {decision:'ask',text};
    },speak:async()=>new Set(['A','B'])});
  assert.equal(ok,false);
  assert.deepEqual(report.decisions.map(d=>d.decision),['ask','decline']);
  assert.equal(report.legs.length,0);
});
