/**
 * 地面视野扇形：把小地图里那个扇面铺到地上
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么这次能做，而 minimap.js 顶部记的 v3 失败了
 * ══════════════════════════════════════════════════════════════
 * v3 失败的原因是**当时机位就站在她的视野里**，扇形前半截全在镜头后面，
 * 只能看到脚边一小块，等于没画。现在情况不同了：
 *   - 默认景别是 wide，相机拉远并侧移，能看到她前方一大片地面；
 *   - 而且可以自由绕圈，从侧面/背面看时扇面完整可见。
 *
 * 另外 v3 当时画的是「棱锥线框」，有竖直面，从正面看会糊在镜头上。
 * 这一版是**纯水平的地贴**（y≈0），只有俯视才有形状，不会有竖直面挡脸。
 *
 * 一条诚实的限制：地面画不出「抬头 30° / 低头 40°」。
 * 这里只表达**水平半角**。垂直视野仍在 gate 里判定，只是不上图。
 *
 * ══════════════════════════════════════════════════════════════
 * 方向取自哪里
 * ══════════════════════════════════════════════════════════════
 * 和门控**同一个函数**：`rig.getHeadGaze()`。不是身体朝向。
 * 否则会出现「她头转过来看着你、地上的扇形还指着原来的方向」——
 * 那正是 2026-11-25 之前"看"和"视野"两套坐标的老毛病。
 * 角度也直接读 PERCEPTION（gate.DEFAULTS 的唯一拷贝），不另写一份。
 */

import * as THREE from 'three';

const D2R = Math.PI / 180;

const COLOR = {
  detect: 0x6ea8fe, // 与小地图 detectFill / detectEdge 同色
  foveal: 0xffb454, // 与小地图 fovealFill / fovealEdge 同色
};

/**
 * 一圈「环形扇面」：半径 r0→r1、水平半角 halfDeg，绕 +Z 展开。
 * 每个环带单独一个材质，透明度按半径衰减 —— 比顶点 alpha 省事，
 * 也不会因为 three 的颜色属性只有 RGB 而丢掉渐变。
 */
function ringSector(r0, r1, halfDeg, seg = 40) {
  const pos = [];
  for (let i = 0; i <= seg; i++) {
    const a = (-halfDeg + (2 * halfDeg * i) / seg) * D2R;
    const s = Math.sin(a);
    const c = Math.cos(a);
    pos.push(s * r0, 0, c * r0);
    pos.push(s * r1, 0, c * r1);
  }
  const idx = [];
  for (let i = 0; i < seg; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** 两条直边 + 远端弧线，画成一条 LineSegments 少一次 draw call */
function sectorOutline(r, halfDeg, seg = 40) {
  const pts = [];
  const a0 = -halfDeg * D2R;
  const a1 = halfDeg * D2R;
  // 两条半径
  pts.push(0, 0, 0, Math.sin(a0) * r, 0, Math.cos(a0) * r);
  pts.push(0, 0, 0, Math.sin(a1) * r, 0, Math.cos(a1) * r);
  // 远端弧：拆成小段，每段一条线（LineSegments 不连线）
  for (let i = 0; i < seg; i++) {
    const a = a0 + ((a1 - a0) * i) / seg;
    const b = a0 + ((a1 - a0) * (i + 1)) / seg;
    pts.push(
      Math.sin(a) * r, 0, Math.cos(a) * r,
      Math.sin(b) * r, 0, Math.cos(b) * r,
    );
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

/**
 * @param {THREE.Scene} scene
 * @param {typeof import('./gate.js').DEFAULTS} cfg 与 gate 同一份配置
 * @param {{bands?:number, detectAlpha?:number, fovealAlpha?:number}} [opts]
 */
export function createFovFan(scene, cfg, opts = {}) {
  const bands = opts.bands ?? 9;
  const detectA0 = opts.detectAlpha ?? 0.06;
  const fovealA0 = opts.fovealAlpha ?? 0.18;
  const R = cfg.maxDist;

  const group = new THREE.Group();
  group.name = 'fov-fan';
  // 地贴：不写深度、不吃阴影，只做叠加
  group.renderOrder = 2;

  const meshes = [];

  /**
   * 一层扇面（多个环带）。
   * 透明度随半径按 (1-t)^1.5 衰减，末端留 0.012 ——
   * 衰减到 0 会让扇面看起来比 maxDist 短，反而误导。
   *
   * fadeExp：±90 的检测锥是「半个空间」，铺满地面只会变成一片湖，
   * 所以衰减更快（1.5）；±30 的精看锥才是要看的形状，衰减慢（2.2 反过来
   * 不合适）—— 用 1.0，让近处一段保持实色，边缘线才立得住。
   */
  function addFan(halfDeg, color, a0, y, fadeExp, edgeOpacity) {
    for (let k = 0; k < bands; k++) {
      const r0 = (R * k) / bands;
      const r1 = (R * (k + 1)) / bands;
      const t = (r0 + r1) / 2 / R;
      const alpha = a0 * Math.pow(1 - t, fadeExp) + 0.01;
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: alpha,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(ringSector(r0, r1, halfDeg), mat);
      mesh.position.y = y;
      mesh.renderOrder = 2;
      group.add(mesh);
      meshes.push(mesh);
    }

    // 边线：让她"视野的边界"在地面上能看见，而不只是一团渐隐的颜色
    const line = new THREE.LineSegments(
      sectorOutline(R, halfDeg),
      new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: edgeOpacity,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    line.position.y = y + 0.002;
    line.renderOrder = 3;
    group.add(line);
    meshes.push(line);
  }

  // 检测锥（能看见，±90°）在下，精看锥（能看清手势，±30°）在上
  addFan(cfg.fovHalfH, COLOR.detect, detectA0, 0.004, 1.5, 0.42);
  addFan(cfg.fovealHalfH, COLOR.foveal, fovealA0, 0.007, 1.0, 0.85);

  scene.add(group);

  let visible = true;
  const _v = new THREE.Vector3();

  /**
   * 每帧调。forward 只取水平分量 —— 抬头低头不该让地上的扇形转起来。
   *
   * @param {{forward:{x:number,z:number}, x?:number, z?:number}} o
   */
  function update(o) {
    if (!visible) return;
    if (o.x != null) group.position.x = o.x;
    if (o.z != null) group.position.z = o.z;
    const yaw = Math.atan2(o.forward.x, o.forward.z);
    group.rotation.y = yaw;
  }

  function setVisible(v) {
    visible = !!v;
    group.visible = visible;
  }

  return {
    group,
    update,
    setVisible,
    get visible() {
      return visible;
    },
    /** 端到端验收要拿它核"画的角度 = 判的角度" */
    get spec() {
      return {
        halfH: cfg.fovHalfH,
        fovealHalfH: cfg.fovealHalfH,
        maxDist: R,
        bands,
        yawDeg: (group.rotation.y * 180) / Math.PI,
        // 取整免得浮点噪声让断言飘
        bbox: (() => {
          const b = new THREE.Box3().setFromObject(group);
          return {
            x: +(b.max.x - b.min.x).toFixed(3),
            z: +(b.max.z - b.min.z).toFixed(3),
            y: +(b.max.y - b.min.y).toFixed(4),
          };
        })(),
        drawCalls: meshes.length,
      };
    },
    /** 备用：将来若要把扇形贴到别的锚点（比如第三人称相机） */
    anchor(v) {
      _v.copy(v);
      group.position.set(_v.x, 0, _v.z);
    },
  };
}
