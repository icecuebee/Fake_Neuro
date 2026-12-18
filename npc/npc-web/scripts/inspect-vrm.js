/**
 * VRM 结构检查（纯 Node，不需要浏览器）
 *
 * 跑：node scripts/inspect-vrm.js [文件路径]
 *
 * 它直接解析 GLB 的 JSON 块，重建节点世界变换，然后回答几个关键问题：
 *   1. 这是 VRM 0.x 还是 1.0
 *   2. humanoid 映射上了多少根骨、缺哪些（缺骨 = 对应动作会被跳过）
 *   3. **朝向探测能不能成立** —— 脚趾骨在不在、探出来的前方向是多少
 *   4. 身高（米）、臂展比（判断 T-pose / A-pose）
 *   5. 有哪些表情通道
 *
 * 第 3 条是重点：avatar/orient.js 依赖「脚趾相对脚踝」判断朝向。
 * 如果这个模型的脚趾骨缺失，探测会退到眼睛，再退到 +Z —— 那时
 * 就必须人工确认一次，否则所有前后方向的动作都会反。
 */

import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function parseGLB(buf) {
  const magic = buf.readUInt32LE(0);
  if (magic !== GLB_MAGIC) throw new Error('不是 GLB/VRM 文件（magic 不匹配）');
  const version = buf.readUInt32LE(4);
  const total = buf.readUInt32LE(8);

  let offset = 12;
  let json = null;
  let bin = null;

  while (offset < total) {
    const len = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8'));
    else if (type === CHUNK_BIN) bin = data;
    offset += 8 + len + ((4 - (len % 4)) % 4);
  }

  if (!json) throw new Error('GLB 里没有 JSON 块');
  return { version, json, bin };
}

/** 由节点的 TRS/matrix 构造局部矩阵 */
function localMatrix(node) {
  const m = new THREE.Matrix4();
  if (node.matrix) {
    m.fromArray(node.matrix);
  } else {
    const t = new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]);
    const q = new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]);
    const s = new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1]);
    m.compose(t, q, s);
  }
  return m;
}

/** 遍历场景树，算出每个节点的世界矩阵 */
function computeWorld(json) {
  const world = new Array(json.nodes.length).fill(null);
  const parents = new Array(json.nodes.length).fill(-1);

  for (let i = 0; i < json.nodes.length; i++) {
    for (const c of json.nodes[i].children ?? []) parents[c] = i;
  }

  const sceneIdx = json.scene ?? 0;
  const roots = json.scenes?.[sceneIdx]?.nodes ?? [];
  // 有些文件 scene.nodes 不完整，把没有父节点的都当根
  const allRoots = new Set(roots);
  for (let i = 0; i < json.nodes.length; i++) if (parents[i] === -1) allRoots.add(i);

  function walk(idx, parentMatrix) {
    const w = new THREE.Matrix4().multiplyMatrices(parentMatrix, localMatrix(json.nodes[idx]));
    world[idx] = w;
    for (const c of json.nodes[idx].children ?? []) walk(c, w);
  }

  const identity = new THREE.Matrix4();
  for (const r of allRoots) walk(r, identity);
  return world;
}

function posOf(world, idx) {
  if (idx === undefined || idx === null || !world[idx]) return null;
  return new THREE.Vector3().setFromMatrixPosition(world[idx]);
}

function horizontal(v) {
  return new THREE.Vector3(v.x, 0, v.z);
}

const REQUIRED = ['hips', 'spine', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg',
  'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'];

const OPTIONAL = ['chest', 'upperChest', 'neck', 'jaw', 'leftEye', 'rightEye',
  'leftShoulder', 'rightShoulder', 'leftToes', 'rightToes'];

const FINGERS = [];
for (const f of ['ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal',
  'IndexProximal', 'IndexIntermediate', 'IndexDistal',
  'MiddleProximal', 'MiddleIntermediate', 'MiddleDistal',
  'RingProximal', 'RingIntermediate', 'RingDistal',
  'LittleProximal', 'LittleIntermediate', 'LittleDistal']) {
  FINGERS.push(`left${f}`, `right${f}`);
}

function main() {
  const file = process.argv[2] ?? path.resolve('public/avatar.vrm');
  console.log(`读取：${file}\n`);

  const buf = fs.readFileSync(file);
  const { version, json } = parseGLB(buf);

  const isVRM1 = !!json.extensions?.VRMC_vrm;
  const isVRM0 = !!json.extensions?.VRM;
  console.log(`GLB 版本      : ${version}`);
  console.log(`文件大小      : ${(buf.length / 1048576).toFixed(2)} MB`);
  console.log(`节点数        : ${json.nodes.length}`);
  console.log(`网格数        : ${json.meshes?.length ?? 0}`);
  console.log(`UV 集         : ${json.meshes?.[0]?.primitives?.[0]?.attributes?.TEXCOORD_0 !== undefined ? '有' : '无'}`);
  console.log(`VRM 规范      : ${isVRM1 ? 'VRM 1.0 (VRMC_vrm)' : isVRM0 ? 'VRM 0.x (VRM)' : '不是 VRM'}`);

  if (!isVRM1 && !isVRM0) {
    console.log('\n⚠ 这个文件没有任何 VRM 扩展，three-vrm 会加载失败。');
    process.exit(1);
  }

  /* ── humanoid 映射 ── */
  const humanBones = isVRM1
    ? json.extensions.VRMC_vrm.humanoid?.humanBones
    : json.extensions.VRM.humanoid?.humanBones;

  const boneNode = {};
  for (const [name, info] of Object.entries(humanBones ?? {})) {
    if (info && typeof info.node === 'number') boneNode[name] = info.node;
  }

  const world = computeWorld(json);
  const pos = (name) => posOf(world, boneNode[name]);

  const mapped = Object.keys(boneNode);
  console.log(`\nhumanoid 映射 : ${mapped.length} 根`);

  const missingRequired = REQUIRED.filter((b) => !(b in boneNode));
  const missingOptional = OPTIONAL.filter((b) => !(b in boneNode));
  console.log(`  必需骨缺失  : ${missingRequired.length ? missingRequired.join(', ') : '无'}`);
  console.log(`  可选骨缺失  : ${missingOptional.length ? missingOptional.join(', ') : '无'}`);
  if (!missingRequired.length) console.log('  ✓ 15 根必需骨齐全');

  const hasFingers = FINGERS.filter((f) => f in boneNode).length;
  console.log(`  手指骨      : ${hasFingers}/${FINGERS.length}${hasFingers === 0 ? '（手势只能到手型粒度）' : ''}`);

  /* ── 朝向探测：和 avatar/orient.js 用完全一样的逻辑 ── */
  console.log('\n朝向探测（avatar/orient.js 的同一套逻辑）');
  const detail = [];
  const toeDirs = [];
  for (const [toeName, footName] of [
    ['leftToes', 'leftFoot'],
    ['rightToes', 'rightFoot'],
  ]) {
    const tp = pos(toeName);
    const fp = pos(footName);
    if (tp && fp) {
      const d = horizontal(tp.clone().sub(fp));
      detail.push(`  ${footName} → ${toeName}: (${d.x.toFixed(3)}, ${d.z.toFixed(3)})`);
      if (d.lengthSq() > 1e-6) toeDirs.push(d.normalize());
    }
  }

  let forward = null;
  let source = '';
  if (toeDirs.length) {
    const avg = toeDirs.reduce((a, b) => a.add(b), new THREE.Vector3());
    if (avg.lengthSq() > 1e-6) {
      forward = avg.normalize();
      source = 'toes';
    }
  }
  if (!forward) {
    const le = pos('leftEye');
    const re = pos('rightEye');
    if (le && re) {
      const rightDir = horizontal(re.clone().sub(le));
      if (rightDir.lengthSq() > 1e-6) {
        rightDir.normalize();
        forward = new THREE.Vector3(0, 1, 0).cross(rightDir).normalize();
        source = 'eyes';
      }
    }
  }
  if (!forward) {
    forward = new THREE.Vector3(0, 0, 1);
    source = 'fallback(+Z)';
  }

  for (const d of detail) console.log(d);
  const sqrt = (v) => Math.hypot(v.x, v.z);
  if (sqrt(forward) < 1e-6) {
    console.log('  ⚠ 脚趾方向和脚踝几乎重合，探测不可靠');
  }
  const angle = (Math.atan2(forward.x, forward.z) * 180) / Math.PI;
  console.log(`  探测来源    : ${source}`);
  console.log(`  前方向量    : (${forward.x.toFixed(3)}, ${forward.z.toFixed(3)})  [水平分量]`);
  console.log(`  相对 +Z 偏角: ${angle.toFixed(1)}°`);
  console.log(`  自动对齐     : ${Math.abs(angle) < 2 ? '不需要（已经在 +Z）' : `绕 Y 旋转 ${(-angle).toFixed(1)}°`}`);

  if (source !== 'toes') {
    console.log('  ⚠ 没有用脚趾探测 —— 请确认画面里角色确实面朝相机，否则前后动作会反');
  }

  /* ── 尺寸与姿势 ── */
  console.log('\n尺寸 / 姿势');
  const hips = pos('hips');
  const head = pos('head');
  const lFoot = pos('leftFoot');
  const rFoot = pos('rightFoot');
  const lHand = pos('leftHand');
  const rHand = pos('rightHand');

  if (hips && head) console.log(`  hips → head : ${(head.y - hips.y).toFixed(3)} 单位`);
  if (lFoot && rFoot) {
    const groundY = Math.min(lFoot.y, rFoot.y);
    if (head) {
      const height = head.y - groundY;
      console.log(`  head 骨高度 : ${(height * 100).toFixed(1)} cm（head 骨在颈顶，不是身高）`);
      console.log(`  单位判断    : ${height > 0.8 && height < 2.4 ? '✓ 单位是米' : '⚠ 单位可能不是米！'}`);
    }
    const stance = Math.abs(lFoot.x - rFoot.x) + Math.abs(lFoot.z - rFoot.z);
    console.log(`  两脚间距    : ${stance.toFixed(3)}`);
  }
  if (lHand && rHand) {
    const span = Math.hypot(lHand.x - rHand.x, lHand.y - rHand.y, lHand.z - rHand.z);
    const height = head && lFoot ? head.y - Math.min(lFoot.y, rFoot.y) : null;
    if (height) {
      const ratio = span / height;
      const pose = ratio > 0.82 ? 'T-pose（手臂平举）' : ratio > 0.55 ? 'A-pose（手臂略下垂）' : '手臂贴身';
      console.log(`  臂展/身高   : ${ratio.toFixed(2)}  → 判定 ${pose}`);
    }
  }

  /* ── 表情 ── */
  console.log('\n表情通道');
  if (isVRM1) {
    const exprs = json.extensions.VRMC_vrm.expressions ?? {};
    const preset = Object.keys(exprs.preset ?? {});
    const custom = Object.keys(exprs.custom ?? {});
    console.log(`  预设        : ${preset.length ? preset.join(', ') : '无'}`);
    console.log(`  自定义      : ${custom.length ? `${custom.length} 个` : '无'}`);
    if (custom.length) console.log(`             ${custom.slice(0, 20).join(', ')}${custom.length > 20 ? ' …' : ''}`);
  } else {
    const groups = json.extensions.VRM.blendShapeMaster?.blendShapeGroups ?? [];
    const presets = groups.filter((g) => g.presetName).map((g) => g.presetName);
    const customs = groups.filter((g) => !g.presetName).map((g) => g.name);
    console.log(`  预设        : ${presets.length ? presets.join(', ') : '无'}`);
    console.log(`  自定义      : ${customs.length ? `${customs.length} 个` : '无'}`);
    if (customs.length) console.log(`             ${customs.slice(0, 16).join(', ')}${customs.length > 16 ? ' …' : ''}`);
  }

  /* ── 头部朝向自检：head 的局部 +Z 是否大致等于探测出的 forward ── */
  if (boneNode.head !== undefined && world[boneNode.head]) {
    const q = new THREE.Quaternion().setFromRotationMatrix(world[boneNode.head]);
    const headZ = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const hz = horizontal(headZ);
    if (hz.lengthSq() > 1e-6) {
      hz.normalize();
      const dot = hz.dot(horizontal(forward).normalize());
      console.log(
        `\n交叉验证：head 骨骼局部 +Z 与探测前方向的一致性 = ${dot.toFixed(2)}` +
          `  ${dot > 0.5 ? '✓ 一致' : dot < -0.5 ? '⚠ 反向（注意）' : '? 关系不明显'}`,
      );
    }
  }

  /* ── spring bone ── */
  if (isVRM1) {
    const sb = json.extensions.VRMC_springBone;
    console.log(`spring bone   : ${sb?.springs?.length ?? 0} 组`);
  } else {
    const sb = json.extensions.VRM.secondaryAnimation;
    console.log(`spring bone   : ${sb?.boneGroups?.length ?? 0} 组`);
  }

  console.log('\n完成。');
}

main();
