import { applyAgency } from './cupAgency.js';
import { CUP_CHOICES } from '../plan/behavior.js';

// A verbal request identifies the object, not a fabricated palm observation.
// Navigation and the contact controller still require a visible reachable hand.
export function verbalRequest(text,scene,gesture){
  if(!scene?.exchange?.allowSpeech || !/杯/.test(text) ||
    !/(给我|递我|借我|还我|递过来|递来|递一下给我|递一下杯|把杯子递一下)/.test(text))return null;
  if(/不|别|等等|等一下|停|取消|如果|假如|等会|稍后|晚点|先放|我给|我递|给你|他给|她给/.test(text.replace(/能不能|可不可以|好不好|特别/g,'')) ||
     gesture?.sequence?.some(x=>x==='shake'||x==='lean_back'))return null;
  const cups=scene.world?.objects?.filter(o=>o.type==='cup' && o.holder==='npc' && o.id?.startsWith('cup-'));
  if(cups?.length!==1)return null;
  return {cup:cups[0],direction:'request',verbal:true,no:false,explicit:true,
    issue:scene.exchange.issue,eligible:scene.exchange.ready,ready:scene.exchange.ready};
}

export function cupContext(text,h,scene) {
  if(!scene.exchange || !h)return null;
  const cups=h.objects.filter(o=>o.type==='cup');
  const cup=cups.length===1?cups[0]:null;
  if(!cup && !/杯/.test(text))return null;
  if(!h.stop && !h.question && !h.ask && !h.give && !/杯|接一下|收下|拿去|递过来/.test(text))return null;
  const no=h.stop || h.conflict || /不(?:要|用|必|许|想|愿|能)|别|先等等|还没|不行|取消|暂时不|等会/.test(text.replace(/要不要|能不能|不许拒绝|不能拒绝|别废话|别磨蹭|不用着急|特别|分别|别急|别担心|别客气/g,''));
  const direct=!no && !h.offAxis && !/要不要|想不想|可以吗|能不能|好不好|如果|假如|[?？]/.test(text);
  const direction=cup?.holder==='player'?'offer':cup?.holder==='npc'?'request':null;
  const explicit=direct && (direction==='offer' ? /给你|拿着|接住|收下|拿去|接一下/.test(text):
    direction==='request' && /给我|递我|借我|递过来/.test(text));
  const responding=!!direction && h.response===direction && direct;
  const eligible=!!(explicit || responding) && scene.exchange.ready && !h.silent;
  return {cup,direction,no,explicit:!!explicit||responding,responding,eligible,ready:scene.exchange.ready};
}
export function cupPrompt(c){
  if(!c)return '';
  return [
    '本轮在 utterance 内另填 exchange，表示你对杯子交接的决定，和对玩家意图的判断 reading 分开。',
    'accept 口头接受、暂不动手，refuse 拒绝，ask 先问清楚，transfer 准备实际交接。根据心情、意愿、上文、持有人与玩家表达自主选择。明确拒绝或要求停止必须尊重。',
    c.responding?'玩家向你伸手并肯定回答了你上一句主动提议，方向为 '+c.direction+'。仍需你自主选择，不能假定已经交接。':'',
    c.eligible && !c.agency?.limited?'你能自主走到玩家面前，准备交换时你自己走近，不要求玩家移动。愿意实际交接时可选 transfer。':'本轮不能交接，仅可口头接受、询问或拒绝。',
    '只在看清右手、物品及交接方向且对方明确提出交接时准备执行。不要说已经交接，不要替玩家决定配合。台词须与选择一致。'
  ].join('\n');
}
// 提醒对方别着急或别洒出来，与拒绝给杯子是不同的信号。
function declinesExchange(line){
  const words=line.replace(/(?:先别|别|不要|不用)(?:着急|急|慌|紧张|乱晃|洒|担心|客气|烫到|松手|摔)/g,'');
  return /不接|不拿|不行|不愿|不想|不给|先别|算了|拒绝|不要(?!紧)|还得自己用|我自己留|不方便给/.test(words);
}
export function decideCup(c,reading,source,key,mood,text='',motive){
  if(!c)return null;
  const valid=reading?.target===c.cup?.id && reading?.chosen===c.direction && !!c.direction;
  const guarded=mood?.state==='guarded' && mood.intensity>=0.6;
  const a=c.agency;
  const local=c.no?'refuse':!valid?'ask':
    guarded && !(a?.reconsider || a?.stage==='reopen' || a?.familiar && a?.before.pressure===0 && a?.purpose) ? 'refuse':
    c.eligible?'transfer':'accept';
  const agree=c.verbal && valid && !guarded && !declinesExchange(text) &&
    /^(好[的啊哦呀吧]?|行吧|行啊?|可以[呀啊]?|没问题|给你|拿好|接着|当然可以|嗯+)([，。！!~～、\s]|$)/.test(text.trim()) &&
    !/等|稍后|先不|暂时|待会|稍等|再说|但|不过|之后|[?？]/.test(text);
  if(source==='llm' && agree && c.eligible && (!key || key==='none' || key==='accept'))key='transfer';
  const requested=source==='mock'?local:source==='llm' && typeof key==='string' && Object.hasOwn(CUP_CHOICES,key)?key:null;
  let chosen=requested??'ask',reason=requested?null:'未得到有效交接选择';
  if(c.no || reading?.chosen==='stop'){
    chosen='refuse';reason='玩家要求暂停或信号冲突';
  }else if(chosen==='transfer' || chosen==='accept'){
    if(!valid){chosen='ask';reason='物体、持有人或方向未确认';}
    else if(declinesExchange(text)){
      chosen='refuse';reason='对白表达拒绝';
    }else if(chosen==='transfer' && !c.eligible){
      chosen=c.explicit?'accept':'ask';reason=c.explicit?'尚未对正或距离不合适':'未明确提出交接';
    }
  }
  if(chosen==='transfer' && /[?？][！!。…\s]*$/.test(text)){chosen='ask';reason='对白仍在询问';}
  const playerStop=c.no || reading?.chosen==='stop';
  const policy=a && applyAgency(a,chosen,source,motive,valid,playerStop);
  if(policy?.reason){
    chosen=policy.chosen;
    reason=policy.reason;
  }
  const from=c.cup?.holder;
  const line={
    refuse:c.no?'好，先不动。':(from==='npc'?'我想先自己拿着。':'我现在不想接。'),
    ask:reading?.clarification??(c.cup?'你想怎么处理杯子？':'你说的是哪个杯子？'),
    accept:c.verbal && !c.ready ? (c.issue || '先站稳，等我能靠近再递给你。') : '好，我愿意。等你准备好再交接吧。',
    transfer:from==='player'?'好，我过来接。':'好，我走过来递给你。'
  }[chosen];
  const inconsistent=chosen==='accept' && /接稳|接着|拿去|拿着|过来拿|伸手来/.test(text) ||
    chosen==='refuse' && /行吧|好的|给你吧|我来接/.test(text) && !declinesExchange(text);
  const replace=c.verbal && !c.ready || inconsistent||source==='mock'||reason||(chosen==='ask' && reading?.clarification)||/已经.{0,5}(拿到|递给|接过|接到)|接到[了啦]|拿好[了啦]/.test(text);
  const agency=a && {...a,motive:policy.motive};
  return {source,requested,chosen,reason,playerStop,agency,target:c.cup?.id??null,from,
    to:from==='player'?'npc':from==='npc'?'player':null,
    line:policy?.line??(replace?line:null),stage:chosen==='transfer'?'queued':'dialogue'};
}
