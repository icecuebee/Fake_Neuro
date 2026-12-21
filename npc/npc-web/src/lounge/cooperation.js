import {anchor,reconsider} from './resume.js';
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
  const book=io.book??{};
  let b,loan=book.loan;
  const water=g.need==='water';
  const cupOnDesk=who=>who.objects.find(o=>o.support===g.relay&&o.skills?.includes('pour')&&supports(o,'pick_up'));
  const emptyHere=()=>water&&cupOnDesk(a)?.servings===0;
  const offerNow=()=>{
    const normal=offerFor(b,g.need);
    if(normal||!water||!willing(b))return normal;
    const cup=cupOnDesk(b);
    if(cup?.id===book.loan?.item&&cup&&cup.servings===0&&cup.refillable&&b.objects.some(t=>supports(t,'refill')))
      return {...book.loan,from:g.relay};
    return null;
  };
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
  const ready=()=>sameGoal(g,objectGoal(a))||
    !!book.loan&&emptyHere()&&willing(a)&&find(a,g.item)?.dry;
  async function talk(who,role,proposal,text,heard='',decline=false){
    show(role,who.name+' 正在考虑');
    while(who.phone&&who.phone.mode!=='pocket'&&!signal.aborted)await pause(35);
    if(signal.aborted)return {};
    const request=role==='求助';
    const line=decline?{text,decision:'decline'}:await decide(who,signal,text,
      '这是一次同伴协作，玩家没有发言。当前阶段为'+role+'。'+(heard?'你听到同伴说'+JSON.stringify(heard)+'。':'')+
      '现在由你独立决定是否'+proposal+'。必须给 utterance.execution 对象，例如 {"decision":"act","order":"before","wait":false}。愿意选 act，不愿选 decline。wait 只代表要玩家发言，交接由同伴完成，不需要玩家发言。',
      '只说一句与决定一致的短台词。'+(request?'愿意时请明确向同伴借'+job.resource+'，点明共用桌。':
      '愿意就用肯定句明确你承担的步骤，点明共用桌，别提问。')+'不要假装已完成，不猜同伴看见了什么，不替别人决定。utterance.body 给 []。',{handoff:role==='确认分工'});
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
    anchor(io.book,who);
    const ok=await pursue(who,goal,io);
    report.legs.push({id:who.id,kind:goal.kind,ok,steps:who.life.steps.slice()});
    refresh();
    return ok&&!signal.aborted;
  }
  try{
    a.handlingObjects=true;
    if(!job)return stop('没有匹配的技能');
    const retry=!!book.attempts;
    if(loan){
      b=actors.find(x=>x.id===book.peer);
      if(!b)return stop('同伴暂时不在场');
      b.task=true;b.handlingObjects=true;
      if(!willing(a)||!willing(b))return stop('先照顾自己的状态');
    }
    let stage=book.stage,source=g.relay;
    // A participant only knows its own commitments and the shared desk it sees.
    // Losing sight is not evidence that someone took or used an object.
    if(stage==='work'){
      const own=find(a,loan.item),target=find(a,g.item);
      if(!target)return stop('看不清原来的目标');
      const finished=water?!target.dry:!target.latched;
      // It is still the agreed cup if seen on another table. Its new support
      // must be visible too; do not discover it via the helper's inventory.
      if(water&&!finished&&own?.servings>0&&supports(own,'pick_up')&&
          find(a,own.support)?.type==='table'&&supports(find(a,g.relay),'support'))
        source=own.support;
      if(!finished&&own?.holder!=='npc'&&(own?.support!==source||emptyHere())){
        if(!ready())return stop('交接处暂时不可用');
        stage=null;
      }
    }
    if(stage==='deliver'&&find(b,loan.item)?.support===g.relay&&(!water||find(b,loan.item).servings>0))
      stage=book.stage='work';
    if(stage==='deliver'&&find(b,loan.item)?.holder!=='npc')stage=null;
    const renegotiate=!stage;
    if(renegotiate){
      if(!await observe(ready))return stop('需求或环境已经改变');
      const empty=emptyHere();
      const ask=await talk(a,'求助',empty?'请同伴给共用桌上的空杯续水，再送回共用桌':
        (book.attempts?'重新为':'为')+job.work+'请同伴把'+job.resource+'送到共用桌',
        empty?'共用桌上的杯子空了，能帮我接点水再放回来吗？':
        (book.attempts?'我还想':'我想')+job.work+'，能借我'+job.resource+'放在共用桌上吗？');
      if(!ask.ok)return stop(ask.text?'这次没有确定借用计划':'求助已中止');
      const heard=actors.find(x=>x!==a&&ask.listeners.has(x.id));
      if(!heard)return stop('没有同伴听见求助');
      b=heard;
      b.task=true;b.handlingObjects=true;b.life.goal='考虑能否帮忙';
      loan=await observe(offerNow);
      if(signal.aborted)return false;
      const supply=loan?.supply?(find(b,loan.item).servings?'把已有的水杯':'接水后把水杯'):'把'+job.resource;
      const offer=await talk(b,'提议分工',supply+'放到共用桌，提议对方用完放回桌上、自己再收回',
        loan?'我把'+job.resource+'放到共用桌，你用完放回去，我来收。':'我现在帮不上忙。',ask.text,!loan);
      if(!offer.ok||!offer.listeners.has(a.id))return stop('双方没有达成分工');
      const agree=await talk(a,'确认分工','接受在共用桌交接，自己负责'+job.work+'，用完放回共用桌',
        '好，我来'+job.work+'，用完放回共用桌。',offer.text);
      if(!agree.ok||!agree.listeners.has(b.id))return stop('没有互相确认');
      if(!await observe(ready))return stop('求助者的需求或可见工作区已改变');
      if(!await observe(()=>sameGoal(loan,offerNow()))||loan.to!==g.relay)
        return stop('借出物或交接桌已不可用');
      book.home=loan.from===g.relay?book.home:loan.from;
      book.loan=loan;book.peer=b.id;book.skill=null;
      stage=book.stage='deliver';
    }
    const approve=async(who,proposal)=>{
      if(!retry||renegotiate)return true;
      show('重新评估',who.name+' · '+proposal);
      return reconsider(who,proposal,io);
    };
    if(stage==='deliver'){
      if(!await approve(b,'继续把手里的物品送到共用桌'))return stop(book.detail);
      if(!await run(b,loan,'准备与交接','把'+job.resource+'送到共用桌'))return stop('还没交到共用桌');
      stage=book.stage='work';
      io.delivered?.();
      if(signal.aborted)return false;
    }
    if(stage==='work'){
      const target=find(a,g.item);
      if(!target)return stop('看不清原来的目标');
      const held=find(a,loan.item)?.holder==='npc';
      const done=water?!target.dry:!target.latched&&a.objects.some(o=>o.support===g.to&&o.type===target.accepts);
      if(!done||held){
        const needsTool=water?target.dry:target.latched;
        if(needsTool&&!held){
          const seen=await observe(()=>{
            const obj=find(a,loan.item);
            return obj?.support===source&&supports(obj,'pick_up')&&obj;
          });
          const target=find(a,g.item);
          if(!seen||
             (g.need==='water'?!(target?.dry&&seen.servings>0&&seen.skills.includes('pour')):
             !(target?.latched&&opener(a.objects,target)?.id===seen.id)))
            return stop('没有看清交接物或目标已改变');
        }
        const use=!water?{...g,kind:'inspect',borrowed:loan.item}:
          {kind:done?'transport':'irrigate',item:loan.item,from:source,to:g.relay,plant:done?undefined:g.item};
        const action=source!==g.relay?'改从'+find(a,source).name+'取杯浇花，再放回共用桌':done?'把手里的借物放回共用桌':!needsTool?'继续开盒展示，收好借用的工具':
          '继续'+job.work+'，用完把借物放回共用桌';
        if(!await approve(a,action))return stop(book.detail);
        if(water&&!done&&(!find(a,g.item)?.dry||!find(a,loan.item)?.servings))
          return stop('用水条件发生变化，先不浇');
        if(!await run(a,use,'分工执行',action))return stop('操作尚未完成');
      }
      stage=book.stage='return';
    }
    const item=await observe(()=>find(b,loan.item));
    if(!item)return stop('没有看到借出的物品');
    if(item.support!==book.home){
      if(item.holder!=='npc'&&(!supports(item,'pick_up')||find(b,item.support)?.type!=='table'))
        return stop('没有看到可以收回的借物');
      const home=find(b,book.home);
      if(!supports(home,'support'))return stop('原来的放置位置不可用');
      if(!await approve(b,'把借出的'+item.name+'收回'+home.name))return stop(book.detail);
      if(!await run(b,{kind:'transport',item:loan.item,from:item.support??loan.to,to:home.id},
          '收回物品','将借出的物品放回原处'))return stop(job.finish+'，尚未收回借物');
    }
    show('合作完成',job.finish+'，借物已收回');
    report.status='done';
    return true;
  }finally{
    a.handlingObjects=false;
    if(b){b.handlingObjects=false;b.task=false;b.status='';b.life.goal=''}
    if(signal.aborted||report.status==='pending')stop(signal.aborted?'玩家已打断':'协作中止');
  }
}
