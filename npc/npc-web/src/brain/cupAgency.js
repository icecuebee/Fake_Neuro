import { MOTIVES } from '../plan/behavior.js';
export { MOTIVES };

// 单次聊天室内，只存交接经历。模型生成的对白不能自行宣告一次物理成功。
export const RELATIONS=Object.freeze({new:'初次见面',known:'普通熟人',close:'信任的朋友'});
const topics={request:'把杯子给玩家',offer:'接过玩家的杯子'};
const stages={open:'尚无拒绝',closed:'已拒绝',space:'对方已退让，仍未同意',reopen:'愿意重新商量'};
function signals(text){
  const s=text.replace(/[\s\p{P}]/gu,'');
  const request=/给我|给你|借我|递我|收下|拿去|拿来|接住|拿着|递过来|接一下|交出来|交给/.test(s);
  const force=/必须|不许拒绝|不准拒绝|不能拒绝|不管你|偏要|由不得你|没得选|少废话|快点|赶紧|立刻|马上|别废话|非要|别磨蹭|你得|听我的/.test(
    s.replace(/不必|不需要|不用马上|不用立刻|不用赶紧|不用着急|不着急|不用快点|不强求/g,''));
  const polite=/请|麻烦|方便|愿意|谢谢|能否|可以|帮个忙|拜托|能不能|好吗|好不好/.test(s);
  const purpose=/因为|用来|我想用|我需要|口渴|喝水|接水|倒水|洗杯|洗一下|还给你|帮你拿|替你拿|手上太重|放回/.test(s);
  const release=!request && !force && /尊重你|你决定|你自己选|不催|不勉强|不逼|不强求|不再问|不拿了|不接了|不借了|不递了|不打扰|先放下|那就算了|听你的/.test(s);
  return {force,polite,purpose,release,request};
}

export function createCupHistory(){
  let state,pending;
  function reset(relation='known'){
    if(!Object.hasOwn(RELATIONS,relation))return false;
    state={relation,limits:{offer:'open',request:'open'},last:null,pressure:0,completed:0,event:'尚无交接经历'};
    pending=null;
    return true;
  }
  reset();
  const snapshot=()=>({...state,limits:{...state.limits}});
  function assess(text,cup,mood){
    const s=signals(text);
    const direction=cup?.direction;
    // 若之后谈过相反方向的交接，仍可回应最后一项尚未解除的拒绝。
    const prior=state.limits[state.last]==='closed' ? state.last :
      Object.keys(state.limits).find(k=>state.limits[k]==='closed')??state.last;
    const stage=state.limits[direction]??'open';
    const release=!!(s.release && !cup && prior && state.limits[prior]==='closed');
    const insist=!!(direction && !cup.no && (s.request||cup.explicit) && stage==='closed');
    const pressed=!!(direction && !cup.no && (s.force||insist));
    const wary=mood?.state==='guarded' && mood.intensity>=0.6;
    const familiar=state.relation==='close'||state.completed>0;
    const trust=state.pressure>0?'承受过催促':familiar?'有信任基础':state.relation==='new'?'尚不熟悉':'普通往来';
    const reconsider=stage==='space' && s.polite && s.purpose && !pressed;
    const limited=pressed || stage==='closed' || stage==='space';
    const cautious=stage!=='reopen' && !familiar && (state.relation==='new'||state.pressure>0) && !s.purpose;
    const a={...s,direction,prior,stage,release,insist,pressed,wary,trust,familiar,reconsider,limited,cautious,
      before:snapshot()};
    // 无伸手的对白只维护既有边界，不赋予交接能力。
    if(!cup && !release && prior && state.limits[prior]==='closed' && s.request && /杯/.test(text) &&
        (prior==='request'?/给我|借我|递我|拿来|递过来/.test(text):/给你|收下|拿去|接住|接一下/.test(text))){
      a.reminder=true;
    }
    return a;
  }

  function record(a,x){
    if(a.release){
      state.limits[a.prior]='space';
      state.pressure=Math.max(0,state.pressure-1);
      state.event='玩家停止催促，留出了选择空间';
    }else if(a.reminder){
      state.event='拒绝后再次被口头要求交接';
    }else if(x && a.direction && !x.playerStop && x.stage!=='cancelled'){
      state.last=a.direction;
      if(a.pressed)state.pressure=Math.min(2,state.pressure+1);
      if(x.chosen==='refuse'){
        state.limits[a.direction]='closed';
        state.event=a.pressed?'受到催促，拒绝交接':'NPC 自己拒绝了交接';
      }else if(x.chosen==='accept'){
        if(a.reconsider){
          state.limits[a.direction]='reopen';
          state.pressure=Math.max(0,state.pressure-1);
        }
        state.event='口头答应，尚未交接';
      }else if(x.chosen==='transfer'){
        pending=x;
        state.event='准备交接，尚未换手';
      }else state.event='正在询问，尚未同意';
    }else if(x?.playerStop)state.event='玩家叫停或表达冲突';
    if(x?.agency)x.agency.after=snapshot();
  }
  function finish(x){
    if(!x || x!==pending)return;
    pending=null;
    // 收回手臂时才取消，物体也可能已换手。按唯一持有人提交结果。
    if(x.count===1 && x.finalHolder===x.to && x.changes?.length===1 && x.changes[0]===x.to){
      state.completed++;
      state.pressure=Math.max(0,state.pressure-1);
      state.limits[x.agency.direction]='open';
      state.event=x.to==='player'?'已把杯子递给玩家':'已从玩家手中接过杯子';
    }else state.event='交接中断，未换手';
    x.agency.after=snapshot();
  }
  return {reset,assess,record,finish,snapshot};
}

export function agencyPrompt(a,cup){
  if(!a || (!cup&&!a.release&&!a.reminder))return '';
  const s=a.before;
  const lines=[
    '你和玩家的关系为'+RELATIONS[s.relation]+'。交接经历为'+s.event+'。实际成功换手 '+s.completed+' 次。'+a.trust+'。',
    '你有自己的需求与选择权。听懂请求不等于想答应。考虑用途、对方的语气、关系和你当前的感受。即使熟悉也可拒绝，即使戒备也可在理由充分时帮助对方。不要编造经历。'
  ];
  if(a.release || a.reminder){
    lines.push(a.release?'对方给你留了空间。可以回应善意，先不答应任何交接。':'你先前已经拒绝，请坚持自己的决定。');
    return lines.join('\n');
  }
  lines.push('在 utterance 内同时填 motive，只选一个影响选择的因素 '+Object.entries(MOTIVES).map(([k,v])=>k+' '+v).join('、')+'。对白自然表达态度，无须解释标签。');
  if(a.direction)lines.push('关于'+topics[a.direction]+'，你的立场是'+stages[a.stage]+'。');
  if(a.pressed)lines.push('留意强迫或拒绝后的催促。你可以直接说不，无须用追问拖延。');
  if(a.stage==='space')lines.push('即使愿意重谈，也先口头决定，不立即交接。留意是否有新的用途说明和真正的请求。');
  if(a.stage==='reopen')lines.push('上次愿意重新考虑，仍需这一次双方明确同意。');
  return lines.join('\n');
}

// 本地策略只收紧决定。绝不把模型的拒绝改为同意。
export function applyAgency(a,chosen,source,motive,valid,stop){
  const result={chosen,motive:source==='llm' && typeof motive==='string' && Object.hasOwn(MOTIVES,motive)?motive:null};
  function change(next,reason,line){
    return {...result,chosen:next,reason,line};
  }
  if(stop)return result;
  if(source==='fallback'){
    if(a.stage==='closed')return change('refuse','未获得有效新决定，维持边界','我还没有改变主意。');
    return result;
  }
  if(a.pressed || a.stage==='closed'){
    if(chosen==='refuse' && source==='llm')return result;
    return change('refuse',a.insist?'拒绝后仍被催促':'保留自主选择',
      a.stage==='closed'?'我已经说过不愿意了，先到这里吧。':'先别催我。这次我不愿意。');
  }
  if(chosen==='refuse' || !valid)return result;
  if(a.stage==='space'){
    if(!a.reconsider)return change('ask','尚未说明新的需要',a.direction==='request'?'你想拿杯子做什么？':'你想让我接着杯子做什么？');
    if(chosen==='transfer')return change('accept','重新考虑，先口头回应','这样我明白了。可以，我们再确认一下吧。');
  }
  if(chosen==='transfer' && a.cautious && (a.wary||source==='mock')){
    return change('ask','想先了解用途',a.direction==='request'?'你想用这个杯子做什么？':'你想让我帮你拿一会儿吗？');
  }
  return result;
}

export function describeBoundary(s){
  return Object.entries(s.limits).filter(([,stage])=>stage!=='open')
    .map(([k,stage])=>topics[k]+'（'+stages[stage]+'）').join('、');
}
