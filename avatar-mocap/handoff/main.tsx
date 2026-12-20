import {PlayerInput} from "../src/components/player-input";
import {createRoot} from "react-dom/client";
import {lazy,Suspense,useState,useEffect} from "react";
import "./style.css";
import {CameraWidget} from "../src/components/camera-widget";
import {SafeBoundary} from "../src/components/safe-boundary";
import {SemanticPanel} from "../src/components/semantic-panel";
import {camera,subtitles} from "../src/lib/preview";
import {submitInput} from "../src/hooks/use-motion-sampler";

import {restorePersonal} from "../src/lib/personal";
import {AutoSend} from "./auto-send";
const query=new URLSearchParams(location.search);
// Keep the portable camera page lightweight. Only a joint preview needs a webcam VRM.
const full=import.meta.env.FULL_PREVIEW &&
  (camera==="realsense" || (camera==="default" && query.get("joint")==="1"));
const joint=full && query.has("joint");
const voiceOnly=joint && query.has("voiceOnly");
if(joint) document.body.classList.add("joint");
const Stage=import.meta.env.FULL_PREVIEW ? lazy(()=>import("./stage")) : null;
function App(){
 const [status,setStatus]=useState("等待输入");
 useEffect(()=>{
 let chain=Promise.resolve();
 let capturing=false;
 function phase(e:Event){capturing=(e as CustomEvent).detail==="wait"}
 window.addEventListener("voice-phase",phase);
 function send(e:Event){
  const detail=(e as CustomEvent).detail;
  const once=joint && capturing && (detail.kind==="voice" || detail.kind==="motion");
  if(joint && detail.kind==="motion" && !once)return;
  if(once)capturing=false;
  const body=JSON.stringify(once?{...detail,oneShot:true}:detail);
  chain=chain.then(async()=>{
   const r=await fetch("/npc/v1/events",{method:"POST",headers:{"Content-Type":"application/json"},body,signal:AbortSignal.timeout(3000)});
   if(!r.ok)throw Error();
   const {id,session}=await r.json();
   if(once)window.dispatchEvent(new CustomEvent("voice-sent",{detail:{id,session}}));
   setStatus("本机接口已收 #"+id);
  }).catch(()=>{
    if(once)window.dispatchEvent(new CustomEvent("voice-phase",{detail:"error"}));
    setStatus("发送失败，请检查启动窗口");
  });
 }
 function panel(e:KeyboardEvent){
   if(!joint || !["F2","F3"].includes(e.key))return;
   e.preventDefault();
   if(!e.repeat)document.querySelector<HTMLIFrameElement>("#npc-scene")?.contentWindow?.postMessage(
     {type:"npc-panel",page:e.key==="F2"?"mock":"api"},"http://127.0.0.1:5178");
 }
 const move=(code:string,down:boolean)=>{
   if(joint)(document.getElementById("npc-scene") as HTMLIFrameElement|null)?.contentWindow?.postMessage(
     {type:"npc-move",code,down},"http://127.0.0.1:5178");
 };
 function movement(e:KeyboardEvent){
   if(!joint || !["KeyW","KeyS","KeyA","KeyD","KeyQ","KeyE","ArrowUp","ArrowDown","ShiftLeft","ShiftRight"].includes(e.code))return;
   if(e.type==="keydown" && (e.ctrlKey || e.altKey || e.metaKey || (e.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable]")))return;
   if(e.code.startsWith("Arrow"))e.preventDefault();
   move(e.code,e.type==="keydown");
 }
 const release=()=>move("clear",false);
 window.addEventListener("keydown",movement);
 window.addEventListener("keyup",movement);
 window.addEventListener("blur",release);
 window.addEventListener("keydown",panel);
 window.addEventListener("player-input",send);
 return ()=>{window.removeEventListener("keydown",movement);window.removeEventListener("keyup",movement);window.removeEventListener("blur",release);window.removeEventListener("voice-phase",phase);window.removeEventListener("keydown",panel);window.removeEventListener("player-input",send)};
 },[]);
 if(subtitles)return <SemanticPanel lite/>;
 return <>
 {joint && <iframe allow="autoplay" id="npc-scene" title="NPC 互动场景" src={query.get("scene")==="lounge"?"http://127.0.0.1:5178/lounge.html":"http://127.0.0.1:5178/"} />}
 {voiceOnly ? <aside id="voice-panel">
   <h1>语音联调</h1>
   <p>摄像头已停用 · 仅采集声音和文字</p>
   <AutoSend voiceOnly/>
   <PlayerInput voiceOnly/>
   <p role="status">{status}</p>
   <hr/>
   <h2>试试说「杯子给我」</h2>
   <p>点「听一轮」后说话，倒计时结束自动发送。也可以直接输入文字。</p>
   <p>F2 打开 Mock 调试，F3 配置 API。点击场景后用 W / S 前进或后退。</p>
 </aside> : <>
 {joint && <AutoSend/>}
 <SemanticPanel/><CameraWidget fullPreview={full}/>
 {full && Stage && (
   <SafeBoundary label="player-stage" fallback={
     <div id="player-stage" role="alert">玩家模型加载失败，请刷新或从专用窗口打开。</div>
   }>
     <Suspense fallback={<div id="player-stage" role="status">正在加载玩家模型…</div>}>
       <Stage/>
     </Suspense>
   </SafeBoundary>
 )}
 <div id="link-status" className="fixed right-5 top-4 z-50 flex flex-wrap gap-3 items-center text-sm rounded-xl px-4 py-3 bg-black/70 max-w-[44vw]">
 <span className="text-emerald-300">{status}</span>
 <strong>{camera==="realsense"?"RealSense":"普通摄像头"}</strong>
 <button className="rounded-lg bg-white/15 px-3 py-2" onClick={()=>submitInput("text","你好，NPC",["右手挥手","微笑"])}>发送测试事件</button>
 </div></>}</>;
}
const mount=()=>createRoot(document.getElementById("root")!).render(<App/>);
if(full && !voiceOnly)void restorePersonal().then(mount);else mount();