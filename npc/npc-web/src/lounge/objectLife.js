import {opener,pursue} from './skillPlan.js';
import {sip} from './life.js';

// Candidates use ONLY this resident's current observations and own state.
// No world lookup, notebook report, hidden occupancy, or other resident's needs.
export function objectGoal(a){
  const {life:l,mind:m,move,objects}=a;
  if(l.objectDelay>0||m.boundary||move?.phase||move?.crouched||move?.seated||
     objects.some(o=>o.holder==='npc'))return null;
  const can=(o,k)=>o.possible.includes(k);
  if(m.energy<.32||m.state==='tired'){
    const seat=objects.find(o=>o.use==='rest'&&can(o,'sit')&&!o.occupied);
    return seat?{kind:'rest',score:65,item:seat.id,reason:'累了，坐到'+seat.name+'上休息一会儿'}:null;
  }
  if(m.rest>0||['guarded','hesitant'].includes(m.state))return null;
  const choices=[];
  const shared=objects.find(t=>t.relay);
  const relay=shared&&can(shared,'support')?shared:null;
  for(const o of objects){
    if(o.dry&&o.type==='planter'&&m.energy>.4&&m.trust>=.4&&m.state!=='shy'){
      const cup=objects.find(v=>v.servings>0&&v.skills.includes('pour')&&can(v,'pick_up')&&
        objects.some(t=>t.id===v.support&&t.type==='table'&&!t.relay));
      if(cup)choices.push({kind:'irrigate',item:cup.id,plant:o.id,from:cup.support,to:cup.support,score:11,reason:'用杯里的水给'+o.name+'浇水，再放回杯子'});
      else if(relay)choices.push({kind:'help',need:'water',item:o.id,relay:relay.id,score:11,reason:'想浇花，没看见能直接用的水，请同伴帮忙'});
      continue;
    }
    if(o.container&&o.support&&m.energy>.48&&m.trust>=.4&&m.state!=='shy'){
      // A stopped loan on the shared table isn't an invitation to take the tool.
      const tool=o.latched&&opener(shared?objects.filter(v=>v.support!==shared.id):objects,o);
      if(o.latched&&!tool&&!relay)continue;
      const dest=objects.find(t=>t.type==='table'&&t.receives&&t.id!==o.support);
      if(!dest)continue;
      const outside=objects.find(v=>v.support===dest.id&&v.type===dest.receives);
      const store=!!outside;
      if(!store&&(!can(dest,'support')||l.inspected===o.id))continue;
      if(o.latched&&!tool){
        if(o.requires==='magnetic'&&!store)choices.push({kind:'help',need:o.requires,item:o.id,from:o.support,to:dest.id,
          relay:relay.id,score:9,reason:'想开盒子，没看见合适的磁吸棒，请同伴帮忙'});
        continue;
      }
      choices.push({kind:store?'store':'inspect',score:store?10:7,item:o.id,from:o.support,to:dest.id,
        reason:tool?'用磁吸棒打开'+o.name+'查看，挑合适的东西展示，工具失效就换一根':store?'把'+outside.name+'收进'+o.name+'，再合上盖子':
          '看看'+o.name+'里面，若有合适的东西就取出放到'+dest.name+'上'});
      continue;
    }
    if(!can(o,'pick_up')||!o.support)continue;
    const source=objects.find(t=>t.type==='table'&&t.id===o.support);
    if(!source||source.relay)continue;
    const common={item:o.id,from:source.id,hands:o.hands};
    if(o.use==='drink'&&(o.servings>0||o.refillable)&&l.thirst>=65){
      const chain=o.refillable&&o.servings<=1;
      if(chain&&!o.servings&&!objects.some(v=>can(v,'refill'))&&objects.some(v=>v.failed&&v.type==='dispenser'))continue;
      choices.push({...common,kind:'drink',score:l.thirst-60,to:source.id,
        chain,reason:chain?(o.servings?'喝最后一口水，找水续杯，再把杯子放回去':'杯子空了，找水接一杯喝，再放回去'):
          '口渴了，用'+o.name+'喝一口水，再放回'+source.name});
    }
    if(o.use==='tidy'&&source.receives!==o.type&&m.energy>.48&&m.trust>=.4&&m.state!=='shy'){
      const dest=objects.find(t=>t.type==='table'&&t.receives===o.type&&can(t,'support'));
      if(dest)choices.push({...common,kind:'tidy',score:['eager','excited'].includes(m.state)?9:3,
        to:dest.id,reason:'腾出'+source.name+'，'+(o.hands===2?'双手捧起':'单手拿起')+o.name+'放到'+dest.name});
    }
  }
  return choices.sort((x,y)=>y.score-x.score)[0]??null;
}
export function sameGoal(x,y){
  return !!x&&!!y&&['kind','item','from','to','chain','need','plant','relay','supply'].every(k=>x[k]===y[k]);
}

export async function useObject(a,goal,{pair,refresh,moveFor,signal,log,book}){
  const l=a.life;
  refresh();
  if(signal.aborted||!sameGoal(goal,objectGoal(a))){
    if(!signal.aborted)log(null,a.name+' · 情况变了，先停一下。');
    return false;
  }
  const {item,from,to,kind}=goal;
  if(goal.chain||['inspect','store','irrigate'].includes(kind))
    return pursue(a,goal,{pair,refresh,signal,log,book});
  if(kind==='rest'){
    l.goal='走去休息';
    const result=await moveFor(a,'sit','',signal,item);
    if(!result.ok||!a.move.seated||signal.aborted)return false;
    l.restSeat=item;
    return true;
  }
  l.goal=kind==='drink'?'取杯喝水':'整理桌面';
  const pick=await pair.handle(a,{verb:'pick_up',item,table:from,
    sip:kind==='drink'?gap=>{sip(a,gap);if(book)book.drank=true;log(null,a.name+' · 喝了一口水。')}:undefined},signal);
  if(signal.aborted||!pick.ok)return false;
  // A freshly seen free support is required even for returning to the old desk.
  refresh();
  const held=a.objects.find(o=>o.id===item&&o.holder==='npc'&&o.possible.includes('put_down'));
  const free=id=>a.objects.find(o=>o.id===id&&o.type==='table'&&o.possible.includes('support'));
  const dest=free(to)??free(from);
  if(!held||!dest){log(null,a.name+' · 看不清可用桌面，先拿在手里。');return false}
  l.goal='放到'+dest.name;
  const placed=await pair.handle(a,{verb:'put_down',item,table:dest.id},signal);
  return placed.ok&&dest.id===to&&(kind!=='drink'||pick.drank===true);
}
