import test from 'node:test';
import assert from 'node:assert/strict';
import { createInbox, toPlayerLine } from '../src/link/inbox.js';

const event = (id, session = 'a') => ({
  version:1, session, id, kind:'text', utterance:'你好（递杯）', actions:['右手挥手','微笑'],
  text:'不要使用场景描述', analysis:{ interpretation:'不要使用推测' },
});
const batch = (latest, ids = [], session = 'a', oldest = 1) => ({
  version:1, session, latest, oldest, events:ids.map(id => event(id, session)),
});

test('原话不解析为操作，标签仅驱动玩家，未支持的动作不猜测', () => {
  const input = toPlayerLine(event(1));
  assert.equal(input.text, '你好（递杯）');
  assert.deepEqual(input.actions.map(a => a.token), ['wave']);
  assert.equal(input.cupAction, undefined);
  assert.doesNotMatch(JSON.stringify(input), /不要使用/);
  const motion = toPlayerLine({...event(1), kind:'motion', actions:['双手比心']});
  assert.equal(motion.text, '');
  assert.equal(motion.actions[0].token, 'hands_clasp');
  assert.equal(toPlayerLine({...event(1), kind:'motion', actions:['微笑']}), null);
  assert.equal(toPlayerLine({...event(1), kind:'voice', utterance:'再见'}).text, '再见');
  assert.equal(toPlayerLine({...event(1), version:2}), null);
});

test('首次跳过缓存，重复拉取与旧会话事件不重复入队', () => {
  const box = createInbox();
  assert.equal(box.path,'/health');
  box.ingest(batch(3,[1,2,3]));
  assert.equal(box.pending,0);
  assert.equal(box.path,'/events?after=3');
  const next = batch(5,[1,3,4,4,5]);
  next.events.unshift(event(5,'b'));
  box.ingest(next);
  box.ingest(next);
  assert.equal(box.take().id,4);
  assert.equal(box.take().id,5);
  assert.equal(box.pending,0);
  assert.throws(()=>box.ingest({version:2}));
  assert.equal(box.path,'/events?after=5');
});

test('换会话清除旧排队，按零重读，可重用事件编号', () => {
  const box = createInbox();
  box.ingest(batch(0));
  box.ingest(batch(3,[1,2,3]));
  assert.equal(box.take().id,1);
  box.ingest(batch(1,[],'b'));
  assert.equal(box.pending,0);
  assert.equal(box.skipped,2);
  assert.equal(box.path,'/events?after=0');
  box.ingest(batch(1,[1],'b'));
  assert.equal(box.take().id,1);
  assert.equal(box.pending,0);
});

test('缓存缺口、未知事件与队列容量', () => {
  const box = createInbox();
  box.ingest(batch(1));
  box.ingest(batch(5,[],'a',6));
  assert.equal(box.missed,4);
  const many = batch(25,Array.from({length:20},(_,i)=>6+i),'a',6);
  many.events[0].kind='future';
  box.ingest(many);
  assert.equal(box.skipped,1);
  assert.equal(box.pending,16);
  assert.equal(box.path,'/events?after=22');
  const ids=[];
  while (box.pending) ids.push(box.take().id);
  box.ingest(many);
  while (box.pending) ids.push(box.take().id);
  assert.deepEqual(ids, Array.from({length:19},(_,i)=>i+7));
});
