import { useRef } from "react";
import { CameraControls, Gltf } from "@react-three/drei";
import { Bloom, EffectComposer } from "@react-three/postprocessing";
import { useControls } from "leva";
import { VRMAvatar } from "@/components/vrm-avatar";
import { SafeBoundary } from "@/components/safe-boundary";
import { isSafeMode } from "@/lib/safe-mode";

// Assets imported from your index/assets file
import {
  SoundStageFinalGLB,
  VRM3859814441197244330,
  VRM8087383217573817818,
} from "@/assets";

const localModels = import.meta.glob<string>(
  ["../assets/models/262410318834873893.vrm", "../assets/models/3636451243928341470.vrm"],
  { eager: true, query: "?url", import: "default" },
);

export const Experience = () => {
  const controlsRef = useRef<CameraControls>(null);
  // 安全模式：关掉泛光，老显卡也能跑
  const safe = isSafeMode();

  // 开发时的“故意炸一下”，用来验证崩溃提示和错误回传是不是真的有效
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("boom")) {
    throw new Error("测试崩溃 (?boom=1)：这是故意的，用来验证提示页");
  }

  const avatarMap: Record<string, string> = {
    "Avatar 3": VRM8087383217573817818,
    "Avatar 4": VRM3859814441197244330,
  };
  for (const [path, url] of Object.entries(localModels)) {
    avatarMap[path.includes("262410") ? "Avatar 1" : "Avatar 2"] = url;
  }
  type AvatarKey = keyof typeof avatarMap;

  const { avatar: avatarKey } = useControls("VRM", {
    avatar: {
      value: "Avatar 4" as AvatarKey,
      options: Object.keys(avatarMap) as AvatarKey[],
    },
  });

  // 用自己的 VRoid 模型：把 .vrm 放进 public/models/，然后打开
  //   http://localhost:5173/?vrm=/models/你的模型.vrm
  // 如果模型背对着你，再加 &ry=0
  const params = new URLSearchParams(window.location.search);
  const customVrm = params.get("vrm");
  const customRy = params.has("ry") ? Number(params.get("ry")) : Math.PI;

  const avatar = customVrm || avatarMap[avatarKey as AvatarKey];
  const avatarRotationY = customVrm ? customRy : avatarKey === "Avatar 2" ? 0 : Math.PI;

  return (
    <>
      <CameraControls
        ref={controlsRef}
        maxPolarAngle={Math.PI / 2}
        minDistance={1}
        maxDistance={10}
      />

      {/* 原来的 <Environment preset="sunset" /> 会从国外 CDN 下载环境贴图，
          网络不通时会卡住甚至报错，所以换成本地灯光，效果差一点但稳。 */}
      <hemisphereLight args={["#cfe0ff", "#2a3550", 1.15]} />
      <directionalLight intensity={2} position={[10, 10, 5]} />
      <directionalLight intensity={2} position={[-10, 10, 2]} />

      <group position-y={-1.25}>
        {/* avatar here is now the path/URL provided by your asset import */}
        <VRMAvatar key={avatar} avatar={avatar} rotationY={avatarRotationY} />

        <Gltf src={SoundStageFinalGLB} position-z={-1.4} position-x={-0.5} scale={0.65} />
      </group>

      {!safe && (
        <SafeBoundary label="bloom" fallback={null}>
          <EffectComposer>
            <Bloom mipmapBlur intensity={0.7} />
          </EffectComposer>
        </SafeBoundary>
      )}
    </>
  );
};
