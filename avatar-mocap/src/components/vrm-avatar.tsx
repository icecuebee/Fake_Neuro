import * as THREE from "three";
import { useCallback, useEffect, useMemo, useRef, type JSX } from "react";
import { useFrame, useThree, useLoader } from "@react-three/fiber";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from "@pixiv/three-vrm";
import { Face, Pose, type TFace, type TPose } from "kalidokit";
import { useControls } from "leva";

import { useVideoRecognition } from "@/hooks";
import { remapMixamoAnimationToVrm } from "@/utils";
import { registerMotionSource } from "@/lib/motion-bus";
import { buildMotionFrame } from "@/lib/motion-frame";
import { swingOnly } from "@/lib/quat-swing";
import { restSpan, wristTarget, followWrist, thumbAxis } from "@/lib/retarget/wrist";
import { aimBone, measureRestDir } from "@/lib/retarget/ik";
import { armTargets, type WorldPoint } from "@/lib/retarget/mediapipe-arms";
import { FINGER_JOINTS, handCurls, clampCurl } from "@/lib/retarget/fingers";
import { debugStats, fingerTuning } from "@/lib/debug-stats";
import { getHandForward } from "@/lib/motion-bus";

import {
  convertQuat,
  getVmcBlends,
  getVmcRawBones,
  isSwapped,
  isVmcActive,
} from "@/lib/vmc-client";
import type { NormalizedLandmarkList, Results } from "@mediapipe/holistic";
import { FBXBreathingIdle, FBXSwingDancing, FBXThrillerPart2 } from "@/assets";

type GroupProps = JSX.IntrinsicElements["group"];

const tmpQuat = new THREE.Quaternion();
const tmpEuler = new THREE.Euler();
/** 全零旋转：手出框时把手指慢慢“松”回这个姿态 */
const IDENTITY_QUAT = new THREE.Quaternion();
const lookAtDestination = new THREE.Vector3(0, 0, 0);
const lookAtWorldPosition = new THREE.Vector3();

type ResultsWithWorldLandmarks = Results & {
  poseWorldLandmarks?: NormalizedLandmarkList;
  za?: NormalizedLandmarkList;
};

interface VRMAvatarProps extends GroupProps {
  avatar: string;
  rotationY?: number;
}

export const VRMAvatar: React.FC<VRMAvatarProps> = ({ avatar, rotationY = 0, ...props }) => {
  const gltf = useLoader(GLTFLoader, avatar, (loader) => {
    loader.register((parser) => new VRMLoaderPlugin(parser));
  });

  const scene = gltf.scene;
  const currentVrm: VRM = gltf.userData.vrm;

  const [assetA, assetB, assetC] = useLoader(FBXLoader, [
    FBXSwingDancing,
    FBXThrillerPart2,
    FBXBreathingIdle,
  ]);

  // 2. Animation Mixer
  const mixer = useMemo(() => new THREE.AnimationMixer(scene), [scene]);
  const actions = useMemo(() => {
    const clips = [assetA, assetB, assetC].map((asset, i) => {
      const clip = remapMixamoAnimationToVrm(currentVrm, asset);
      clip.name = ["Swing Dancing", "Thriller Part 2", "Idle"][i];
      const action = mixer.clipAction(clip);
      return action;
    });
    return { "Swing Dancing": clips[0], "Thriller Part 2": clips[1], Idle: clips[2] };
  }, [currentVrm, assetA, assetB, assetC, mixer]);

  // 3. Setup and Refs
  const riggedFace = useRef<TFace | null>(null);
  const riggedPose = useRef<TPose | null>(null);
  const spans = useRef(new Map<string, THREE.Vector3>());

  const lookAtTarget = useRef(new THREE.Object3D());
  const poseWorld = useRef<WorldPoint[] | null>(null);
  const restDirs = useRef<Map<VRMHumanBoneName, THREE.Vector3>>(new Map());
  const ikVec = useRef(new THREE.Vector3());
  const fingerAxes = useRef<Map<VRMHumanBoneName, THREE.Vector3>>(new Map());
  const handRefs = useRef<{
    left: NormalizedLandmarkList | null;
    right: NormalizedLandmarkList | null;
  }>({ left: null, right: null });
  const camera = useThree((state) => state.camera);

  const videoElement = useVideoRecognition((state) => state.videoElement);
  const setResultsCallback = useVideoRecognition((state) => state.setResultsCallback);

  useEffect(() => {
    camera.add(lookAtTarget.current);
    VRMUtils.removeUnnecessaryVertices(scene);
    VRMUtils.combineSkeletons(scene);
    VRMUtils.combineMorphs(currentVrm);
    scene.traverse((obj) => {
      obj.frustumCulled = false;
    });
  }, [scene, currentVrm, camera]);

  // 3.5 量出每根手臂骨头“在初始姿态下指向子骨骼的方向”。
  //     IK 只需要这个方向 + 目标方向，不关心骨头自己的坐标系，所以不会再有“轴对不上”的问题。
  useEffect(() => {
    const humanoid = currentVrm.humanoid;
    if (!humanoid) return;
    currentVrm.scene.updateMatrixWorld(true);

    const pairs: Array<[VRMHumanBoneName, VRMHumanBoneName]> = [
      ["leftUpperArm", "leftLowerArm"],
      ["leftLowerArm", "leftHand"],
      ["leftHand", "leftMiddleProximal"],
      ["rightUpperArm", "rightLowerArm"],
      ["rightLowerArm", "rightHand"],
      ["rightHand", "rightMiddleProximal"],
    ];

    const dirs = new Map<VRMHumanBoneName, THREE.Vector3>();
    for (const [parent, child] of pairs) {
      const np = humanoid.getNormalizedBoneNode(parent);
      const nc = humanoid.getNormalizedBoneNode(child);
      if (!np || !nc) continue;
      dirs.set(parent, measureRestDir(np, nc));
    }

    restDirs.current = dirs;
    debugStats.arms = dirs.size;
    console.log(`[VRM] IK 就绪：量到 ${dirs.size} 根手臂骨骼的初始方向`);

    // 手指的“弯曲轴”：和手指方向垂直、且在手掌平面内。
    // 手掌法线用「腕 → 食指根」和「腕 → 小指根」叉乘得到。
    spans.current.clear();
    const fingerAxesMap = new Map<VRMHumanBoneName, THREE.Vector3>();
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const n = new THREE.Vector3();
    const axis = new THREE.Vector3();

    for (const side of ["left", "right"] as const) {
      const hand = humanoid.getNormalizedBoneNode(`${side}Hand` as VRMHumanBoneName);
      const indexMcp = humanoid.getNormalizedBoneNode(`${side}IndexProximal` as VRMHumanBoneName);
      const pinkyMcp = humanoid.getNormalizedBoneNode(`${side}LittleProximal` as VRMHumanBoneName);
      if (!hand || !indexMcp || !pinkyMcp) continue;

      const wristPos = hand.getWorldPosition(new THREE.Vector3());
      vA.copy(indexMcp.getWorldPosition(new THREE.Vector3())).sub(wristPos);
      vB.copy(pinkyMcp.getWorldPosition(new THREE.Vector3())).sub(wristPos);
      n.crossVectors(vA, vB).normalize();

      // VRM T pose has palms down. Distance to wrist is symmetric under +/- rotation.
      if (n.y > 0) n.negate();
      const span = restSpan(hand, indexMcp, pinkyMcp);
      spans.current.set(side, span);
      const across = span.clone().applyQuaternion(hand.getWorldQuaternion(new THREE.Quaternion()));
      const thumb = ["Metacarpal", "Proximal", "Distal"].map((seg) =>
        humanoid.getNormalizedBoneNode(`${side}Thumb${seg}` as VRMHumanBoneName),
      );
      for (const [i, seg] of ["Metacarpal", "Proximal", "Distal"].entries()) {
        const node = thumb[i],
          child = thumb[i + 1] ?? thumb[i]?.children[0];
        if (!node) continue;
        let local = child ? thumbAxis(node, child, across, n, i === 0) : undefined;
        if (!local && i === 2 && thumb[1]) {
          const prev = thumbAxis(thumb[1], node, across, n, false);
          if (prev) local = prev.applyQuaternion(node.quaternion.clone().invert());
        }
        if (local) fingerAxesMap.set(`${side}Thumb${seg}` as VRMHumanBoneName, local);
      }

      for (const finger of ["Index", "Middle", "Ring", "Little"]) {
        for (const seg of ["Proximal", "Intermediate", "Distal"]) {
          const boneName = `${side}${finger}${seg}` as VRMHumanBoneName;
          const node = humanoid.getNormalizedBoneNode(boneName);
          if (!node) continue;

          // 骨骼当前方向（世界）
          const childName =
            seg === "Proximal"
              ? (`${side}${finger}Intermediate` as VRMHumanBoneName)
              : seg === "Intermediate"
                ? (`${side}${finger}Distal` as VRMHumanBoneName)
                : null;
          const dirWorld = new THREE.Vector3();
          if (childName) {
            const child = humanoid.getNormalizedBoneNode(childName);
            if (!child) continue;
            dirWorld
              .copy(child.getWorldPosition(new THREE.Vector3()))
              .sub(node.getWorldPosition(new THREE.Vector3()))
              .normalize();
          } else {
            // 末节没有子骨骼，用和上一节相同的方向
            dirWorld.set(0, 0, 0);
            const prev = humanoid.getNormalizedBoneNode(
              `${side}${finger}Intermediate` as VRMHumanBoneName,
            );
            if (prev) {
              dirWorld
                .copy(node.getWorldPosition(new THREE.Vector3()))
                .sub(prev.getWorldPosition(new THREE.Vector3()))
                .normalize();
            }
          }
          if (dirWorld.lengthSq() < 1e-8) continue;

          axis.crossVectors(dirWorld, n);
          if (axis.lengthSq() < 1e-6) {
            // 拇指方向和手掌法线接近平行时，叉乘会退化，换一个参考轴
            axis.crossVectors(dirWorld, new THREE.Vector3(0, 0, 1));
            if (axis.lengthSq() < 1e-6) axis.crossVectors(dirWorld, new THREE.Vector3(0, 1, 0));
          }
          if (axis.lengthSq() < 1e-8) continue;
          axis.normalize();

          // 换算到骨骼自己的局部坐标系
          const q = node.getWorldQuaternion(new THREE.Quaternion()).invert();
          fingerAxesMap.set(boneName, axis.clone().applyQuaternion(q).normalize());
        }
      }
    }

    fingerAxes.current = fingerAxesMap;
    debugStats.fingers = fingerAxesMap.size;
    console.log(`[VRM] 手指就绪：量到 ${fingerAxesMap.size} 根手指骨骼的弯曲轴`);
  }, [currentVrm]);

  // 4. Mocap Callback
  const resultsCallback = useCallback(
    (results: Results) => {
      if (!videoElement || !currentVrm) return;

      if (results.faceLandmarks) {
        riggedFace.current =
          Face.solve(results.faceLandmarks, {
            runtime: "mediapipe",
            video: videoElement,
            imageSize: { width: 640, height: 480 },
          }) ?? null;
      }

      const extendedResults = results as ResultsWithWorldLandmarks;
      const worldPose = extendedResults.poseWorldLandmarks ?? extendedResults.za;
      if (worldPose && results.poseLandmarks) {
        // 新的 IK 路线：直接保存三维世界关键点（米），不再解算欧拉角
        poseWorld.current = worldPose as unknown as WorldPoint[];
        riggedPose.current =
          Pose.solve(worldPose, results.poseLandmarks, {
            runtime: "mediapipe",
            video: videoElement,
          }) ?? null;
      }

      handRefs.current.left = results.leftHandLandmarks ?? null;
      handRefs.current.right = results.rightHandLandmarks ?? null;
    },
    [videoElement, currentVrm],
  );

  useEffect(() => {
    setResultsCallback(resultsCallback);
  }, [resultsCallback, setResultsCallback]);

  // 4.5 把「怎么取一帧骨骼数据」交给语义层：它每秒会来取一次，转成一句话
  useEffect(
    () => registerMotionSource(() => buildMotionFrame(currentVrm, riggedFace.current)),
    [currentVrm],
  );

  // 5. Helpers
  const rotateBone = (
    boneName: VRMHumanBoneName,
    value: { x: number; y: number; z: number } | undefined,
    slerpFactor: number,
    flip = { x: 1, y: 1, z: 1 },
  ) => {
    if (!value) return;
    const bone = currentVrm.humanoid?.getNormalizedBoneNode(boneName);
    if (!bone) return;
    tmpEuler.set(value.x * flip.x, value.y * flip.y, value.z * flip.z);
    tmpQuat.setFromEuler(tmpEuler);
    bone.quaternion.slerp(tmpQuat, slerpFactor);
  };

  const { animation, ...expressions } = useControls("VRM", {
    aa: { value: 0, min: 0, max: 1 },
    ih: { value: 0, min: 0, max: 1 },
    ee: { value: 0, min: 0, max: 1 },
    oh: { value: 0, min: 0, max: 1 },
    ou: { value: 0, min: 0, max: 1 },
    blinkLeft: { value: 0, min: 0, max: 1 },
    blinkRight: { value: 0, min: 0, max: 1 },
    angry: { value: 0, min: 0, max: 1 },
    sad: { value: 0, min: 0, max: 1 },
    happy: { value: 0, min: 0, max: 1 },
    animation: { options: ["None", "Idle", "Swing Dancing", "Thriller Part 2"], value: "Idle" },
  });

  /** 把 Warudo 发来的表情系数套到模型脸上（名字几乎和 VRM 一一对应） */
  const applyVmcExpressions = () => {
    const mgr = currentVrm.expressionManager;
    if (!mgr) return;
    const b = getVmcBlends();
    const put = (name: string, value: number | undefined) => {
      if (typeof value !== "number") return;
      mgr.setValue(name, Math.min(1, Math.max(0, value)));
    };
    put("happy", b["happy"]);
    put("angry", b["angry"]);
    put("sad", b["sad"]);
    put("relaxed", b["relaxed"]);
    put("surprised", b["surprised"]);
    put("blinkLeft", b["Blink_L"]);
    put("blinkRight", b["Blink_R"]);
    put("aa", b["A"]);
    put("ih", b["I"]);
    put("ou", b["U"]);
    put("oh", b["O"]);
  };

  // 6. Frame Loop
  useFrame((_, delta) => {
    if (!currentVrm) return;

    // ---- Warudo（VMC）优先：把外部骨骼直接套到模型上，网页端不再用摄像头 ----
    if (isVmcActive() && !videoElement) {
      mixer.stopAllAction();
      const swap = isSwapped();
      for (const [vmcName, raw] of Object.entries(getVmcRawBones())) {
        let name = vmcName;
        if (swap) {
          if (name.startsWith("Left")) name = "Right" + name.slice(4);
          else if (name.startsWith("Right")) name = "Left" + name.slice(5);
        }
        const boneName = (name.charAt(0).toLowerCase() + name.slice(1)) as VRMHumanBoneName;
        const node = currentVrm.humanoid?.getNormalizedBoneNode(boneName);
        if (!node) continue;

        // 手腕先不驱动：这个模型的手掌骨头初始朝向和小臂差 90°，
        // 硬套任何旋转都会掰断手腕。等做“逐骨骼标定”再打开。
        if (boneName === "leftHand" || boneName === "rightHand") {
          node.quaternion.slerp(IDENTITY_QUAT, Math.min(1, delta * 10));
          continue;
        }

        // 手臂只保留摆动：模型骨骼轴和 Warudo 不同，自转会变成甩手臂
        let q = convertQuat(raw);
        if (
          boneName === "leftUpperArm" ||
          boneName === "rightUpperArm" ||
          boneName === "leftLowerArm" ||
          boneName === "rightLowerArm"
        ) {
          q = swingOnly(q);
        }
        tmpQuat.set(q[0], q[1], q[2], q[3]);
        node.quaternion.slerp(tmpQuat, Math.min(1, delta * 20));
      }
      applyVmcExpressions();
      currentVrm.update(delta);
      return;
    }

    const swapLR = isSwapped();
    // 实测：y、z 要取反；x 取反 = 镜像，配合左右对调，
    // 才能做到“右手抬 → 模型右手抬，而且往身体外侧抬”
    const kx = { x: -1, y: -1, z: -1 };
    if (!videoElement) {
      mixer.update(delta);
      if (animation !== "None") {
        const action = actions[animation as keyof typeof actions];
        if (action && !action.isRunning()) action.play();
      }
      Object.entries(expressions).forEach(([name, val]) => {
        if (typeof val === "number") currentVrm.expressionManager?.setValue(name, val);
      });
    } else {
      mixer.stopAllAction();

      if (riggedFace.current) {
        const f = riggedFace.current;
        const mouth = f.mouth.shape;
        currentVrm.expressionManager?.setValue("aa", mouth.A);
        currentVrm.expressionManager?.setValue("ih", mouth.I);
        currentVrm.expressionManager?.setValue("ee", mouth.E);
        currentVrm.expressionManager?.setValue("oh", mouth.O);
        currentVrm.expressionManager?.setValue("ou", mouth.U);
        currentVrm.expressionManager?.setValue("blinkLeft", 1 - f.eye.l);
        currentVrm.expressionManager?.setValue("blinkRight", 1 - f.eye.r);

        lookAtDestination.set(-2 * f.pupil.x, 2 * f.pupil.y, 1);
        lookAtTarget.current.position.lerp(lookAtDestination, delta * 5);
        currentVrm.lookAt?.lookAt(lookAtTarget.current.getWorldPosition(lookAtWorldPosition));
        rotateBone("neck", f.head, delta * 5, { x: 0.5, y: 0.5, z: 0.5 });
      }

      if (riggedPose.current) {
        const p = riggedPose.current;
        rotateBone("spine", p.Spine, delta * 5, { x: 0.3, y: 0.3, z: 0.3 });
        rotateBone("hips", p.Hips.rotation, delta * 5);
      }

      // MediaPipe 的“左”是图像左；非镜像摄像头下它对应真人的右手。
      // 默认：图像左 = 模型右（摄像头是“照镜子”的反向视角）
      const mapLeft = swapLR ? "left" : "right";
      const mapRight = swapLR ? "right" : "left";

      // ---- 手臂：世界坐标 IK（不用欧拉角，避免各模型骨头轴不一致）----
      const world = poseWorld.current;
      if (world && world.length >= 33) {
        const humanoid = currentVrm.humanoid;
        const aim = (boneName: VRMHumanBoneName, dir: { x: number; y: number; z: number }) => {
          const node = humanoid?.getNormalizedBoneNode(boneName);
          const rest = restDirs.current.get(boneName);
          if (!node || !rest) return;
          ikVec.current.set(dir.x, dir.y, dir.z);
          aimBone(node, rest, ikVec.current, delta * 18);
        };

        // 模型的「正前方」= 从身体指向镜头的方向（只取水平分量）。
        // 深度数据只用在这个方向上，画面数据只用在竖直平面里。
        const forwardDir = new THREE.Vector3()
          .subVectors(camera.getWorldPosition(new THREE.Vector3()), currentVrm.scene.position)
          .setY(0);
        if (forwardDir.lengthSq() < 1e-8) forwardDir.set(0, 0, 1);
        forwardDir.normalize();

        const forward = getHandForward();
        for (const [imgSide, modelSide] of [
          ["left", mapLeft],
          ["right", mapRight],
        ] as const) {
          const t = armTargets(world, imgSide, kx.x, kx.y, kx.z);
          if (!t) continue;

          // 1) 画面 → 竖直平面：把 z 丢掉，只在「上下左右」这个平面里定方向
          const upperPlane = new THREE.Vector3(t.upperArmDir.x, t.upperArmDir.y, 0);
          const forePlane = new THREE.Vector3(t.foreArmDir.x, t.foreArmDir.y, 0);
          if (upperPlane.lengthSq() < 1e-8 || forePlane.lengthSq() < 1e-8) continue;
          upperPlane.normalize();
          forePlane.normalize();

          // 2) 深度 → 前后：手比胸口靠前多少（米），只加到前后方向上。
          //    实测标定：手贴胸口约 0.13 米，手臂伸直约 0.60 米。
          //    把这段换算成 0~1，再放大成“往前伸”的强度。
          const fw = modelSide === mapLeft ? forward.left : forward.right;
          const BASE_M = 0.0; // 手放胸口 = 0
          const REACH_M = 0.6; // 手臂伸直 = 60cm
          const ratio = (Number.isFinite(fw) ? fw : BASE_M) - BASE_M;
          const reachT = Math.max(0, Math.min(1, ratio / (REACH_M - BASE_M)));
          const push = reachT * 1.5;

          const upper = upperPlane.clone().addScaledVector(forwardDir, push).normalize();
          const fore = forePlane
            .clone()
            .addScaledVector(forwardDir, push * 1.15)
            .normalize();

          aim(`${modelSide}UpperArm` as VRMHumanBoneName, upper);
          aim(`${modelSide}LowerArm` as VRMHumanBoneName, fore);
          // 手掌方向：掌心正对镜头时（五指张开冲着镜头），
          // 腕→指的方向在竖直平面上的投影会变得很短、很飘，
          // 这时不再单独摆手掌，直接让它顺着小臂延长，避免手掌乱歪。
          const handVec = t.handDir ? new THREE.Vector3(t.handDir.x, t.handDir.y, 0) : null;
          const handAim =
            handVec && handVec.lengthSq() > 0.05
              ? handVec
                  .normalize()
                  .addScaledVector(forwardDir, push * 1.3)
                  .normalize()
              : fore;
          const key = `${modelSide}Hand` as VRMHumanBoneName;
          const node = humanoid?.getNormalizedBoneNode(key);
          const rest = restDirs.current.get(key),
            span = spans.current.get(modelSide);
          if (
            fingerTuning.rollEnabled &&
            node?.parent &&
            rest &&
            span &&
            handRefs.current[imgSide]
          ) {
            const target = wristTarget(
              rest,
              span,
              fore,
              handAim,
              handRefs.current[imgSide],
              node.parent.getWorldQuaternion(new THREE.Quaternion()),
            );
            if (target) followWrist(node, target, delta);
          } else if (!fingerTuning.rollEnabled || !span) {
            aim(key, handAim);
          }
        }
      }

      // --- 手指：用关键点算弯曲角，绕“加载时量出的弯曲轴”转 ---
      const applyFingerCurls = (lm: unknown, modelSide: "left" | "right") => {
        const curls = handCurls(lm as never);
        for (const finger of Object.keys(FINGER_JOINTS)) {
          const c = finger === "Thumb" && !fingerTuning.thumbEnabled ? undefined : curls?.[finger];
          const segs =
            finger === "Thumb"
              ? ["Metacarpal", "Proximal", "Distal"]
              : ["Proximal", "Intermediate", "Distal"];
          segs.forEach((seg, i) => {
            const boneName = `${modelSide}${finger}${seg}` as VRMHumanBoneName;
            const node = currentVrm.humanoid?.getNormalizedBoneNode(boneName);
            if (!node) return;
            const axis = fingerAxes.current.get(boneName);
            if (!c || !axis) {
              node.quaternion.slerp(IDENTITY_QUAT, Math.min(1, delta * 8));
              return;
            }
            const manual = fingerTuning.handFlip[modelSide];
            const sign = finger !== "Thumb" && manual ? -1 : 1;
            tmpQuat.setFromAxisAngle(axis, clampCurl(c[i]) * sign);
            node.quaternion.slerp(tmpQuat, Math.min(1, delta * 18));
          });
        }
      };

      // 和手臂用同一套映射：图像左 → 模型右
      applyFingerCurls(handRefs.current.left, mapLeft);
      applyFingerCurls(handRefs.current.right, mapRight);
    }

    currentVrm.update(delta);
    if (videoElement && document.getElementById("npc-scene")) {
      window.dispatchEvent(new CustomEvent("mapped-player", {detail: currentVrm}));
    }
  });

  return (
    <group {...props}>
      <primitive object={scene} rotation-y={rotationY} />
    </group>
  );
};
