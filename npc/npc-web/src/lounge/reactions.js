import {ACTION_CN} from '../brain/memory.js';
import {silentResponse} from '../play/director.js';
import {live} from '../link/live.js';

// A reflex may start only after observation of the rendered player, never
// from the gesture label in a roleplay string or from an incoming event.
export function reactToPlayer(a,{now,action,body,playerAvatar,occupied,onWave}){
  const {observer,pipeline,frame,entry}=a;
  const recognition=observer.recognize(pipeline,frame,now);
  observer.observe(entry,recognition,now);
  if(document.hidden)return;
  const tracking=live();
  const sample=action&&(tracking?now>=(a.nextSample??0):
    !action.active&&action.epoch>=0&&a.epoch!==action.epoch);
  if(sample){
    a.epoch=action.epoch;
    a.nextSample=now+.22;
    const seen=observer.vision({pipeline,frame,avatar:playerAvatar,now,
      since:now-(tracking?1.5:3),epochs:new Set([action.epoch])});
    const gestures=seen?.gesture?.sequence??[];
    const sem=gestures.includes('wave')?'wave':gestures.at(-1);
    if(sem&&(!tracking||sem!==a.observed||now>=(a.reactAfter??0))){
      a.observed=sem;
      a.reactAfter=now+4;
      if(sem==='wave')onWave();
      const decision={kind:'recognized',sem,visibility:entry.visibility};
      if(!occupied&&a.startResponse(a.response(decision,'reflex'),'reflex')){
        a.memory.clearRecall();
        return sem==='wave'?'看见你挥手，也向你挥了挥手。':'看见你'+(ACTION_CN[sem]??'做了动作')+'。';
      }
    }
  }
  const prox=observer.distance(entry,now,body,a.vrm.scene,!a.move?.phase&&!a.move?.seated);
  if(!occupied&&prox){
    const built=a.response(prox,'reflex');
    if(a.startResponse(built,'reflex'))return '距离变化 · '+built.label;
  }
  const recall=observer.recall(now,!!entry?.seen,!occupied);
  if(recall){
    const built=a.response(recall,'recall');
    // Keep spontaneous memory reactions non-verbal while the room arbitrates speech.
    if(a.startResponse(silentResponse(built),'recall'))return '回想 · '+built.label;
  }
  return null;
}
