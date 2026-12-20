import { phrasePoses } from '../brain/phrasePoses.js';
import { validatePlan } from '../plan/validate.js';

// 同一句话只有一个起点。台词、关键姿态和完整计划的到达先后均不改变起点。
// 接管时保留速度，不把同一回合的后续数据记为打断。
export function createLeadIn(director, distance, now = () => performance.now()) {
  let onset = null;
  let speech;
  let poses = [];
  let current = null;
  let complete = false;

  function start(plan) {
    const next = director.prepare(plan, { distance });
    const startAtMs = onset == null ? 0 : Math.max(0, now() - onset);
    director.start(next, 'dialogue', { continuationOf: current, startAtMs });
    current = next;
    return { compiled: next, startAtMs };
  }

  function update() {
    if (complete || !speech || (speech.behavior && speech.behavior !== 'express')) return;
    const body = poses.length ? poses : phrasePoses(speech.text, { preview: true, energy: 0.42 });
    if (!body.length) return;
    const v = validatePlan({
      turn_id: 0, intent: '开口', self_check: { want_to_convey: ['回应'] },
      utterance: speech, timeline: [], body,
    });
    if (v.ok && v.plan.body?.length) start(v.plan);
  }
  return {
    begin(text, prosody, at, mind, behavior) {
      if (complete) return;
      speech = { text, prosody, mind, behavior };
      onset = at;
      update();
    },
    accept(body) {
      poses = body;
      update();
    },
    finish(plan) {
      complete = true;
      // 单个明确动作等整包通过后才启动，不能被已播出的语音时间跳过。
      if (onset != null && plan.utterance?.behavior && plan.utterance.behavior !== 'express' && plan.timeline?.length) {
        const elapsed = Math.max(0, now() - onset) / 1000;
        plan.timeline[0].t0 = Math.max(plan.timeline[0].t0, elapsed);
      }
      return start(plan);
    },
    get current() { return current; },
  };
}
