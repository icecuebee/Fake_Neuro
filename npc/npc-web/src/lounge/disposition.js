import {MIND_NAMES} from '../plan/mind.js';

const clamp=x=>Math.max(0,Math.min(1,x));
export function disposition(style){
  return {state:style==='活泼'?'eager':'calm',energy:1,trust:style==='活泼'?.68:.56,
    rest:0,boundary:false,last:'',reason:'刚到房间',observation:'',lastTopic:'',turns:0};
}
export function feeling(m){return MIND_NAMES[m.state]||'平静';}
export function recover(m,dt){
  m.energy=clamp(m.energy+dt*.012);
  m.rest=Math.max(0,m.rest-dt);
  if(!m.rest&&m.energy>.57&&['hesitant','tired','guarded'].includes(m.state)&&!m.boundary)m.state='calm';
}
export function react(m,event){
  if(event==='stop'){
    m.state='guarded';m.trust=clamp(m.trust-.16);m.rest=22;m.boundary=true;
    m.reason='听到明确的停止请求';
  }else if(event==='invite'){
    m.state='eager';m.rest=0;m.boundary=false;m.trust=clamp(m.trust+.09);m.reason='听到友善邀请';
  }else if(event==='blocked'){
    m.state='hesitant';m.rest=8;m.reason='刚才的互动没有完成';
  }else if(event==='success'){
    m.state='excited';m.trust=clamp(m.trust+.085);m.energy=clamp(m.energy-.13);m.reason='刚完成了一次配合';
  }else if(event==='speak'){
    m.energy=clamp(m.energy-.105);m.turns++;
    if(m.energy<.2){m.state='tired';m.rest=18;}
  }
}
export const proposals={
  near:['我们靠近一点聊，好吗？','好，走近一点吧。'],
  give:['我把杯子递给你，好吗？','好，我来接。'],
  shake:['要不要握个手？','好呀，来握手吧。'],
  five:['来击个掌怎么样？','好，来吧！']
};
export function consent(m,view,kind){
  if(m.boundary||m.rest>0||['tired','guarded','hesitant','shy'].includes(m.state))return '我想先安静一会儿。';
  if(!view.seen)return '我还看不到你，先别动。';
  if(view.sitting)return '等我站好再说吧。';
  if(view.occupied&&kind!=='near')return '我手上还拿着东西。';
  if(m.trust<.46&&['shake','five'].includes(kind))return '我还不太习惯身体接触。';
  if(m.energy<.29)return '我先歇一下。';
  return '';
}

// No shared transforms or other people's private state enter the choice.
export function decide(m,v,turn){
  if(m.boundary||m.rest>0||m.energy<.19||m.state==='guarded'||m.state==='tired')return {kind:'quiet',why:'想休息一会儿'};
  if(turn&&!v.heard)return {kind:'quiet',why:'没听到上一句'};
  if(!turn&&!v.seen)return {kind:'quiet',why:'还没有看到对方'};
  const choices=[['talk',.34+(v.question?.32:0)+(m.state==='eager'?.1:0),'想接着聊']];
  if(turn&&!v.question&&turn>=3)choices.push(['quiet',.2+turn*.1+(1-m.energy)*.35,'给对方留出空闲']);
  if(v.seen&&!v.sitting&&!v.low&&!m.boundary&&!['hesitant','shy'].includes(m.state)&&m.energy>.34){
    if(v.distance>1.45)choices.push(['near',.61,'相隔较远，想靠近说话']);
    if(v.cup&&!v.peerHolding&&(m.last!=='give'||v.request)&&m.trust>.4)
      choices.push(['give',v.request?1.5:v.occupied?.71:.85,'我能看到杯子，想递给对方']);
    if(!v.occupied&&!v.peerHolding&&m.trust>.46){
      choices.push(['five',v.raised?1.32:m.state==='excited'?.80:.37,'看到抬手或想庆祝']);
      choices.push(['shake',m.trust*(v.distance<1.3?1.05:.68),'愿意靠近打招呼']);
    }
  }
  for(const c of choices){
    if(c[0]===m.last&&c[0]!=='talk'&&!(c[0]==='give'&&v.request))c[1]-=.65;
    if(turn>=2&&c[0]!=='quiet'&&c[0]!=='talk')c[1]-=.55;
  }
  const [kind,,why]=choices.sort((a,b)=>b[1]-a[1])[0];
  return {kind,why};
}
