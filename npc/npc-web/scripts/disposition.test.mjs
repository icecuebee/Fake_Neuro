import test from 'node:test';
import {respond,invitationReply,considerInvitation} from '../src/lounge/social.js';

const response=(decision,text)=>({source:'llm',validation:{ok:true},execution:{decision},plan:{utterance:{text}}});
test('同伴的有效决定保留原话，来客追问或拒绝时不执行动作',()=>{
  for(const [decision,text] of [['act','来了，我坐这边。'],['ask','放了辣椒吗？'],['decline','我刚吃饱，谢谢你。']]){
    assert.deepEqual(invitationReply(response(decision,text)),{decision,text});
  }
  assert.equal(invitationReply(response('act','刚吃饱，不过我尝一小口。')).decision,'act');
  assert.equal(invitationReply(response('act','我不吃，尝一口也不行。')).decision,'decline');
  assert.equal(invitationReply(response('act','饿得不行了，我去炒一盘菜。')).decision,'act');
  assert.equal(invitationReply(response('act','饿得不行，但我不想做饭。')).decision,'decline');
  assert.equal(invitationReply(response('decline','我真吃不下了，胃还撑着——但我过去坐你旁边陪着你。')).text,'我真吃不下了，胃还撑着。');
  const ok=response('act','好呀。');
  for(const result of [{...ok,execution:{}},{...ok,source:'fallback'},{...ok,validation:{ok:false}},
    {...ok,failure:'timeout'},{...ok,execution:{decision:'act',wait:true}},
    response('act','我就不吃啦。'),response('act','我吃不下了。'),response('act','确定要递给我吗？'),response('act','我先不接。')]){
    assert.notEqual(invitationReply(result).decision,'act');
  }
  assert.notEqual(invitationReply(response('decline','好呀。')).text,'好呀。');
});

test('用实际邀请和来客自己的记忆做决定，不伪造玩家发言',async()=>{
  const guest={name:'客人',mind:disposition('直接'),notebook:{recall:()=>null},memory:{experience:{history:['刚吃饱了']}}};
  const media={async think(actor,text,options){
    assert.equal(actor,guest);
    assert.equal(text,'');
    assert.match(options.peerTurn,/主人.*趁热吃吧/);
    assert.match(options.sceneContext,/刚吃饱了/);
    assert.doesNotMatch(options.sceneContext,/私有/);
    return response('decline','留给大家吧。');
  }};
  const reply=await considerInvitation(media,guest,{name:'主人',memory:'私有'},'趁热吃吧','一起吃饭',new AbortController().signal);
  assert.deepEqual(reply,{decision:'decline',text:'留给大家吧。'});
});
import assert from 'node:assert/strict';
import {decide,disposition,react,recover,consent} from '../src/lounge/disposition.js';

const view={seen:true,heard:true,distance:2};
test('independent energy, boundary, explicit re-invitation',()=>{
  const a=disposition('活泼'),b=disposition('直接');
  react(a,'stop');recover(a,500);
  assert.equal(decide(a,view,0).kind,'quiet');
  assert(consent(a,view,'shake'));
  assert(!consent(b,view,'shake'));
  react(a,'invite');
  assert.equal(decide(a,view,0).kind,'near');
  for(let i=0;i<9;i++)react(b,'speak');
  assert.equal(decide(b,view,1).kind,'quiet');
  recover(b,50);assert.equal(decide(b,view,0).kind,'near');
});
test('motion and scene change intent without exposing unseen facts',()=>{
  const a=disposition('直接');
  assert.equal(decide(a,{...view,seen:false,cup:true},0).kind,'quiet');
  assert.equal(decide(a,{...view,heard:false},1).kind,'quiet');
  assert.equal(decide(a,{...view,cup:true},0).kind,'give');
  assert.equal(decide(a,{...view,raised:true},0).kind,'five');
  assert.equal(decide(a,{...view,low:true},0).kind,'talk');
  assert.equal(decide(a,{...view,distance:.9},0).kind,'shake');
  assert.equal(decide(a,{...view,question:false},5).kind,'quiet');
  a.last='give';
  const held={...view,occupied:true,cup:true,distance:.9};
  assert.equal(decide(a,held,0).kind,'talk');
  assert.equal(decide(a,{...held,request:true},1).kind,'give');
});
test('local follow-ups answer the new question without repeating the last speaker',()=>{
  const a={style:'直接'},b={style:'活泼'};
  const question=respond(a,b,'chat','这样听得更清楚了。你呢？',3);
  const answer=respond(b,a,'chat',question,4);
  assert.notEqual(answer,question);
  assert.match(answer,/喜欢呀/);
});
test('each participant can refuse contact independently',()=>{
  const m=disposition('直接');
  assert(consent(m,{...view,occupied:true},'five'));
  assert(consent(m,{...view,sitting:true},'near'));
  assert(consent(m,{...view,seen:false},'shake'));
  m.trust=.3;
  assert(consent(m,view,'shake'));
  assert.equal(consent(m,view,'near'),'');
});
