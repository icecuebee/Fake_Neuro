import {createRoot} from "react-dom/client";
import {useState,useEffect} from "react";
import "./style.css";
import {CameraWidget} from "../src/components/camera-widget";
import {SemanticPanel} from "../src/components/semantic-panel";
import {camera,subtitles} from "../src/lib/preview";
import {submitInput} from "../src/hooks/use-motion-sampler";

function App(){
 const [status,setStatus]=useState("等待输入");
 useEffect(()=>{
 let chain=Promise.resolve();
 function send(e:Event){
  const body=JSON.stringify((e as CustomEvent).detail);
  chain=chain.then(async()=>{
   const r=await fetch("/npc/v1/events",{method:"POST",headers:{"Content-Type":"application/json"},body,signal:AbortSignal.timeout(3000)});
   if(!r.ok)throw Error();
   const {id}=await r.json();
   setStatus("本机接口已收 #"+id);
  }).catch(()=>setStatus("发送失败，请检查启动窗口"));
 }
 window.addEventListener("player-input",send);
 return ()=>window.removeEventListener("player-input",send);
 },[]);
 if(subtitles)return <SemanticPanel lite/>;
 return <><SemanticPanel/><CameraWidget/>
 <div className="fixed right-5 top-4 z-50 flex flex-wrap gap-3 items-center text-sm rounded-xl px-4 py-3 bg-black/70 max-w-[44vw]">
 <span className="text-emerald-300">{status}</span>
 <strong>{camera==="realsense"?"RealSense":"普通摄像头"}</strong>
 <button className="rounded-lg bg-white/15 px-3 py-2" onClick={()=>submitInput("text","你好，NPC",["右手挥手","微笑"])}>发送测试事件</button>
 </div></>;
}
createRoot(document.getElementById("root")!).render(<App/>);