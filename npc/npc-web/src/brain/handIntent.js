import { reliableGesture } from './interpret.js';

import { HAND_INTENTS as meanings } from '../plan/behavior.js';

const owners={free:'场景中',npc:'你手中',player:'玩家手中',stand:'台座上'};
const ranges={held:'已持有',within_arm:'在臂长内',outside_arm:'超出臂长',unknown:'距离未知'};
const actions={sit:'走近并坐下',track:'追踪',give:'递出',put_down:'放下',receive:'接取',pick_up:'拿起'};
export function worldPrompt(world) {
  if(!world)return '';
  const objects=world.objects.map(o=>o.name+'在'+owners[o.holder]+'，'+ranges[o.range]+
    '，后续可考虑'+o.possible.map(k=>actions[k]).join('或'));
  return '本轮物体观测（只允许选择本轮可用动作）'+(objects.join('。')||'没有可确认的物品，不能据此断言空手')+'。';
}
export function handPrompt(hand) {
  if(!hand)return '';
  const h=hand.hand;
  return [
    '实测右手向你伸出的投影约为臂长的'+Math.round(h.toward*100)+'%，掌面大致朝'+
      ({up:'上',down:'下',side:'侧面'})[h.orientation]+'。掌向只是弱线索。',
    '此次在 utterance 内另填 reading。判断玩家意图，只选 handshake 邀请握手、request 玩家想从你这里获得物品、offer 玩家想把物品给你、help 求拉扶、stop 示停或拒绝、uncertain 证据不足。',
    '结合对白、上文、动作和可见持有关系推测。你的心情影响回应，不替玩家决定意图。明确拒绝就停止。仅有伸手或线索冲突时先问清，无法确认物品时不要编造。不可声称已接触或已交接。'
  ].join('\n');
}

// 只接收可见的实测动作和对白。local 是离线基线，不写入模型提示。
export function assessHand(text,g,presence,world,previous) {
  if(!reliableGesture(g,presence) || g.sequence?.at(-1)!=='reach_out' || !world?.hand)return null;
  const boundary=text.replace(/要不要|能不能|可不可以/g,'');
  const stop=/别(?:再)?(?:碰|过来|动|靠近|拉|握|伸手)|(?:不要|不许|不用|不想|拒绝)(?:再)?(?:碰|握|拉|扶|给|靠近|过来|伸手|接)|别给|先别|不要了|不握|保持距离|退后|离我远|等一下|停(?:下|一停|住)|^(?:停|不要|算了|别|住手)[！!。\s]*$/.test(boundary);
  const conflict=g.sequence.some(x=>x==='shake'||x==='lean_back') || /不是|不需要|算了|别给|我不要/.test(text);
  const short=/^(好啊?|好的|行|嗯+|可以[呀啊]?)\s*[!！。~～]*$/.test(text);
  const prior=short ? previous?.herText??'' : '';
  const question=/^(可以吗|这样呢|行吗|好吗)[?？。 ]*$/.test(text);
  const ask=/给我|递我|我想要(?!给)|借我|我能拿|帮我拿|递过来/.test(text)||/给你|你要|递给你/.test(prior);
  const give=/给你|拿着|接住|你要吗|送你|收下|拿去|接一下/.test(text)||/给我|我可以拿/.test(prior);
  const help=/(拉|扶)我|帮我一把/.test(text)||/我(拉|扶)你/.test(prior);
  const greet=/握(个|一下)?手|握一握|你好|初次见面/.test(text)||/握(个|一下)?手/.test(prior);
  const objects=world.objects;
  const named=/杯/.test(text)?'cup':/球/.test(text)?'ball':/盒/.test(text)?'box':null;
  function targetFor(key) {
    const matches=objects.filter(o=>(key==='offer'?o.holder==='player':o.holder==='npc'||o.holder==='stand') &&
      (!named || named===o.type));
    return matches.length===1?matches[0]:null;
  }
  const local=stop?'stop':help?'help':ask?'request':give?'offer':greet?'handshake':'uncertain';
  return {hand:world.hand,stop,conflict,ask,give,question,local,targetFor,objects,
    silent:!text.trim(),offAxis:!(world.hand.toward>=0.32)};
}

export function resolveHand(h,source,reading,live=h.objects) {
  const requested=source==='mock'?h.local:
    typeof reading==='string' && Object.hasOwn(meanings,reading)?reading:null;
  let chosen=requested??'uncertain',reason=requested?null:'没有有效的模型判断';
  const objectIntent=chosen==='offer'||chosen==='request';
  const target=objectIntent?h.targetFor(chosen):null;
  if(h.stop) {
    if(chosen!=='stop')reason='明确的停止要求优先';
    chosen='stop';
  } else if(chosen!=='stop') {
    if(h.silent)reason='只有动作';
    else if(h.offAxis)reason='没有明确朝向 NPC';
    else if(h.conflict || (chosen==='offer'&&h.ask) || (chosen==='request'&&h.give))reason='信号冲突';
    else if(objectIntent && !target)reason='没有唯一且归属相符的物体';
    else if(target && !live.some(o=>o.id===target.id&&o.holder===target.holder))reason='目标已经变化';
    else if(chosen==='handshake' && h.objects.some(o=>o.holder==='player'))reason='伸出的手持有物品';
    if(reason)chosen='uncertain';
  }
  // 物体归属只决定追问内容，不能把一个没有宾语的问句直接升级成物品交接。
  let clarification=null;
  const item=h.objects.length===1?h.objects[0]:null;
  if(!reason && chosen==='uncertain' && h.question && item &&
      live.some(o=>o.id===item.id && o.holder===item.holder)){
    if(item.holder==='npc')clarification='你想要我手里的'+item.name+'吗？';
    if(item.holder==='player')clarification='你是想把'+item.name+'递给我吗？';
  }
  return {source,requested,chosen,meaning:meanings[chosen],reason,clarification,confirm:chosen!=='stop',
    target:chosen==='request'||chosen==='offer'?target.id:null};
}

export function handCue(reading,mood) {
  const key=reading.chosen;
  const guarded=mood?.state==='guarded' && mood.intensity>=0.6;
  const line=reading.clarification??{
    handshake:guarded?'你好，我们先聊聊好吗？':'你好，是想握个手吗？',
    request:'你是想让我递给你吗？',offer:'这个是要给我的吗？',
    help:'你需要我拉你一把吗？',stop:'好，我停下。',uncertain:'你想让我怎么做？'
  }[key];
  return {meaning:reading.meaning,line,sem:key==='stop'?'nod':'tilt_left',ch:'head',emotion:key==='stop'?'relaxed':'thinking'};
}

// 模型判断与实测相矛盾时，在第一句流式播出前改为确认或停下。
export function guardSpeech(text,choice) {
  if(choice?.boundaryLine)return choice.boundaryLine;
  if(choice?.exchange)return choice.exchange.line??text;
  const reading=choice?.understanding;
  return reading?.reason || reading?.clarification ? handCue(reading).line : text;
}
