import { RELATIONS } from './cupAgency.js';
import { extractJSON } from './llm.js';

// 只有候选提议由需求和可见场景产生。模型可以选择不说话，不能在这里提交运动任务。
export const PROPOSALS=Object.freeze({
  borrow:{label:'自己口渴，想借杯子',holder:'player',line:'我有点渴，可以借一下你手里的杯子吗？',gesture:'hand_chest'},
  share:{label:'玩家口渴，提议递杯',holder:'npc',line:'你渴了吧，要我把杯子递给你吗？',gesture:'tilt_left'},
  help:{label:'玩家腾不开手，提议帮拿',holder:'player',line:'要我帮你拿一会儿杯子吗？',gesture:'tilt_left'}
});
export function needsFromSpeech(text){
  if(/不渴|不用了|不需要|不用帮|不用拿|有空手|腾出手|没事了|已经喝/.test(text))return null;
  if(/腾不出手|腾不开手|拿不下|手上东西太多|两手都满|手都占|拿不动/.test(text))return 'help';
  if(/我(?:现在|好|很|有点|特别|真的|太|口|也|都|已经)*渴|我想喝水|口干舌燥/.test(text))return 'share';
  return null;
}

export function opportunity(view,thirst,cue){
  if(!view || !view.clear || !view.ready)return null;
  const cups=view.objects.filter(o=>o.type==='cup');
  if(cups.length!==1)return null;
  const cup=cups[0], direction=cup.holder==='npc'?'request':'offer';
  if(view.history.limits[direction]!=='open' || view.history.pressure>0)return null;
  const options=[];
  if(cue && PROPOSALS[cue]?.holder===cup.holder)options.push(cue);
  if(cup.holder==='player' && thirst>=70)options.push('borrow');
  if(!options.length)return null;
  return {target:cup.id,holder:cup.holder,direction,options,thirst:Math.round(thirst),
    distance:view.distance,relation:view.history.relation,completed:view.history.completed,
    mood:view.mood??{state:'calm',intensity:0}};
}

export function proposalMessages(persona,o){
  const intro=[
    '你是聊天室里的'+(persona.name||'NPC')+'，现在是安静的空档，玩家没有发来新消息。',
    persona.identity,...(persona.personality??[]),
    '根据自己的需要、心态、双方关系和现场条件决定要不要主动开口。戒备时可以暂缓，熟悉也不代表对方会同意。不确定时选择 wait。',
    '只返回 JSON 对象 {"choice":"wait","text":"","gesture":"none"}。choice 可选 wait 或现场候选中的一个。',
    '开口时用一句简短自然的中文问句征求同意，点明杯子和方向。不能声称已经交接、喝过水或知道杯中是什么。gesture 只选 none、tilt_left、hand_chest、nod。'
  ].filter(Boolean);
  const facts=[
    'NPC 口渴程度 '+o.thirst+'/100，心态 '+o.mood.state+' 强度 '+o.mood.intensity+'，关系 '+RELATIONS[o.relation]+'，成功换手 '+o.completed+' 次。',
    '玩家在正面约 '+o.distance+' 米，杯子在'+(o.holder==='npc'?'你':'玩家')+'手中。',
    '候选 '+o.options.map(k=>k+'（'+PROPOSALS[k].label+'）').join('、')+'。'
  ];
  return [{role:'system',content:intro.join('\n')},{role:'user',content:facts.join('\n')}];
}
function baseline(o){
  const guarded=o.mood.state==='guarded' && o.mood.intensity>=0.6;
  if(guarded && o.relation!=='close' && !o.completed || o.options[0]==='share' && o.thirst>=85)
    return {choice:'wait'};
  const choice=o.options[0];
  return {choice,text:PROPOSALS[choice].line,gesture:PROPOSALS[choice].gesture};
}

export async function propose({mode,llm,persona={}},o,signal){
  let raw;
  if(mode==='mock')raw=baseline(o);
  else {
    if(!llm)return {choice:'wait',reason:'模型未配置'};
    // 不做格式重试，保证每次在线主动决策最多发一次请求。
    const res=await llm.request(proposalMessages(persona,o),{jsonMode:false,signal});
    raw=extractJSON(res.content);
  }
  return filterProposal(o,raw,mode);
}

export function filterProposal(o,raw,mode){
  const requested=typeof raw?.choice==='string'?raw.choice:null;
  if(!o.options.includes(requested))return {source:mode,requested,choice:'wait',
    reason:requested==='wait'?'决定保持安静':'选择不在现场候选内'};
  const def=PROPOSALS[requested];
  const line=typeof raw.text==='string'?raw.text.trim():'';
  const valid=line.length<=55 && /杯/.test(line) && /[?？]$/.test(line) &&
    !/杯(?:子里|里|中)?(?:的|是|装着|有)?(?:水|茶|咖啡|酒|饮料)|已经|递给了|喝了|接过了|拿到了|必须|快点|赶紧|[<>{}\n]/.test(line) &&
    (requested==='share'?/给你|递你|你要|你想|你需要|借你|用我|(?:往|朝)你(?:这|那)边递/.test(line):
      requested==='help'?/帮你|替你|我帮|我替/.test(line):/借|给我|我能|我可以|(?:往|朝)我(?:这|那)边递|递过来/.test(line));
  return {source:mode,requested,choice:requested,text:valid?line:def.line,corrected:!valid,
    gesture:['none','tilt_left','hand_chest','nod'].includes(raw.gesture)?raw.gesture:def.gesture};
}

export function initiativePlan(d){
  const sem=d.gesture, def=PROPOSALS[d.choice];
  return {text:d.text,label:def.label,plan:{
    turn_id:0,intent:def.label,self_check:{want_to_convey:['询问对方意愿']},
    utterance:{text:d.text,prosody:{rate:0.98,volume:0.87}},
    timeline:sem==='none'?[]:[{t0:0.12,dur:0.88,sem,amp:'small'}],
    gaze:[{t0:0,dur:1.8,target:'player'}],
    expression:[{t0:0,dur:1.5,emotion:d.choice==='borrow'?'thinking':'relaxed',intensity:0.42}]
  }};
}
