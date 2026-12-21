import {Vector3} from 'three';
import {decide,proposals,consent,react} from './disposition.js';
import {considerInvitation,perceived,topic,respond,context,remember} from './social.js';
import {fallbackPlan} from '../brain/index.js';
import {compilePlayerGesture} from '../compile/playerGesture.js';
import {runInteraction} from '../motion/turn-order.mjs';

// This scene chooses participants and invitations. The shared runner handles
// consent, timing and cancellation; pair.run owns only the physical exchange.
export function createConversation({actors,world,pair,media,perform,log,now,pause}){
  let round=0;
  function outlook(a,b){
    const entry=perceived(a,b.id);
    const seen=!!entry?.seen;
    const head=seen?b.rig.getHeadWorld(new Vector3()):null;
    const low=head&&head.y<b.standingHeight*.82;
    const raised=seen&&now()<(a.raisedUntil??0);
    const holder=a.sees?world.get('cup').holder:null;
    const view={seen,distance:entry?.distance,raised,low,sitting:a.move?.seated||a.move?.crouched,
      occupied:pair.carrying(a),peerHolding:holder===b.id,
      cup:holder===a.id||!pair.carrying(a)&&a.sees&&world.items.has(holder)};
    a.mind.observation=!seen?'看不见对方':low?'对方坐着或蹲着':raised?'对方抬起了右手':
      view.peerHolding?'对方手里拿着杯子':view.distance<1.3?'对方就在身边':'对方在远处';
    return view;
  }
  return async function converse(request,continuous,initiator,signal){
    const [left,right]=actors;
    let first=round%2?right:left;
    if(initiator)first=initiator;
    if(!initiator&&(request==='give'||continuous)){
      const giver=actors.find(a=>outlook(a,a===left?right:left).cup&&
        (!continuous||!pair.carrying(a))&&!a.mind.rest&&!a.mind.boundary);
      if(giver)first=giver;
    }
    const second=first===left?right:left;
    const choice=topic(first,second,round++);
    const pauseTurn=async ms=>{
      const end=now()+ms/1000;
      while(!signal.aborted&&now()<end)await pause(60);
    };
    const speak=async(a,plan,report)=>{
      const heard=await perform({a,plan,report},signal);
      if(!signal.aborted)react(a.mind,'speak');
      return heard;
    };
    try{
      let previous='',heard=false,lastAction='',turn=0;
      while(!signal.aborted&&turn<(continuous?6:2)){
        const a=turn%2?second:first,b=a===first?second:first;
        const v={...outlook(a,b),heard,question:/[?？吗呢]/.test(previous),request:/喝水|口渴|递给我/.test(previous)};
        const decision=decide(a.mind,v,turn);
        if(decision.kind==='quiet'){
          a.mind.reason=decision.why;
          if(!continuous)log(null,a.name+'暂不发言，'+decision.why+'。');
          break;
        }
        const kind=!continuous?request:(lastAction||turn===5)?'talk':decision.kind;
        a.mind.reason=kind==='talk'?'想接着聊':continuous?decision.why:'收到互动邀请';
        if(proposals[kind]){
          const refusal=consent(a.mind,{...v,occupied:kind==='give'?false:v.occupied},kind);
          if(refusal||(kind==='give'&&!v.cup)){
            log(a,refusal||'我还没有看到可以拿的杯子。');break;
          }
          const ask=fallbackPlan(1);
          ask.utterance.text=b.name+'，'+proposals[kind][0];
          if(!(await speak(a,ask)).has(b.id)||signal.aborted)break;
          const answer=fallbackPlan(2);
          const declined=consent(b.mind,outlook(b,a),kind);
          let decision=declined?'decline':'act';
          answer.utterance.text=declined||proposals[kind][1];
          if(continuous&&!declined&&media.mode==='llm'){
            b.status='考虑是否接受邀请';
            const reply=await considerInvitation(media,b,a,ask.utterance.text,'这是你们两人之间的互动，双方同意才能开始',signal);
            if(signal.aborted)break;
            decision=reply.decision;
            answer.utterance.text=reply.text;
          }
          if(decision!=='ask')answer.timeline=[{ch:'head',sem:decision==='act'?'nod':'shake',amp:'small',t0:0,dur:.65}];
          let audible=false,result;
          await runInteraction({
            actor:a.id,target:b.id,signal,current:()=>actors.includes(a)&&actors.includes(b),
            text:answer.utterance.text,valid:true,source:'local',
            execution:{decision,order:'before'},
            say:async()=>{audible=(await speak(b,answer)).has(a.id);},
            canStart(){
              if(!audible||consent(b.mind,outlook(b,a),kind))return false;
              if(a.mind.energy<.18||b.mind.energy<.18){log(null,'有人累了，这次先休息。');return false;}
              if(!outlook(a,b).seen||!outlook(b,a).seen){log(null,'两人失去了视线，暂缓互动。');return false;}
              return true;
            },
            body:kind,controller:{async execute(action){
              result=await pair.run(action,a,b,signal);
              return result.ok;
            }}
          });
          if(signal.aborted||!result)break;
          for(const person of actors){
            react(person.mind,result.ok?'success':'blocked');
            person.mind.last=kind;
            if(result.ok)remember(person,'共同经历',result.reason);
          }
          if(!result.ok||!continuous)break;
          previous=answer.utterance.text;lastAction=result.reason;heard=true;
          turn+=2;
          await pauseTurn(520);
          continue;
        }
        const opening=!turn;
        const peerTurn=opening?'你主动向'+b.name+'开启一轮简短聊天。可以参考这个话题：'+choice.ask:
          '你刚听到'+b.name+'对你说：'+JSON.stringify(previous)+'。请结合刚才的情况回应，不要重复之前的台词。';
        a.status='在想怎么说';
        const result=media.mode==='llm'?await media.think(a,'',{
          sceneContext:context(a)+'\n现在和另一位 NPC '+b.name+'对话，玩家没有发言。只说自己的一个短句和相应表情姿态。以已发生的互动为准，不要虚构物品交接或其他移动。'+lastAction,
          peerTurn,stream:false,requestBudgetMs:15000,signal
        }):null;
        if(signal.aborted)break;
        const plan=result?.source==='llm'?result.plan:fallbackPlan(1);
        let report;
        if(result?.source!=='llm'){
          if(lastAction)plan.utterance.text=lastAction.includes('杯')?'接稳了就好。你想先坐一会儿吗？':
            lastAction.includes('走近')?'这样听得更清楚了。你呢？':'刚才配合得真好！你也觉得吗？';
          else if(turn>=2)plan.utterance.text=respond(a,b,choice.kind,previous,turn);
          else plan.utterance.text=opening?choice.ask:respond(a,b,choice.kind);
          plan.timeline=[{ch:'head',sem:'nod',amp:opening?'small':'medium',t0:.1,dur:.72}];
          if(opening)report=choice.report;
        }
        if(opening&&choice.kind==='chat'&&result?.source!=='llm'&&v.seen&&!v.occupied){
          a.director.start(compilePlayerGesture('wave',31),'dialogue');
          while(!signal.aborted&&a.player.playing)await pause(65);
        }
        if(signal.aborted)break;
        previous=plan.utterance.text;lastAction='';
        heard=(await speak(a,plan,report)).has(b.id);
        if(!heard||signal.aborted)break;
        if(continuous&&/^(?:我想|我需要|请|先)?(?:停下|歇一会|休息一下|安静一会|别靠近|不想聊)/.test(previous)){
          a.mind.rest=20;a.mind.state='hesitant';break;
        }
        turn++;
        if(continuous)await pauseTurn(680);
      }
    }finally{
      first.status=second.status='';
    }
  }
}
