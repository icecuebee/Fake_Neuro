import { legacy, depthMode, camera } from "@/lib/preview";
import { Loader } from "@react-three/drei";
import { CameraWidget, Experience, SemanticPanel } from "@/components";
import { VmcControls } from "@/components/vmc-controls";
import { CrashScreen } from "@/components/crash-screen";
import { Canvas } from "@react-three/fiber";
import { Suspense, useEffect, useMemo } from "react";
import { supportsWebGL2 } from "@/lib/safe-mode";
import { startVmcPolling } from "@/lib/vmc-client";
import { startDepthPolling } from "@/lib/depth-client";

export default function App() {
  // 先确认浏览器能用 WebGL2，用不了就直接说人话，别给白屏
  const webgl2 = useMemo(() => supportsWebGL2(), []);


  useEffect(() => {
    if (legacy || depthMode) startVmcPolling();
    if (camera === "astra") startDepthPolling();
  }, []);

  // 字幕模式：只显示一句话，贴在 Warudo 旁边用（不加载 3D，也不占显卡）
  const lite = new URLSearchParams(window.location.search).get("lite") === "1";
  if (lite) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0f1216]">
        <SemanticPanel lite />
      </div>
    );
  }

  if (!webgl2) {
    return (
      <CrashScreen
        title="这台电脑的浏览器现在显示不了 3D"
        hint="网页本身没坏，是浏览器没拿到「WebGL2」这个能力。常见原因：浏览器关掉了硬件加速、显卡驱动太旧、或者用的是远程桌面。"
        error={"navigator.userAgent:\n" + navigator.userAgent}
      />
    );
  }

  return (
    <>
      <SemanticPanel />
      <CameraWidget />
      {(depthMode || legacy) && <VmcControls />}
      <Loader />
      <Canvas shadows camera={{ position: [0.25, 0.25, 2], fov: 30 }}>
        <color attach="background" args={["#333"]} />
        <fog attach="fog" args={["#333", 10, 20]} />
        {/* <Stats /> */}
        <Suspense fallback={null}>
          <Experience />
        </Suspense>
      </Canvas>
    </>
  );
}




