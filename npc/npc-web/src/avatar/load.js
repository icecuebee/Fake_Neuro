/**
 * VRM 加载
 *
 * 关键点（踩过的坑都在这里）：
 *   - 必须注册 VRMLoaderPlugin，否则 gltf.userData.vrm 是 undefined
 *   - removeUnnecessaryVertices 能显著减小绘制批次，但要在拿到 vrm 之后
 *   - combineSkeletons 合并骨架，避免多网格各带一套骨
 *   - 不手动 rotateVRM0：朝向由 frame.js 从几何探测，比假设可靠
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { alignToForward } from './orient.js';

/**
 * @param {string} url
 * @param {(msg: string) => void} [onProgress]
 * @returns {Promise<import('@pixiv/three-vrm').VRM>}
 */
export async function loadVRM(url, onProgress) {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  const gltf = await loader.loadAsync(url, (evt) => {
    if (!onProgress) return;
    if (evt.total) {
      const pct = Math.round((evt.loaded / evt.total) * 100);
      onProgress(`已下载 ${pct}%（${(evt.loaded / 1048576).toFixed(1)} MB）`);
    } else {
      onProgress(`已下载 ${(evt.loaded / 1048576).toFixed(1)} MB`);
    }
  });

  const vrm = gltf.userData.vrm;
  if (!vrm) {
    throw new Error(
      '这个文件里没有 VRM 数据（gltf.userData.vrm 为空）。' +
        '确认它真的是 .vrm，而不是改了后缀的 .glb。',
    );
  }

  // 性能优化：去掉不可见顶点、合并骨架
  try {
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
  } catch (e) {
    console.warn('[vrm] 优化步骤失败，不影响功能：', e);
  }

  // 阴影 + 视锥剔除
  vrm.scene.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = false; // spring bone 会算到包围盒外，剔了会闪
    }
  });

  // 朝向自动对齐：让「角色面朝 +Z」这条假设成立。
  // three-vrm 不会自动调 rotateVRM0（已核对源码），所以这一步必须自己做，
  // 否则 VRM0 模型会背对相机，而且前后方向全反。
  const align = alignToForward(vrm);
  // VRM 实例本身不是 Object3D（没有 userData），所以挂在它的根 Group 上
  vrm.scene.userData.__align = align;

  return vrm;
}

/** 从 VRM meta 里取一些展示信息 */
export function readMeta(vrm) {
  const m = vrm.meta ?? {};
  const pick = (o, k) => (o && o[k] !== undefined ? o[k] : null);
  return {
    name: pick(m, 'name') ?? pick(m, 'title') ?? '(未命名)',
    version: pick(m, 'version') ?? '-',
    authors: pick(m, 'authors') ?? [],
    license: pick(m, 'licenseName') ?? pick(m, 'licenseUrl') ?? '-',
    commercial: pick(m, 'commercialUssageName') ?? pick(m, 'commercialUsage') ?? null,
  };
}

/** 统计骨骼 / 表情，用于调试面板 */
export function inspect(vrm) {
  const h = vrm.humanoid;
  let boneCount = 0;
  for (const name of BONE_NAMES) {
    if (h.getRawBoneNode(name)) boneCount++;
  }
  const em = vrm.expressionManager;
  const presets = em ? Object.keys(em.presetExpressionMap) : [];
  const customs = em ? Object.keys(em.customExpressionMap) : [];
  return {
    boneCount,
    presetExpressions: presets,
    customExpressions: customs,
    hasLookAt: !!vrm.lookAt,
    springBones: vrm.springBoneManager?.joints?.size ?? 0,
  };
}

/** VRM 骨架名全集（用来数「映射上了多少根」） */
const BONE_NAMES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'jaw',
  'leftEye', 'rightEye',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  ...['ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal', 'IndexProximal',
    'IndexIntermediate', 'IndexDistal', 'MiddleProximal', 'MiddleIntermediate',
    'MiddleDistal', 'RingProximal', 'RingIntermediate', 'RingDistal',
    'LittleProximal', 'LittleIntermediate', 'LittleDistal']
    .flatMap((f) => [`left${f}`, `right${f}`]),
];
