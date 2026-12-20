import { Canvas } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import { Suspense, useEffect, useState } from "react";
import { Leva } from "leva";
import { Experience } from "../src/components/experience";
import { supportsWebGL2 } from "../src/lib/safe-mode";

import type {VRM, VRMHumanBoneName} from "@pixiv/three-vrm";
import {isPersonVisible} from "../src/lib/motion-bus";

// Use the decoder bundled with this preview even when the CDN is unreachable.
useGLTF.setDecoderPath("/draco/");
const origin="http://127.0.0.1:5178";
export default function Stage(){
  const [label,setLabel]=useState("连接 NPC…");
  useEffect(()=>{
    const target=document.querySelector<HTMLIFrameElement>("#npc-scene");
    if(!target)return;
    let sample=-Infinity, sent=-1, ack=-Infinity;
    const tick=()=>{sample=performance.now()};
    const receive=(e:MessageEvent)=>{
      if(e.source===target.contentWindow && e.origin===origin && e.data?.type==="pose-ready")ack=performance.now();
    };
    const publish=(e:Event)=>{
      if(sent===sample || !isPersonVisible() || performance.now()-sample>450)return;
      sent=sample;
      const vrm=(e as CustomEvent<VRM>).detail;
      const bones:Record<string,number[]>={};
      for(const name of Object.keys(vrm.humanoid.normalizedHumanBones)){
        if(/Leg|Foot|Toes|Eye|Jaw|hips/.test(name))continue;
        const node=vrm.humanoid.getNormalizedBoneNode(name as VRMHumanBoneName);
        if(node)bones[name]=node.quaternion.toArray();
      }
      const face:Record<string,number>={};
      for(const name of Object.keys(vrm.expressionManager?.expressionMap??{})){
        face[name]=vrm.expressionManager?.getValue(name)??0;
      }
      target.contentWindow?.postMessage({type:"vrm-pose",bones,face,at:Date.now()},origin);
    };
    const timer=setInterval(()=>setLabel(performance.now()-ack>2500?"等待 NPC 场景":performance.now()-sample<450 && isPersonVisible()?"实时骨骼 · 已连接":"已连接 · 等待入镜"),400);
    window.addEventListener("pose-sample",tick);
    window.addEventListener("mapped-player",publish);
    window.addEventListener("message",receive);
    return ()=>{clearInterval(timer);window.removeEventListener("pose-sample",tick);window.removeEventListener("mapped-player",publish);window.removeEventListener("message",receive)};
  },[]);
  if (!supportsWebGL2()) return <div className="fixed bottom-4 left-4">WebGL2 不可用，保留相机和语义预览</div>;
  return <div id="player-stage" style={{position:"fixed",left:"min(49vw,610px)",right:"min(29vw,46vh)",top:"14vh",bottom:"8vh"}}>
    <Leva hidden/><span id="pose-label">{label}</span>
    <Canvas camera={{position:[0.25,0.25,2],fov:38}} dpr={[1,1.25]}>
      <Suspense fallback={null}><Experience/></Suspense>
    </Canvas>
  </div>;
}
