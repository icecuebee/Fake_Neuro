import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemory} from '../src/brain/memory.js';
import {createTurns} from '../src/play/turns.js';
import {runInteraction} from '../src/motion/turn-order.mjs';
import {createObserver} from '../src/interaction/observer.js';

test('memory is private, bounded and reset in place',()=>{
  const a=createMemory({style:'活泼'}),b=createMemory();
  const {mind,notebook,history}=a.experience;
  mind.boundary=true;
  notebook.see('cup','left');
  for(let i=0;i<10;i++)a.experience.remember('林曳',String(i));
  assert.equal(history.length,8);
  assert.deepEqual(JSON.parse(history[0]),['林曳','2']);
  assert.equal(b.experience.notebook.recall('cup'),undefined);
  assert.equal(b.experience.mind.boundary,false);
  assert.equal(b.experience.history.length,0);
  a.reset();
  assert.equal(mind.boundary,false);
  assert.equal(mind.state,'eager');
  assert.equal(history.length,0);
  assert.equal(notebook.recall('cup'),undefined);
});

test('an occluded player never reaches gesture or face recognition',()=>{
  const observer=createObserver({});
  const entry={id:'player_1',seen:false,visibility:'occluded'};
  globalThis.document={hidden:false};
  try{
    const args={frame:{entities:[entry]},avatar:{visible:true},now:2,
      pipeline:{observeWindow:()=>assert.fail('not visible')}};
    assert.equal(observer.vision(args),null);
    entry.seen=true;entry.visibility='clear';
    globalThis.document.hidden=true;
    assert.equal(observer.vision(args),null);
  }finally{delete globalThis.document;}
});

for(const target of ['player_1','yu']){
  test('same consent, timing and interruption for lin -> '+target,async()=>{
    const turns=createTurns();
    const events=[];
    const invoke=(decision,stop,visible=true)=>{
      const id=turns.open();
      return runInteraction({actor:'lin',target,signal:turns.signal,current:()=>turns.isCurrent(id),
        execution:{decision,order:'before'},valid:true,source:'local',body:'shake',text:'好呀',
        say:async()=>{events.push('speak');if(stop)turns.invalidate();},
        canStart:()=>visible,controller:{execute:(body,text,args)=>{
          events.push([args.actor,args.target,body]);return true;
        }}});
    };
    assert.equal((await invoke('decline')).acted,false);
    assert.equal((await invoke('act',true)).acted,false);
    assert.equal((await invoke('act',false,false)).acted,false);
    const previous=turns.signal;
    assert.equal((await invoke('act')).acted,true);
    assert.equal(previous.aborted,true);
    assert.deepEqual(events,['speak','speak','speak','speak',['lin',target,'shake']]);
    await assert.rejects(runInteraction({actor:'lin',target:'lin'}));
  });
}
