import { compilePlan } from '../compile/compile.js';
import { compileNpcPlan } from '../compile/motion.js';

// 所有 NPC 动作共用一条执行路径。只有明确选择旧版对照时才使用原始曲线。
// 对话（含试演、重放）优先于无声反射，主动回忆排在最后。
export function createDirector({ player, arbiter, availableExpressions, occupied }) {
  function prepare(plan, { distance, seed, legacy = false } = {}) {
    const compile = legacy ? compilePlan : compileNpcPlan;
    return compile(plan, { distance, seed, availableExpressions });
  }

  function start(compiled, source, options = {}) {
    const priority = source === 'manual' || source === 'replay' ? 'dialogue' : source==='initiative'?'recall':source;
    if (priority !== 'dialogue' && occupied()) return false;
    const remaining = compiled.durationMs - (options.startAtMs ?? 0);
    if (!arbiter.request(priority, { holdMs: Math.max(300, remaining) }).granted) return false;
    player.play(compiled, { ...options, source });
    return true;
  }

  function canReact(source) {
    return !occupied() && arbiter.canTake(source);
  }

  return { prepare, start, canReact };
}

// 只改变反射的表达方式，不动玩家输入、识别结论或记忆。
export function silentResponse(built) {
  if (built.silent) return built;
  const plan = { ...built.plan, utterance: { text: '', prosody: {} } };
  return { ...built, silent: true, text: '', plan };
}
