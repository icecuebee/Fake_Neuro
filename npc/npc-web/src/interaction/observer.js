import {sampleVision} from '../link/vision.js';
import {OBSERVED_GESTURES} from '../compile/playerGesture.js';
import {playerClosing} from '../motion/turn-order.mjs';

// Both scenes read the same player skeleton. Every query must use the
// listener's own gate and measured frames, never a sender's motion label.
export function createObserver({memory,proximity,recallTrigger,director}){
  function recognize(pipeline,frame,now){
    return pipeline.observe({candidates:OBSERVED_GESTURES,gateFrame:frame,entityId:'player_1',now});
  }
  function observe(entry,recognition,now,lastHit){
    memory.observe({now,seen:!!entry?.seen,visibility:entry?.visibility??null,
      heard:!!entry?.heard,distance:entry?.distance??null,recognition,lastHit});
  }
  function vision({pipeline,frame,avatar,now,epochs,since=now-1.5,enabled=true,offsets}){
    return sampleVision({
      entry:frame?.entities.find(e=>e.id==='player_1'),
      rendered:enabled&&avatar.visible&&!document.hidden,
      recognize:()=>pipeline.observeWindow({since,until:now,now,gateFrame:frame,entityId:'player_1',
        candidates:OBSERVED_GESTURES,epochs,offsets}),
      expression:k=>avatar.vrm.expressionManager?.getValue(k)
    });
  }
  function distance(entry,now,body,root,allowClose){
    return proximity.update({allowClose:allowClose&&playerClosing(body,root),now,
      seen:!!entry?.seen,distance:entry?.distance??null,occludedRatio:entry?.occludedRatio??0,
      armed:director.canReact('reflex')});
  }
  function recall(now,seen,enabled){
    const event=recallTrigger.update({now,seen,recall:memory.pendingRecall,enabled});
    if(!event||!director.canReact('recall'))return null;
    memory.takeRecall(now);
    return event;
  }
  return {recognize,observe,vision,distance,recall};
}
