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
// Knowledge belongs to the observer. Reports never grant direct sight.
export function createNotebook(){
  const facts=new Map();
  return {
    see(id,where){facts.set(id,{where,source:'self'});},
    hear(id,where,source){facts.set(id,{where,source});},
    recall(id){return facts.get(id);},
    clear(){facts.clear();}
  };
}

/** Kept per listener. Named speech is distinct from the player's own turns. */
export function createExperience(style){
  const mind=disposition(style),notebook=createNotebook(),history=[];
  return {mind,notebook,history,
    remember(name,text){
      history.push(JSON.stringify([name,text.slice(0,240)]));
      if(history.length>8)history.shift();
    },
    reset(){
      Object.assign(mind,disposition(style));
      notebook.clear();
      history.length=0;
    }
  };
}
