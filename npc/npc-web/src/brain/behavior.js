import { pickupTarget, localPickup } from './standPickup.js';
import { BEHAVIORS, TARGETED } from '../plan/behavior.js';
import { worldPrompt } from './handIntent.js';
import { appraisal, continuityPrompt } from './continuity.js';
import { reliableGesture } from './interpret.js';

export function targetAvailable(action, scene) {
  if (scene.tier !== 'clear' || !scene.seen || !Number.isFinite(scene.distance)) return false;
  if (scene.distance < 0.75 || scene.distance > 1.8) return false;
  return action === 'offerHand' ? Number.isFinite(scene.arm) && scene.arm > 0 : action === 'followHand' && scene.palm && scene.canTrack;
}

// 只读取本轮感知与角色自己的状态。绝不从按键、玩家控制器或试演道具推测意图。
export function behaviorContext(text, frame, presence, gesture, previous, cue, hand) {
  const seen = reliableGesture(gesture, presence);
  const signs = seen ? gesture.sequence?.length ? gesture.sequence : [gesture.sem] : [];
  const scene = { ...frame.scene, tier: presence?.tier, distance: presence?.distance, seen: presence?.seen };
  const mood = frame.mood;
  const guarded = mood?.state === 'guarded' && mood.intensity >= 0.6;
  const quiet = /(?:不要|不用|不必|别|不许|请勿)(?:再|做任何|做|乱|有任何)?(?:动|比划|打手势)|保持不动|静静听|听着就好|只说话/.test(text);
  const distance = /别靠近|离我远|退后|太近了|保持距离|不要靠近|别过来/.test(text);
  const refuse = distance || /别|不要|不用|不想|不愿|不需要|不必|不可|不许|禁止|拒绝|算了|停止|不了/.test(text)
    || signs.some(x => ['shake','lean_back'].includes(x));
  const invite = /伸(?:出)?手|握(?:个|一下)?手|拉(?:住)?我|击掌|(?:跟(?:随|着|上)?|追踪|追随)我的?(?:右)?手/.test(text);
  const pickupId=hand || refuse ? null : pickupTarget(text,scene.world);
  const allow = Object.keys(BEHAVIORS).filter(action => {
    if (action === 'none') return true;
    if (quiet) return false;
    if (hand?.stop) return ['lean_back','nod'].includes(action);
    if (signs.includes('reach_out') && (TARGETED.includes(action)||action==='express')) return false;
    if (distance) return ['lean_back','nod','shake','tilt_left'].includes(action);
    if (action==='pickupCup') return !!pickupId;
    if (!TARGETED.includes(action)) return true;
    return invite && !refuse && !guarded && targetAvailable(action, scene)
      && (action !== 'followHand' || /跟|追踪|追随/.test(text));
  });
  return { scene, pickupId, mood, signs, signal:appraisal(text,signs,cue,distance), meaning:cue?.meaning ?? null, last:frame.last, allow,
    question: /吗|要不要|好不好|可不可以|[?？]/.test(previous?.herText ?? ''),
    constraint: quiet ? '玩家要求不做动作' : distance ? '玩家要求保持距离' : null };
}

export function behaviorPrompt(c) {
  return [
    '## 本轮行为决定（优先于示例）',
    '在 utterance 内必填 behavior 字符串，只选一个。可选值为 ' + c.allow.map(k => k+'（'+BEHAVIORS[k]+'）').join('、'),
    c.allow.includes('express') ? '优先选择单一动作。仅在需要多拍或特定部位的独特表达时才选择 express。' : '本轮不要自由编排。',
    '你上一刻的心态 ' + (c.mood ? c.mood.state+' 强度 '+c.mood.intensity : '平静，尚无上一轮') +
      '。上一行为 ' + (c.last ?? '无') + '。当前可见性 ' + (c.scene.tier ?? '未知') +
      '，玩家右手' + (c.scene.palm ? '可见' : '不可确认') + '。',
    c.constraint ?? '结合上文话题、关系、距离、这次话语与可见动作决定是否有必要动。不要机械模仿或重复，犹豫或疲惫时可以少动，言行冲突时先确认。',
    '普通回应、倾听或无需强调时可选 none。只有 express 可按格式编排 body 或 timeline。其余一律省略 body、timeline 填 []，执行器会安排动作。',
    '伸手和跟随均在说完后尝试，不能声称已接触、拿到物品或替玩家决定动作。',
    worldPrompt(c.scene.world),
    (c.pickupId || c.scene.world?.objects?.some(o=>o.holder==='stand')) && (c.allow.includes('pickupCup') ? '若决定自己去拿台座上的杯子，必须选 pickupCup，说完后会自动补步伸手取杯，超出静止臂长也可尝试。若仅确认位置、询问、拒绝或稍后再拿，选择其他行为，不要承诺马上取杯。' : '本轮不能自行取杯，不要承诺去拿杯子。'),
    continuityPrompt(c),
  ].filter(Boolean).join('\n');
}

// 离线模式的可重复基线，不把它标作模型输出。
export function localChoice(c, text, cue) {
  if (c.allow.length === 1) return 'none';
  if (c.constraint) return 'lean_back';
  if (c.allow.includes('pickupCup') && localPickup(text) && !(c.mood?.state==='guarded' && c.mood.intensity>=0.6)) return 'pickupCup';
  if (c.allow.includes('followHand')) return 'followHand';
  if (c.allow.includes('offerHand')) return 'offerHand';
  if (cue?.sem && c.allow.includes(cue.sem)) return cue.sem;
  if (c.mood?.intensity >= 0.6 && ['guarded','tired'].includes(c.mood.state)) return 'none';
  if (c.signs.at(-1) === 'wave' && /你好|嗨|再见/.test(text)) return 'wave';
  if (/^(嗯+|好|可以|行)[。！!～ ]*$/.test(text)) return c.question ? 'nod' : 'none';
  return 'express';
}

export function resolveChoice(context, requested, source) {
  const legacy = requested === undefined && source === 'llm';
  const key = legacy ? 'express' : requested;
  const ok = context.allow.includes(key);
  const reason = !ok ? context.constraint ?? '动作未知或当前条件不允许'
    : legacy ? '模型未指定行为，兼容旧计划' : null;
  return { source: legacy ? 'legacy' : source, requested: typeof key === 'string' && Object.hasOwn(BEHAVIORS,key) ? key : null,
    chosen: ok ? key : 'none', reason, context };
}
