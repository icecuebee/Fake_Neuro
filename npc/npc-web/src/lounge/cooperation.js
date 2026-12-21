import {canCooperate} from './life.js';
import {objectGoal,sameGoal} from './objectLife.js';
import {opener,pursue} from './skillPlan.js';

// Communication passes through actual utterances. The ledger is UI/debug only.
const jobs={
  water:{resource:'一杯水',match:/水/,work:'浇花',finish:'盆栽已浇水'},
  magnetic:{resource:'磁吸棒',match:/磁吸棒|磁棒|磁力棒/,work:'开盒',finish:'物品已取出展示'}
};
const supports=(o,k)=>o?.possible.includes(k);
const find=(a,id)=>a.objects.find(o=>o.id===id);
const willing=a=>canCooperate(a)&&!a.move?.phase&&!a.move?.seated&&!a.move?.crouched;
export function offerFor(a,need){
  const view=a.objects,desk=view.find(o=>o.relay&&supports(o,'support'));
  if(!desk||!willing(a)||view.some(o=>o.holder==='npc'))return null;
  const item=need==='water'?view.find(o=>o.skills?.includes('pour')&&supports(o,'pick_up')&&
    view.some(d=>d.id===o.support&&d.type==='table')&&
    (o.servings>0||o.refillable&&view.some(t=>supports(t,'refill')))):opener(view,{requires:need});
  return item?{kind:'transport',item:item.id,from:item.support,to:desk.id,supply:need==='water'}:null;
}

export async function cooperate(a,g,report,io){
  const {signal,refresh,actors,speak,decide,pause}=io;
  const job=jobs[g.need];
  let b;
  const show=(phase,detail)=>Object.assign(report,{phase,detail});
  function stop(detail){
    const failed=report.decisions.at(-1)?.failure;
    if(failed&&!signal.aborted)detail=['network','timeout'].includes(failed)?'模型连接失败或超时，没有开始动作':'模型未返回有效决定，没有开始动作';
    show('暂缓合作',detail);report.status='paused';return false;
  }
  // Let a speaking resident look back at the work surface. A glance away
  // must not turn a valid sentence into a rejection. Never widen the gate.
  async function observe(read){
    for(let i=0;i<22&&!signal.aborted;i++){
      refresh();
      const value=read();
      if(value)return value;
      await pause(55);
    }
    return null;
  }
  const ready=()=>sameGoal(g,objectGoal(a));
  async function talk(who,role,proposal,text,heard='',decline=false){
    show(role,who.name+' 正在考虑');
    while(who.phone&&who.phone.mode!=='pocket'&&!signal.aborted)await pause(35);
    if(signal.aborted)return {};
    const request=role==='求助';
    const line=decline?{text,decision:'decline'}:await decide(who,signal,text,
      '这是一次同伴协作，玩家没有发言。当前阶段为'+role+'。'+(heard?'你听到同伴说'+JSON.stringify(heard)+'。':'')+
      '现在由你独立决定是否'+proposal+'。必须给 utterance.execution 对象，例如 {"decision":"act","order":"before","wait":false}。愿意选 act，不愿选 decline。wait 只代表要玩家发言，交接由同伴完成，不需要玩家发言。',
      '只说一句与决定一致的短台词。'+(request?'愿意时请明确向同伴借'+job.resource+'，点明共用桌。':
      '愿意就用肯定句明确你承担的步骤，点明共用桌，别提问。')+'不要假装已完成，不猜同伴看见了什么，不替别人决定。utterance.body 给 []。');
    if(signal.aborted)return {};
    const negative=/不借|不帮|不愿|不想|不能|不行|不用|算了|先不|不了|拒绝|没法|别借|不去|不可以|没空|不方便|不打算|先等等|不需要/.test(line.text);
    const conflicting=/已经(?:浇|开|拿|放|做)|不用还|留着用|自己去拿|自己去找|自己想办法|换个地方|放在左桌|放在右桌/.test(line.text);
    const ok=!negative&&!conflicting&&!line.failure&&(line.decision==='act'||request&&line.decision==='ask')&&
      (request?job.match.test(line.text)&&/借|帮|给|递|能|请|可以|麻烦|谁|送/.test(line.text):
        /共用桌|公用桌|共享桌|桌上|桌子上|放回|交接/.test(line.text));
    report.decisions.push({id:who.id,role,failure:line.failure,decision:line.decision,text:line.text,ok});
    show(role,who.name+' · '+line.text);
    const listeners=await speak(who,line.text,signal);
    refresh();
    return {ok:ok&&!signal.aborted,text:line.text,listeners};
  }
  async function run(who,goal,phase,detail){
    if(signal.aborted||!willing(who))return false;
    show(phase,who.name+' · '+detail);
    const ok=await pursue(who,goal,io);
    report.legs.push({id:who.id,kind:goal.kind,ok,steps:who.life.steps.slice()});
    refresh();
    return ok&&!signal.aborted;
  }
  try{
    a.handlingObjects=true;
    if(!job||!await observe(ready))return stop('需求或环境已经改变');
    const ask=await talk(a,'求助','为'+job.work+'请同伴把'+job.resource+'送到共用桌',
      '我想'+job.work+'，能借我'+job.resource+'放在共用桌上吗？');
    if(!ask.ok)return stop(ask.text?'这次没有确定借用计划':'求助已中止');
    b=actors.find(x=>x!==a&&ask.listeners.has(x.id));
    if(!b)return stop('没有同伴听见求助');
    b.task=true;b.handlingObjects=true;b.life.goal='考虑能否帮忙';
    const loan=await observe(()=>offerFor(b,g.need));
    if(signal.aborted)return false;
    const supply=loan?.supply?(find(b,loan.item).servings?'把已有的水杯':'接水后把水杯'):'把'+job.resource;
    const offer=await talk(b,'提议分工',supply+'放到共用桌，提议对方用完放回桌上、自己再收回',
      loan?'我把'+job.resource+'放到共用桌，你用完放回去，我来收。':'我现在帮不上忙。',ask.text,!loan);
    if(!offer.ok||!offer.listeners.has(a.id))return stop('双方没有达成分工');
    const agree=await talk(a,'确认分工','接受在共用桌交接，自己负责'+job.work+'，用完放回共用桌',
      '好，我来'+job.work+'，用完放回共用桌。',offer.text);
    if(!agree.ok||!agree.listeners.has(b.id))return stop('没有互相确认');
    if(!await observe(ready))return stop('求助者的需求或可见工作区已改变');
    if(!await observe(()=>sameGoal(loan,offerFor(b,g.need)))||loan.to!==g.relay)
      return stop('借出物或交接桌已不可用');
    if(!await run(b,loan,'准备与交接','把'+job.resource+'送到共用桌'))return stop('还没交到共用桌');
    const seen=await observe(()=>{
      const obj=find(a,loan.item);
      return obj?.support===g.relay&&supports(obj,'pick_up')&&obj;
    });
    const target=find(a,g.item);
    if(!seen||
       (g.need==='water'?!(target?.dry&&seen.servings>0&&seen.skills.includes('pour')):
       !(target?.latched&&opener(a.objects,target)?.id===seen.id)))
      return stop('没有看清交接物或目标已改变');
    const use=g.need==='water'?{kind:'irrigate',item:seen.id,from:g.relay,to:g.relay,plant:g.item}:{...g,kind:'inspect',borrowed:seen.id};
    if(!await run(a,use,'分工执行',job.work+'，归还借用物品'))return stop('操作尚未完成');
    if(!await observe(()=>find(b,loan.item)?.support===loan.to)||!await run(b,{kind:'transport',item:loan.item,from:loan.to,to:loan.from},
        '收回物品','将借出的物品放回原处'))return stop(job.finish+'，尚未收回借物');
    show('合作完成',job.finish+'，借物已收回');
    report.status='done';
    return true;
  }finally{
    a.handlingObjects=false;
    if(b){b.handlingObjects=false;b.task=false;b.status='';b.life.goal=''}
    if(signal.aborted||report.status==='pending')stop(signal.aborted?'玩家已打断':'协作中止');
  }
}
