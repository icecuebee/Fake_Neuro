import {useState,useRef,useEffect} from "react";
import {canSampleSemantics,currentActions} from "../src/hooks/use-motion-sampler";
import {summarize} from "../src/lib/fusion";
const origin="http://127.0.0.1:5178";

export function AutoSend({voiceOnly=false}:{voiceOnly?:boolean}){
  const [phase,setPhase]=useState("idle");
  const [duration,setDuration]=useState(5);
  const [left,setLeft]=useState(5);
  const locked=useRef(false);
  const [on,setOn]=useState(false);
  const [seconds,setSeconds]=useState(4);
  const [source,setSource]=useState("连接中");
  const [status,setStatus]=useState("已暂停");
  const delay=useRef(4000);
  const recent=useRef({actions:[] as string[],until:0});
  const state=useRef({seen:0,ready:false,waiting:"",sentAt:0,last:"",trial:"",since:0,next:0});
  useEffect(()=>{
    const s=state.current;
    let pending="",finished="",timer=0,countdown=0,submitted=0;
    function reset(message:string){
      pending="";locked.current=false;clearTimeout(timer);clearInterval(countdown);
      setPhase("idle");setStatus(message);window.dispatchEvent(new Event("voice-finished"));
    }
    function update(e:Event){
      const next=(e as CustomEvent).detail;
      clearInterval(countdown);
      locked.current=true;setOn(false);setPhase(next);recent.current.until=0;
      if(next==="request"){finished="";setStatus("请求麦克风")}
      if(next==="record"){
        const n=Number(document.querySelector<HTMLSelectElement>("#capture-seconds")?.value||5);
        setLeft(n);setStatus(voiceOnly?"正在聆听":"听取声音和动作");
        countdown=window.setInterval(()=>setLeft(v=>Math.max(0,v-1)),1000);
      }
      if(next==="decode")setStatus(voiceOnly?"正在转写":"合并语音和动作");
      if(next==="wait"){
        setStatus("等待 NPC 回应");
        timer=window.setTimeout(()=>reset("等待超时 · 已停止"),90000);
      }
      if(next==="error")reset("未发送 · 请重试");
    }
    function sent(e:Event){
      const d=(e as CustomEvent).detail;
      pending=d.session+"/"+d.id;
      submitted=performance.now();
    }
    const cancel=()=>reset("已停止等待");
    const watch=setInterval(()=>{
      if(pending && performance.now()-submitted>6000 && performance.now()-s.seen>5000)reset("NPC 已断开，请刷新");
    },1000);
    window.addEventListener("cancel-wait",cancel);
    window.addEventListener("voice-phase",update);
    window.addEventListener("voice-sent",sent);
    const frame=()=>document.querySelector<HTMLIFrameElement>("#npc-scene")?.contentWindow;
    function receive(e:MessageEvent){
      const d=e.data;
      if(e.origin!==origin || e.source!==frame() || d?.type!=="semantic-state")return;
      const now=performance.now();
      if(d.completed)finished=d.completed;
      if(pending && d.source){
        if(d.session && !pending.startsWith(d.session+"/"))reset("服务已重启，请重试");
        else if(finished===pending && !d.responding)reset(d.failed?"本轮结束 · 请检查 NPC 状态":"本轮完成");
        else if(finished===pending)setStatus("NPC 正在回应");
        else if(d.received===pending)setStatus(d.responding?"NPC 处理中":"NPC 等待空闲");
        else if(now-submitted>8000)reset("未收到回执，请重试");
      }
      if(d.source){
        setSource(d.online?d.source:"断开");
        s.seen=now;
        if(!s.ready && d.ready)s.next=now+delay.current;
        s.ready=d.ready;
      }
      if(!s.waiting || s.waiting!==d.ticket)return;
      if(d.result==="accepted"){s.ready=false;return}
      s.waiting="";
      s.next=now+delay.current;
      if(d.result==="busy")s.last="";
      if(d.result==="failed"){setOn(false);setStatus("回应失败 · 已暂停")}
    }
    function manual(e:Event){
      const d=(e as CustomEvent).detail;
      if(locked.current)return;
      if(d.kind==="motion"){
        if(!s.waiting && s.ready && canSampleSemantics())recent.current={actions:d.actions.filter((a:string)=>!/嘴唇微张|张开嘴|张嘴/.test(a)),until:performance.now()+Math.min(5000,delay.current+250)};
        return;
      }
      recent.current.until=0;
      s.last=[...d.actions].sort().join("，");
      s.next=performance.now()+delay.current;
    }
    window.addEventListener("message",receive);
    window.addEventListener("player-input",manual);
    return ()=>{clearInterval(watch);window.removeEventListener("cancel-wait",cancel);clearTimeout(timer);clearInterval(countdown);window.removeEventListener("voice-phase",update);window.removeEventListener("voice-sent",sent);window.removeEventListener("message",receive);window.removeEventListener("player-input",manual)};
  },[]);
  useEffect(()=>{
    if(!on)return;
    const s=state.current;
    s.next=performance.now()+delay.current;
    recent.current.until=0;
    const timer=setInterval(()=>{
      const now=performance.now();
      if(locked.current)return;
      if(s.waiting && now-s.sentAt>60000){
        s.waiting="";setOn(false);setStatus("等待超时 · 已暂停");return;
      }
      if(now-s.seen>1600 || !s.seen){setStatus("等待连接");return}
      if(s.waiting || !s.ready){recent.current.until=0;setStatus("等待 NPC 回应");return}
      if(!canSampleSemantics()){recent.current.until=0;setStatus("暂缓采集");return}
      const live=currentActions().filter(a=>!/嘴唇微张|张开嘴|张嘴/.test(a));
      const actions=[...(live.length?live:now<recent.current.until?recent.current.actions:[])].sort();
      const key=actions.join("，");
      if(s.trial!==key){s.trial=key;s.since=now}
      if(!key && now-s.since>900)s.last="";
      if(!key || key===s.last){setStatus("等待新动作");return}
      if(now<s.next || now-s.since<180){
        setStatus(Math.max(1,Math.ceil((s.next-now)/1000))+" 秒后发送");return;
      }
      const target=document.querySelector<HTMLIFrameElement>("#npc-scene")?.contentWindow;
      if(!target)return;
      const guess=summarize("",actions,null,[],"本地规则",null).interpretation;
      const observation="玩家"+key+"。"+(guess?"推测："+guess:"");
      recent.current.until=0;
      s.waiting=crypto.randomUUID();s.sentAt=now;s.last=key;
      target.postMessage({type:"semantic-turn",ticket:s.waiting,observation,at:Date.now()},origin);
      setStatus("等待 NPC 回应");
    },120);
    return ()=>clearInterval(timer);
  },[on,seconds]);
  return <div id="auto-send">
    <div className="one-shot">
      <button disabled={phase==="request" || phase==="decode"} onClick={()=>phase==="wait"?window.dispatchEvent(new Event("cancel-wait")):document.getElementById("voice-record")?.click()}>
        {phase==="wait"?"停止等待":phase==="record"?"结束并发送 · "+left+"s":phase==="idle"?"听一轮":"处理中…"}
      </button>
      <select id="capture-seconds" aria-label="单轮采集时长" value={duration} disabled={phase!=="idle"} onChange={e=>setDuration(Number(e.target.value))}>
        {[3,5,8,12].map(n=><option key={n} value={n}>{n} 秒</option>)}
      </select>
      <span>{source} · {status==="已暂停"?"点击开启麦克风":status}</span>
    </div>
    {!voiceOnly && <><button disabled={phase!=="idle"} aria-pressed={on} onClick={()=>{setOn(!on);setStatus(on?"已暂停":"等待新动作")}}>{on?"暂停发送":"自动发送语义"}</button>
    <select aria-label="发送间隔" value={seconds} onChange={e=>{delay.current=Number(e.target.value)*1000;setSeconds(Number(e.target.value))}}>
      {[2,4,6,10,15,30].map(n=><option key={n} value={n}>{n} 秒</option>)}
    </select>
    <small>仅动作循环</small></>}
  </div>;
}
