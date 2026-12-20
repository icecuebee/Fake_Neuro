import { opportunity, needsFromSpeech, PROPOSALS } from '../brain/initiative.js';
import { waitSignal } from '../brain/waiting.js';
import { reliableGesture } from '../brain/interpret.js';

const yes=/^(好啊?|好的|可以[啊呀]?|行[啊呀]?|嗯+|没问题|同意|当然可以|麻烦你了)[。！!，,~～ ]*$/;

// 使用单调时钟。需求随前台游戏时间积累，输入和发言权始终优先于后台决定。
export function createInitiative({observe,choose,speak,display,now=()=>performance.now()/1000}){
  let enabled=false,online=false,thirst=35,quiet=null,next=0,lastTick=0,signal=null;
  let request=null,pending=null,cue=null,last=null,used=0,blocked=false,topic=null;
  const tried=new Set();
  const spoken=new Set();
  function snapshot(){
    return {enabled,thirst:Math.floor(thirst),pending:pending&&{...pending},last:last&&{...last},
      status:signal,blocked,used,online,cue:cue?.kind??null};
  }
  function report(message){
    signal=message;
    display?.(snapshot());
  }
  function interrupt(){
    quiet=null;
    if(request){
      request.abort();request=null;
      report('场景或输入改变，已撤销未说出的提议');
    }
  }
  function clear(message='场景已变化'){
    interrupt();
    pending=null;
    if(enabled)report(message);
  }
  function reset(){
    clear();
    spoken.clear();thirst=35;next=0;last=null;cue=null;topic=null;blocked=false;tried.clear();
    report(enabled?'新对话，等待合适时机':'未启用');
  }
  function enable(on,isOnline){
    if(on && !enabled)for(const kind of tried)if(!spoken.has(kind))tried.delete(kind);
    clear();enabled=!!on;online=!!isOnline;lastTick=now();used=0;
    report(!on?'未启用':blocked?'尊重之前的拒绝，本次会话不再主动询问':'等待安静的交流时机');
  }
  function setThirst(value){
    if(!Number.isFinite(value))return;
    clear('需求已更新');
    thirst=Math.min(100,Math.max(0,value));
    report(enabled?'等待合适时机':'未启用');
  }
  function current(o,v,t){
    const live=opportunity(v,thirst,cue?.until>t?cue.kind:null);
    return live && live.target===o.target && live.holder===o.holder &&
      live.options.filter(k=>!spoken.has(k)).join()===o.options.join() && live.relation===o.relation &&
      live.mood.state===o.mood.state && live.mood.intensity===o.mood.intensity;
  }
  async function consider(o){
    const own=request=new AbortController();
    used++;
    for(const k of o.options)tried.add(k);
    report('正在考虑是否开口');
    const timeout=setTimeout(()=>{if(request===own){interrupt();report('等待模型超时，保持安静');}},18000);
    try{
      const d=await choose(o,own.signal);
      if(request!==own || !enabled)return;
      const v=observe(),t=now();
      if(v.busy || !current(o,v,t))return report('现场已变化，放弃这次提议');
      last={...d,opportunity:o};
      if(d.choice==='wait')return report(d.reason);
      if(!speak(last))return report('玩家或其他动作优先');
      spoken.add(d.choice);
      pending={kind:d.choice,target:o.target,holder:o.holder,direction:o.direction,until:t+35};
      next=t+45;
      report('等待回应 · '+PROPOSALS[d.choice].label);
    }catch{
      if(request===own)report('主动决策失败，保持安静');
    }finally{
      clearTimeout(timeout);
      if(request===own)request=null;
    }
  }
  function update(){
    if(!enabled)return;
    const t=now(),dt=t-lastTick;
    if(dt<0.16)return;
    lastTick=t;
    const v=observe();
    if(!v.hidden)thirst=Math.min(100,thirst+Math.min(dt,0.5)*0.5);
    if(cue && t>=cue.until)cue=null;
    if(pending){
      if(t>=pending.until || !v.clear || !v.objects.some(o=>o.id===pending.target&&o.holder===pending.holder))
        clear('等待结束，不自动追问');
      return;
    }
    if(blocked || online && used>=1 && !request || t<next)return;
    const o=opportunity(v,thirst,cue?.kind);
    if(!o || v.busy || v.hidden){
      if(request || quiet)interrupt();
      if(!o && !last && !used)report('等待可见的杯子、合适站位和需求');
      return;
    }
    if(request || o.options.every(k=>tried.has(k)))return;
    o.options=o.options.filter(k=>!spoken.has(k));
    const key=[o.target,o.holder,...o.options].join('/');
    if(quiet===null || key!==topic){quiet=t;topic=key;report('观察中，等待对话空档');}
    if(t-quiet>=3){quiet=null;void consider(o);}
  }
  // 只能把短答与同一只杯子、同一持有人和新测到的伸手配对。文字同意不代替骨骼。
  function respond(text,g,presence,world){
    if(!enabled)return null;
    interrupt();
    const t=now();
    const seen=reliableGesture(g,presence);
    const signs=seen?(g.sequence??[g.sem]):[];
    const signal=waitSignal(text,signs);
    const refuses=signal==='stop';
    if(pending && refuses || /别再问|不要打扰|别打扰|不许再问|不要再问/.test(text)){
      blocked=true;cue=null;pending=null;
      report('玩家已拒绝，本次会话不再主动询问');
      return {declined:true};
    }
    if(pending){
      const active=pending;
      const same=t<active.until && world.objects.some(o=>o.id===active.target&&o.holder===active.holder);
      if(same && yes.test(text) && !g){
        report('已口头回应，仍需伸手并确认');
        return {verbal:true};
      }
      if(same && (signal==='pause' || signal==='ready' || !g || signs.length===1 && signs[0]==='nod')){
        report('保持动作，仍在等待对方确认');
        return null;
      }
      pending=null;
      if(same && signs.at(-1)==='reach_out' && world.hand?.toward>=0.32 && yes.test(text)){
        report('已看清回应，交由对话和交接系统复核');
        return {...active,confirmed:true};
      }
      report('提议已结束');
    }
    if(text){
      const kind=needsFromSpeech(text);
      cue=kind?{kind,until:t+45}:null;
      if(refuses)next=t+45;
    }
    return null;
  }
  // 无对白的实时摇头也能中止等待。只有拒绝可由单独动作触发，点头不能换手。
  function observeReaction(r){
    if(!enabled || !pending || r?.reason!=='ok' || r.ambiguous || r.gate?.visibility!=='clear' ||
        !r.gate.seen || !(r.conf>=0.8 && r.frames>=6) || r.sem!=='shake')return;
    blocked=true;cue=null;pending=null;
    report('玩家摇头，本次会话不再主动询问');
  }
  function finish(x){
    if(!enabled)return;
    pending=null;cue=null;next=now()+45;
    if(x.count===1 && x.finalHolder===x.to){
      report(x.to==='npc'?'已拿到杯子，尚未饮水':'杯子已交给玩家');
    }else report('交接中断，不重复催促');
  }
  return {enable,reset,setThirst,clear,interrupt,update,respond,observeReaction,finish,snapshot};
}
