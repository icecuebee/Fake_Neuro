import { BEHAVIORS, TARGETED } from '../plan/behavior.js';
import { targetAvailable } from '../brain/behavior.js';
import { ACTION_CN } from '../brain/memory.js';
import { MIND_NAMES } from '../plan/mind.js';

const sources = {llm:'AI', mock:'离线规则', legacy:'旧格式', fallback:'回退'};
const stages = {dialogue:'随对白', queued:'等对白结束', running:'执行中', completed:'已完成',
  cancelled:'已撤销', failed:'未完成'};

// 指向玩家的动作使用运动控制器。台座取杯由 cupControl 汇报实际进度。
export function createBehaviorPlayer({ motion, scene, occupied, display, onOffer, now = () => performance.now() }) {
  let last = null, task = null;
  function report(stage, detail) {
    last.stage = stage;
    last.detail = detail ?? null;
    const {source, chosen, reason, context} = last;
    const mood = context.mood?.state ?? 'calm';
    const next = last.continuity?.mind;
    const change = next ? '开口' + MIND_NAMES[next.state] + ' ' + Math.round(next.intensity*100) + '%' : null;
    const observed = context.signs.map(sem => ACTION_CN[sem]).filter(Boolean).join('、');
    const request = last.requested && last.requested !== chosen ? '原选' + BEHAVIORS[last.requested] : null;
    display([sources[source], '原心态' + MIND_NAMES[mood], change, observed && '看见玩家' + observed,
      request, BEHAVIORS[chosen], stages[stage], detail || reason].filter(Boolean).join(' · '));
  }
  function stop(detail = '回合已结束') {
    if (!task) return;
    if (task.id) motion.cancel(task.id);
    task = null;
    report('cancelled', detail);
  }
  function accept(choice, speechMs) {
    stop();
    last = choice;
    if (choice.pickup) return report('queued');
    if (!TARGETED.includes(choice.chosen)) return report('dialogue');
    task = {expires: now() + Math.max(6000, speechMs * 2 + 3000)};
    report('queued');
    update();
  }
  function update() {
    if (!task) return;
    if (task.id) {
      const state = motion.state;
      if (state?.id !== task.id) return stop('动作已被接管');
      if (!motion.active) {
        task = null;
        return report(state.status, state.reason === 'reached' ? null : state.reason);
      }
    }
    const live = scene();
    if (!targetAvailable(last.chosen,live)) {
      // 说话时目光可能短暂偏开。只等原地的邀请重新看清，不在视线不清时起手。
      if(last.chosen==='offerHand' && live.distance>=0.75 && live.distance<=1.8 &&
          ['partial','peripheral'].includes(live.tier)){
        if(!task.id && occupied() && now()<task.expires)return;
        task.unseenSince??=now();
        if(now()-task.unseenSince<1100 && now()<task.expires)return;
      }
      return stop('目标离开可见范围或距离不合适');
    }
    task.unseenSince=null;
    if (task.id) return;
    if (now() > task.expires) return stop('等待超时');
    if (occupied()) return;
    const mind = last.continuity?.mind;
    if ((mind?.to ?? mind?.state) === 'guarded' && mind.intensity >= 0.6) {
      return stop('说完时仍有戒备，暂缓伸手');
    }
    const length = live.arm * 100;
    const result = motion.submit(last.chosen === 'followHand'
      ? { action:'followHand', side:'left', seconds:1.8 }
      : { action:'reach', side:'right', forwardCm:0.7*length, outCm:0, heightCm:-0.33*length, style:'up' });
    if (!result.ok) {
      task = null;
      return report('failed',result.reason);
    }
    if(last.chosen==='offerHand')onOffer?.();
    task.id = result.id;
    report('running');
  }
  function pickupProgress(job){
    if(last?.pickup===job)report(job.stage,job.detail);
  }
  return { accept, update, stop, pickupProgress, reset(){stop();last=null;display('等待新的对话');}, get last() {return last;}, get active() {return !!task;} };
}
