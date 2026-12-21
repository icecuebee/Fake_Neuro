import {compose,pursue} from './skillPlan.js';
import {objectGoal} from './objectLife.js';

// A session-local bookmark. Never serialize the controller's book into a prompt.
// The actor remembers its own intent, completed contacts and place of approach.
export function taskName(g){
  return g?.need==='water'?'借杯浇花':g?.need==='magnetic'?'借棒开盒':
    ({drink:'喝水',irrigate:'浇花',rest:'休息',tidy:'整理桌面',inspect:'开盒展示',store:'收纳合盖'})[g?.kind]??'做饭';
}
export function bookmark(a,goal){
  return {actor:a.id,goal,attempts:0,decisions:[],label:taskName(goal),detail:'',due:0};
}
export function anchor(book,a){
  if(book&&a.vrm)book.approach={id:a.id,at:a.vrm.scene.position.clone()};
}
export function canResume(a,rest=false){
  const m=a.mind;
  return !m.boundary&&!m.rest&&!a.move?.phase&&!a.move?.seated&&!a.move?.crouched&&
    (rest||m.energy>=.32&&!['tired','guarded','hesitant'].includes(m.state));
}

export async function reconsider(a,proposal,{book,decide,speak,refresh,signal,pause}){
  if(signal.aborted)return false;
  book.detail=a.name+' · 重新考虑'+proposal;
  while(a.phone&&a.phone.mode!=='pocket'&&!signal.aborted)await pause(40);
  if(signal.aborted)return false;
  refresh();
  const reply=await decide(a,signal,'我打算'+proposal+'。',
    '这是你自己被打断的生活任务。前一轮对话已结束，玩家没有新发言。现在由你独立决定是否'+proposal+
    '。必须填写 utterance.execution，例如 {"decision":"act","order":"before","wait":false}。愿意选 act，不愿选 decline，需要问清选 ask。',
    '请务必在 utterance 内提供 execution 对象，愿意现在执行用 act，否则用 decline 或 ask。只说一句简短打算或拒绝，不假装已经做完，不替别人作决定，不猜物品去了哪里。动作由场景负责，utterance.body 给 []。');
  if(signal.aborted)return false;
  const ok=!reply.failure&&reply.decision==='act'&&!/不继续|不做|先等等|不打算|不帮|已经做完|暂缓|放弃|算了/.test(reply.text);
  book.decisions.push({id:a.id,failure:reply.failure,decision:reply.decision,ok,text:reply.text});
  book.detail=a.name+' · '+reply.text;
  await speak(a,reply.text,signal);
  refresh();
  if(!ok)book.detail=a.name+(reply.failure?' · 未获得有效决定，暂缓执行':' · 暂不继续原任务');
  return ok&&!signal.aborted;
}

const find=(a,id)=>a.objects.find(o=>o.id===id);
const free=o=>o?.possible.includes('support')&&o.type==='table'&&!o.relay;
export function soloPlan(a,book){
  const g=book.goal,o=find(a,g.item),held=o?.holder==='npc',m=book.skill??{};
  if(g.kind==='rest'){
    if(a.move?.seated||a.mind.energy>=.32&&a.mind.state!=='tired')return {done:true};
    const goal=objectGoal(a);
    return goal?.kind==='rest'?{goal,proposal:goal.reason}:null;
  }
  if(!o)return null;
  if(g.kind==='drink'||g.kind==='tidy'){
    const drank=book.drank||m.drank;
    if(!held&&(drank||g.kind==='tidy'&&o.support===g.to))return {done:true};
    if(!held){
      const goal=objectGoal(a);
      if(g.kind==='drink'&&a.life.thirst<65)return {done:true};
      return goal?.kind===g.kind?{goal,proposal:goal.reason}:null;
    }
    if(g.kind==='tidy'||g.kind==='drink'&&(!drank&&a.life.thirst<65||drank&&!g.chain)){
      const dest=[find(a,g.to),find(a,g.from),...a.objects].find(free);
      if(!dest)return null;
      return {goal:{...g,kind:'transport',to:dest.id},proposal:'把手里的'+o.name+'放到'+dest.name};
    }
  }
  if(g.kind==='irrigate'&&!held&&find(a,g.plant)?.dry===false)return {done:true};
  const path=compose(a.objects,g,m);
  if(!path)return null;
  if(!path.length)return {done:true};
  const proposal={refill:'去接水',sip:'喝水',put_down:'放回手里的物品',open:'继续打开盒盖',
    close:'把盒盖合好',pour:'继续浇花',release:'用磁吸棒打开搭扣'}[path[0].verb]??'继续'+taskName(g);
  return {goal:g,proposal};
}
export async function resumeSolo(a,io){
  const {book,signal,moveFor}=io;
  const plan=soloPlan(a,book);
  if(plan?.done){book.unneeded=true;book.detail='已无需重复操作';return true}
  if(!plan){book.detail='没有看到合适的物品或放置点，先等一等';return false}
  if(!await reconsider(a,plan.proposal,io))return false;
  const verified=soloPlan(a,book);
  if(verified?.done)return true;
  if(!verified||verified.proposal!==plan.proposal||verified.goal.item!==plan.goal.item||
      verified.goal.to!==plan.goal.to||!canResume(a,plan.goal.kind==='rest')){
    book.detail='情况再次变化，暂停执行';return false;
  }
  const g=verified.goal;
  if(g.kind==='rest'){
    const r=await moveFor(a,'sit','',signal,g.item);
    if(r.ok&&a.move.seated&&!signal.aborted){a.life.restSeat=g.item;return true}
    return false;
  }
  anchor(book,a);
  return pursue(a,g,io);
}
