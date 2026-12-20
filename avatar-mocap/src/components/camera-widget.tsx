import { drawConnectors, drawLandmarks } from "@mediapipe/drawing_utils";
import {
  FACEMESH_TESSELATION,
  HAND_CONNECTIONS,
  Holistic,
  POSE_CONNECTIONS,
  type Results,
} from "@mediapipe/holistic";
import { useEffect, useRef, useState } from "react";

import { useVideoRecognition } from "@/hooks";
import { VideoIcon } from "@/assets/icons/video";
import { VideoOffIcon } from "@/assets/icons/video-off";
import type { VRM } from "@pixiv/three-vrm";
import { isPersonVisible, pushWristTrack, setFaceMetrics, setHandDepth, setHandForward, setHandGesture, setHandMarks, setPersonVisible, setPoseWorld } from "@/lib/motion-bus";
import { detectGesture } from "@/lib/hand-gesture";
import {startFaceModel} from "@/lib/face-model";
import { camera, depthMode } from "@/lib/preview";
import { observer, resetObservation } from "@/lib/observe";
import { resetFaceBaseline, updateFaceMetrics } from "@/lib/face-metrics";
import { setAlignedDepth, getDepthFrame, getDepthSource, isDepthActive, sampleDepth, sampleDepthOfPoints, shouldFlipDepth, temporalMedian } from "@/lib/depth-client";

// 显示联调模型实际手腕相对肩部的前移量，便于从正面核对。没有摄像头测距。
function ArmReadout() {
  const [label, setLabel] = useState("");
  useEffect(() => {
    let rig: VRM | undefined;
    let at = -Infinity;
    const tick = () => { at = performance.now(); };
    const mapped = (e: Event) => { rig = (e as CustomEvent<VRM>).detail; };
    const timer = setInterval(() => {
      if (!isPersonVisible() || performance.now() - at > 450 || !rig) {
        setLabel("");
        return;
      }
      const reach = (side: "left" | "right") => {
        const arm = rig?.humanoid.getNormalizedBoneNode(`${side}UpperArm`);
        const hand = rig?.humanoid.getNormalizedBoneNode(`${side}Hand`);
        if (!arm || !hand || arm.userData.armTracking === "lost") return "未跟踪";
        const dz = hand.getWorldPosition(hand.position.clone()).z - arm.getWorldPosition(arm.position.clone()).z;
        const cm = Math.max(0, Math.round(100 * dz));
        return arm.userData.armTracking === "elbow" ? `约${cm}cm(看肘)` : `${cm}cm`;
      };
      setLabel(`模型前伸 左 ${reach("left")} · 右 ${reach("right")}`);
    }, 180);
    window.addEventListener("pose-sample", tick);
    window.addEventListener("mapped-player", mapped);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pose-sample", tick);
      window.removeEventListener("mapped-player", mapped);
    };
  }, []);
  return label ? <span className="text-emerald-200 tabular-nums" data-arm-reach="">{label}　</span> : null;
}

export const CameraWidget: React.FC<{fullPreview?:boolean}> = ({fullPreview=false}) => {
  const webcam = fullPreview && camera === "default";
  const [start, setStart] = useState<boolean>(fullPreview && !webcam);
  const [cameraName, setCameraName] = useState<string>("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  useEffect(() => {
    if (!webcam || start || !navigator.mediaDevices) return;
    let disposed = false;
    const refresh = async () => {
      try {
        const inputs = (await navigator.mediaDevices.enumerateDevices())
          .filter(d => d.kind === "videoinput" && d.deviceId && d.label);
        if (disposed) return;
        setDevices(inputs);
        // Before permission, the browser hides device names. Once available,
        // preselect a physical camera, but never open it without a click.
        setDeviceId(prev => inputs.some(d => d.deviceId === prev) ? prev :
          inputs.find(d => !/virtual|OBS|虚拟|MAXHUB/i.test(d.label))?.deviceId || "");
      } catch { /* System default still works without device enumeration. */ }
    };
    void refresh();
    navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => {
      disposed = true;
      navigator.mediaDevices.removeEventListener("devicechange", refresh);
    };
  }, [webcam, start]);

  // 预览默认镜像（像照镜子）。万一你的摄像头驱动已经镜像过一次，加 ?unmirror=1 关掉
  const unmirror =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("unmirror") === "1";
  const previewStyle = unmirror ? undefined : { transform: "scaleX(-1)" };

  // Explicitly type the Refs
  const videoElement = useRef<HTMLVideoElement>(null);
  const drawCanvas = useRef<HTMLCanvasElement>(null);
  const rsCanvas = useRef<HTMLCanvasElement>(null);
  // 只允许一套循环在跑（否则会重复取帧、重复推理）
  const stopPrevRun = useRef<null | (() => void)>(null);

  // Get store actions/state
  const setVideoElement = useVideoRecognition((state) => state.setVideoElement);

  // 深度平滑：避免背景/抖动导致数字乱跳
  const depthSmooth = useRef({ left: 0, right: 0 });
  const overlayRef = useRef<{ canvas: HTMLCanvasElement; image?: ImageData; at: number } | null>(null);
  // 每只手最近的若干次采样，做时间中值
  const handHist = useRef<{ left: number[]; right: number[]; shoulderL: number[]; shoulderR: number[] }>({
    left: [], right: [], shoulderL: [], shoulderR: []
  });

  /**
   * Logic to draw the landmarks onto the canvas
   */
  const drawResults = (results: Results) => {
    if (!drawCanvas.current) return;
    const src = videoElement.current;
    const rs = rsCanvas.current;
    const srcW = src && src.videoWidth ? src.videoWidth : rs ? rs.width : 0;
    const srcH = src && src.videoHeight ? src.videoHeight : rs ? rs.height : 0;
    if (!srcW || !srcH) return;

    const canvasCtx = drawCanvas.current.getContext("2d");
    if (!canvasCtx) return;

    if(drawCanvas.current.width!==srcW) drawCanvas.current.width = srcW;
    if(drawCanvas.current.height!==srcH) drawCanvas.current.height = srcH;

    canvasCtx.save();
    canvasCtx.clearRect(0, 0, drawCanvas.current.width, drawCanvas.current.height);

    drawConnectors(canvasCtx, results.poseLandmarks, POSE_CONNECTIONS, {
      color: "#00cff7",
      lineWidth: 4,
    });
    drawLandmarks(canvasCtx, results.poseLandmarks, { color: "#ff0364", lineWidth: 2 });

    // Batch the mesh into one stroke rather than thousands of separate draw calls.
    const face=results.faceLandmarks;
    if(face){
      canvasCtx.beginPath();
      canvasCtx.strokeStyle="#C0C0C070";
      canvasCtx.lineWidth=1;
      for(const [a,b] of FACEMESH_TESSELATION){
        canvasCtx.moveTo(face[a].x*srcW,face[a].y*srcH);
        canvasCtx.lineTo(face[b].x*srcW,face[b].y*srcH);
      }
      canvasCtx.stroke();
    }

    if (results.faceLandmarks && results.faceLandmarks.length === 478) {
      drawLandmarks(canvasCtx, [results.faceLandmarks[468], results.faceLandmarks[473]], {
        color: "#ffe603",
        lineWidth: 2,
      });
    }

    const handStyle = [
      { color: "#eb1064", connect: "#00cff7" },
      { color: "#ff0364", connect: "#22c3e3" },
    ];
    [results.leftHandLandmarks, results.rightHandLandmarks].forEach((hand, index) => {
      if (hand) {
        drawConnectors(canvasCtx, hand, HAND_CONNECTIONS, {
          color: handStyle[index].connect,
          lineWidth: 5,
        });
        drawLandmarks(canvasCtx, hand, { color: handStyle[index].color, lineWidth: 2 });
      }
    });

    canvasCtx.restore();
  };

  useEffect(() => {
    // 先把上一套循环停掉，保证同时只有一套
    stopPrevRun.current?.();
    stopPrevRun.current = null;

    if (!start) {
      setVideoElement(null);
      setPersonVisible(false);
      return;
    }

    const video = videoElement.current;
    if (!video) return;

    let cancelled = false;
    const abort=new AbortController();
    let retry=0;
    const paired=camera==="realsense";
    const showOverlay=new URLSearchParams(location.search).get("overlay")!=="0";
    let stream: MediaStream | null = null;
    let raf = 0;

    function paintDepth(canvas:HTMLCanvasElement|null, frame:ReturnType<typeof getDepthFrame>){
        const ctx=canvas?.getContext("2d");
        if (ctx && canvas && frame && showOverlay) {
          let entry = overlayRef.current;
          if (!entry) {
            const c2 = document.createElement("canvas");
            c2.width = frame.w;
            c2.height = frame.h;
            entry = { canvas: c2, at: -1 };
            overlayRef.current = entry;
          }
          if (entry.at !== frame.at) {
            entry.at = frame.at;
            const c2 = entry.canvas;
            const cctx = c2.getContext("2d");
            if (cctx) {
              const img = (entry.image ??= cctx.createImageData(frame.w, frame.h));
              for (let i = 0; i < frame.mm.length; i += 1) {
                const d = frame.mm[i];
                const o = i * 4;
                if (d > 0) {
                  // 近处偏暖色，远处偏冷色，越近越亮
                  const t = Math.min(1, d / 5000);
                  img.data[o] = 40 + (1 - t) * 200;
                  img.data[o + 1] = 120 + (1 - t) * 80;
                  img.data[o + 2] = 120 + t * 60;
                  img.data[o + 3] = 130;
                } else {
                  img.data[o + 3] = 0;
                }
              }
              cctx.putImageData(img, 0, 0);
            }
          }
          ctx.save();
          ctx.globalAlpha = 0.55;
          // 深度图和彩色画面左右相反，画的时候也要镜像一次
          if (shouldFlipDepth()) {
            ctx.translate(canvas.width, 0);
            ctx.scale(-1, 1);
          }
          ctx.drawImage(entry.canvas, 0, 0, canvas.width, canvas.height);
          ctx.restore();
        }
      }

    const holistic = new Holistic({
      locateFile: (file) => `/holistic/${file}`,
    });

    holistic.setOptions({
      modelComplexity: 1,
      smoothLandmarks: true,
      minDetectionConfidence: depthMode ? 0.7 : 0.55,
      minTrackingConfidence: depthMode ? 0.7 : 0.52,
      refineFaceLandmarks: true,
    });

    const faceModel=startFaceModel(video);
    holistic.onResults((results: Results) => {
      if (cancelled) return;
      if(!paired) faceModel.sample();
      drawResults(results);

      if(fullPreview) window.dispatchEvent(new Event("pose-sample"));
      setPersonVisible(Boolean(results.poseLandmarks && results.poseLandmarks.length >= 25));

      // 三维身体关键点留给语义层
      const rw = results as Results & { poseWorldLandmarks?: Array<{ x: number; y: number; z: number }> };
      if (rw.poseWorldLandmarks) setPoseWorld(rw.poseWorldLandmarks);

      // 手腕轨迹 + 双手关键点：给“挥手”“比叉”这种连贯/双手动作识别用
      if (results.poseLandmarks && results.poseLandmarks[15] && results.poseLandmarks[16]) {
        pushWristTrack({
          t: Date.now(),
          lx: results.poseLandmarks[15].x,
          ly: results.poseLandmarks[15].y,
          rx: results.poseLandmarks[16].x,
          ry: results.poseLandmarks[16].y,
        });
      }
      setHandMarks(
        results.leftHandLandmarks ?? null,
        results.rightHandLandmarks ?? null,
      );

      if(!paired) paintDepth(drawCanvas.current,getDepthFrame());

      // 深度：在两只手腕的像素位置上取真实距离（毫米）
      const depthOn = isDepthActive();
      const pose = results.poseLandmarks;
      // 手掌上有 5 个稳定点（腕、四指根），在这些点上一起采，比只采腕关节稳得多
      const palm = (hand: Array<{ x: number; y: number }> | undefined) =>
        hand && hand.length >= 18 ? sampleDepthOfPoints([0, 5, 9, 13, 17].map((i) => hand[i])) : null;
      const dl = depthOn ? palm(results.leftHandLandmarks ?? undefined) : null;
      const dr = depthOn ? palm(results.rightHandLandmarks ?? undefined) : null;
      // 身体参考：用两肩中点（胸口）。胸口是一大块平面，深度最稳；
      // 肩关节在身体边缘，经常一半压背景，那正是数字乱跳的根源。
      const chest =
        pose && pose[11] && pose[12] && depthOn
          ? sampleDepth((pose[11].x + pose[12].x) / 2, (pose[11].y + pose[12].y) / 2)
          : null;
      const dsl = chest;
      const dsr = chest;
      const hist = handHist.current;
      const slS = temporalMedian(hist.shoulderL, dsl);
      const srS = temporalMedian(hist.shoulderR, dsr);
      const sl = temporalMedian(hist.left, dl);
      const sr = temporalMedian(hist.right, dr);
      if (sl) depthSmooth.current.left = sl;
      if (sr) depthSmooth.current.right = sr;
      if (sl) setHandDepth("left", sl);
      if (sr) setHandDepth("right", sr);

      // 相对量：肩膀比手腕远多少（米）。这样身体前后移动会自动抵消。
      if (slS && sl) setHandForward("left", (slS - sl) / 1000);
      if (srS && sr) setHandForward("right", (srS - sr) / 1000);

      // 把采样点和距离画在预览上（没深度也画圈，方便判断链路是否在跑）
      {
        const canvas = drawCanvas.current;
        const ctx = canvas?.getContext("2d");
        if (ctx && canvas && pose) {
          const cw = canvas.width;
          const ch = canvas.height;
          const marks: Array<[number, number | null]> = [
            [15, dl],
            [16, dr],
          ];
          for (const [idx, d] of marks) {
            const p = pose[idx];
            if (!p) continue;
            const x = p.x * cw;
            const y = p.y * ch;
            ctx.beginPath();
            ctx.arc(x, y, 9, 0, Math.PI * 2);
            ctx.strokeStyle = d ? "#7ee0a1" : "#ffb020";
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.font = "13px sans-serif";
            ctx.fillStyle = d ? "#7ee0a1" : "#ffb020";
            ctx.fillText(d ? `${(d / 1000).toFixed(2)}m` : webcam ? "单目估算" : "无深度", x + 12, y - 8);
          }
        }
      }

      setHandGesture("right", detectGesture(results.leftHandLandmarks));
      setHandGesture("left", detectGesture(results.rightHandLandmarks));
      const face = updateFaceMetrics(results.faceLandmarks);
      setFaceMetrics(face);
      observer.read(performance.now(), results,
        [detectGesture(results.leftHandLandmarks), detectGesture(results.rightHandLandmarks)]);

      useVideoRecognition.getState().resultsCallback?.(results);
    });

    (async () => {
      try {
        if (depthMode) console.log("[摄像头] 当前深度源 =", getDepthSource());

        if (paired) {
          const canvas=rsCanvas.current;
          const ctx=canvas?.getContext("2d");
          if(!canvas || !ctx)return;
          // Only the VRM adapter needs a video element. Preview never waits for playback.
          const input=document.createElement("canvas");
          input.width=640;
          input.height=480;
          const inputCtx=input.getContext("2d")!;
          stream=input.captureStream(30);
          video.srcObject=stream;
          void video.play().catch(()=>{});
          setVideoElement(video);
          setCameraName("正在连接 RealSense…");
          let lastInference=-Infinity, after=0, busy=false, frames=0, inferred=0, age=0, startAt=performance.now();
          const grab=async()=>{
            if(cancelled)return;
            try{
              const res=await fetch("/api/rs/rgbd?after="+after,{cache:"no-store",signal:abort.signal});
              const at=Number(res.headers.get("X-Capture-Ms"));
              if(!res.ok || !at)throw Error("RealSense 服务尚未就绪");
              const bytes=await res.arrayBuffer();
              const size=320*240;
              if(bytes.byteLength<=size*2)throw Error("缺少彩色画面");
              const mm=new Int16Array(bytes,0,size);
              const bmp=await createImageBitmap(new Blob([new Uint8Array(bytes,size*2)],{type:"image/jpeg"}));
              if(cancelled){bmp.close();return;}
              after=at;
              if(Date.now()-at>180){
                bmp.close();
                void grab();
                return;
              }
              ctx.drawImage(bmp,0,0);
              bmp.close();
              frames++;
              age+=Math.max(0,Date.now()-at);
              const infer=!busy && at-lastInference>=60;
              if(infer){
                lastInference=at;
                // Freeze both inputs until this inference returns. Never queue old frames.
                inputCtx.drawImage(canvas,0,0);
                setAlignedDepth(mm,at);
                faceModel.sample(input);
                busy=true;
              }
              paintDepth(canvas,{mm,w:320,h:240,at});
              const now=performance.now();
              if(now-startAt>=1000){
                const seconds=(now-startAt)/1000;
                setCameraName(`RealSense · 预览 ${Math.round(frames/seconds)} fps · 识别 ${Math.round(inferred/seconds)} fps · 取图 ${Math.round(age/frames)} ms`);
                startAt=now; frames=inferred=age=0;
              }
              void grab();
              if(infer){
                raf=requestAnimationFrame(async()=>{
                  if(cancelled)return;
                  try{
                    await holistic.send({image:input});
                    inferred++;
                  }catch(err){
                    if(!cancelled)console.warn("姿态识别失败",err);
                  }finally{busy=false;}
                });
              }
            }catch{
              if(cancelled)return;
              setCameraName("RealSense 未出帧，正在重连 · 检查 USB 3 连接并关闭其他相机程序");
              retry=window.setTimeout(()=>void grab(),450);
            }
          };
          void grab();
          return;
        }

        // 普通摄像头模式（Astra / 笔记本）
        console.log("[摄像头] 走系统摄像头分支");
        // The default webcam needs only one stream. Probing first would release
        // and immediately reopen the same hardware on every start.
        let chosen: MediaDeviceInfo | undefined;
        if (camera !== "default") {
          const probe = await navigator.mediaDevices.getUserMedia({ video: true });
          probe.getTracks().forEach((t) => t.stop());
          if (cancelled) return;
          const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
            (d) => d.kind === "videoinput",
          );
          if (cancelled) return;
          chosen = devices.find(d => depthMode ? /astra/i.test(d.label)
            : /hp.*wide.*cam/i.test(d.label) && !/infrared|\bir\b/i.test(d.label));
        }

        const id = webcam ? deviceId : chosen?.deviceId;
        stream = await navigator.mediaDevices.getUserMedia({
          video: { ...(id ? {deviceId: {exact: id}} : {}), width: 640, height: 480 },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const actual = stream.getVideoTracks()[0]?.label || "系统默认摄像头";
        setCameraName((camera === "hp" && !chosen ? "未找到 HP Wide，使用 " : "") + actual);
        video.srcObject = stream;
        if (webcam) {
          stream.getVideoTracks()[0]?.addEventListener("ended", () => {
            if (cancelled) return;
            setCameraName("摄像头已断开，请检查设备后重试");
            setStart(false);
          }, { once: true });
          await video.play();
        } else await video.play().catch(() => {});
      } catch (err) {
        if (cancelled) return;
        console.warn("[摄像头] 打开失败：", err);
        const reason = err instanceof Error ? err.name : "UnknownError";
        const hints: Record<string, string> = {
          NotAllowedError: "未获相机权限，请在地址栏允许摄像头后重试",
          NotReadableError: "相机未出图，请检查占用或重新连接设备",
          NotFoundError: "找不到相机，请检查连接",
          OverconstrainedError: "设备已变化，请重选相机",
          AbortError: "相机启动被中断，请重试",
        };
        setCameraName(webcam ? (hints[reason] || "相机启动失败") + " · " + reason : "打开失败");
        if (webcam) setStart(false);
        return;
      }

      if (cancelled) return;
      setVideoElement(video);

      const loop = async () => {
        if (cancelled) return;
        try {
          await holistic.send({ image: video });
        } catch {
          /* 某一帧失败不致命 */
        }
        if (!cancelled) raf = requestAnimationFrame(() => void loop());
      };
      raf = requestAnimationFrame(() => void loop());
    })();

    const stop = () => {
      if(cancelled)return;
      cancelled = true;
      abort.abort();
      window.clearTimeout(retry);
      if(paired)setAlignedDepth(null,0);
      video.srcObject=null;
      faceModel?.stop();
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      resetObservation();
      resetFaceBaseline();
      holistic.close();
      setVideoElement(null);
      setPersonVisible(false);
    };
    stopPrevRun.current = stop;

    return () => {
      stop();
      if (stopPrevRun.current === stop) stopPrevRun.current = null;
    };
  }, [start, setVideoElement, deviceId]);

  return (
    <>
      {webcam && !start && (
        <div data-camera-preview="" className="fixed aspect-[4/3] rounded-2xl bg-slate-800 text-center flex flex-col items-center justify-center gap-2 p-2">
          <select aria-label="选择普通摄像头" className="w-full rounded bg-slate-700 px-2 py-1 text-xs text-white"
            value={deviceId} onChange={e => {setDeviceId(e.target.value); setCameraName("");}}>
            <option value="">浏览器默认摄像头</option>
            {devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
          </select>
          <span className="text-xs text-slate-200" role="status">{cameraName || "普通摄像头 · 直臂前伸估算 · 手腕出画时参考肘部"}</span>
          <button type="button" className="cursor-pointer rounded-lg bg-teal-700 px-4 py-2 text-sm text-white"
            onClick={() => { setCameraName(""); setStart(true); }}>开启普通摄像头</button>
        </div>
      )}
      <button
        title={start ? "关闭摄像头" : "打开摄像头"}
        onClick={() => { if (webcam) setCameraName(""); setStart((prev) => !prev); }}
        className={`fixed right-6 bottom-6 cursor-pointer ${
          start ? "bg-red-500 hover:bg-red-700" : "bg-indigo-400 hover:bg-indigo-700"
        } z-20 flex items-center justify-center rounded-full p-4 text-white drop-shadow-sm transition-colors duration-200`}
      >
        {!start ? <VideoIcon /> : <VideoOffIcon />}
      </button>

      <div
        data-camera-preview=""
        style={fullPreview?{width:"min(28vw,44vh)",top:"15vh",bottom:"auto"}:undefined}
        className={`absolute right-4 bottom-28 z-999999 aspect-[4/3] w-[min(42vw,640px)] overflow-hidden rounded-[20px] ${
          !start ? "hidden" : ""
        }`}
      >
        {/* 镜像显示：像照镜子一样（送进 MediaPipe 的仍是原始画面） */}
        <canvas
          ref={drawCanvas}
          className={`absolute top-0 left-0 z-10 h-full w-full ${fullPreview?"":"bg-black/50"}`}
          style={previewStyle}
        />
        <canvas ref={rsCanvas} style={previewStyle} className={camera==="realsense"?"absolute inset-0 z-[1] h-full w-full":"hidden"} width={640} height={480} />
        <video
          ref={videoElement}
          className={camera==="realsense"?"absolute opacity-0":"absolute top-0 left-0 z-0 h-full w-full"}
          style={previewStyle}
          playsInline
          muted
        />
      </div>

      {start && cameraName && (
        <div data-camera-stats="" className="fixed right-4 bottom-2 z-20 rounded bg-black/60 px-2 py-1 text-[10px] text-white/60">
          {webcam ? <div className="truncate" title={cameraName}><ArmReadout />手臂三维估算 · {cameraName}</div> : cameraName}
        </div>
      )}
    </>
  );
};





















