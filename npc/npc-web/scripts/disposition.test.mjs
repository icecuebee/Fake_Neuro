import test from 'node:test';
import {respond} from '../src/lounge/social.js';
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
