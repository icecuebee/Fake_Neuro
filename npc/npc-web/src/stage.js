/**
 * three.js 舞台：相机、灯光、地面、轨道控制
 *
 * 目标不是「好看的渲染」，是「能看清动作对不对」：
 *   - 三点布光但只留一盏带阴影的主光，避免面部死黑
 *   - 地面用渐变圆盘 + 接触阴影，让人不「浮空」
 *   - 相机默认落在胸口高度平视 —— 这个角度最像「面对面聊天」，
 *     也最容易看出前倾/后仰/偏头是否成立
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function createStage(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.35;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0e1014);
  scene.fog = new THREE.Fog(0x0e1014, 6, 18);

  const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 100);
  camera.position.set(0, 1.35, 2.6);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 1.25, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 0.9;
  controls.maxDistance = 9; // 玩家退远时仍能用滚轮把两人放进画面。
  controls.maxPolarAngle = Math.PI * 0.52; // 不让相机钻到地下
  controls.enablePan = false;
  controls.update();

  /* ── 灯光 ── */
  const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x2a2118, 1.7);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xfff3e0, 3.2);
  key.position.set(1.6, 3.0, 2.4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 12;
  const sc = key.shadow.camera;
  sc.left = -2.2;
  sc.right = 2.2;
  sc.top = 3.2;
  sc.bottom = -0.5;
  key.shadow.bias = -0.0012;
  key.shadow.normalBias = 0.02;
  scene.add(key);

  // 冷色补光，压掉阴影里的纯黑
  const fill = new THREE.DirectionalLight(0x8fb6ff, 0.55);
  fill.position.set(-2.2, 1.8, -1.4);
  scene.add(fill);

  // 背后轮廓光，把角色从背景里拉出来
  const rim = new THREE.DirectionalLight(0xffd9b0, 0.7);
  rim.position.set(-0.6, 2.2, -2.6);
  scene.add(rim);

  /* ── 地面 ── */
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(9, 64),
    new THREE.MeshStandardMaterial({
      color: 0x171b22,
      roughness: 0.94,
      metalness: 0.02,
    }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // 脚下一点点光晕，看着像站在光里
  const pool = new THREE.Mesh(
    new THREE.CircleGeometry(0.9, 48),
    new THREE.MeshBasicMaterial({
      color: 0x2b3a56,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
    }),
  );
  pool.rotation.x = -Math.PI / 2;
  pool.position.y = 0.002;
  scene.add(pool);

  /* ── 尺寸 ── */
  let lastWidth=0, lastHeight=0;
  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    if (lastWidth===w && lastHeight===h) return;
    lastWidth=w; lastHeight=h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  // F2 改的是容器宽度。慢帧下 CSS 动画可能晚于固定计时器结束。
  new ResizeObserver(resize).observe(canvas);
  canvas.addEventListener('transitionend',e=>{
    if(e.propertyName==='width'){resize();focus(currentMode);}
  });
  resize();

  /** 最近一次取景用的角色尺寸，focus() 复用 */
  let subject = null;
  /** 当前景别，resize / refit 时用来重新取景 */
  let currentMode = 'full';

  /**
   * 切换景别。诊断动作和表情时非常有用：
   *   full  全身（默认）—— 看位移类和姿态类动作
   *   upper 上半身   —— 看手势细节
   *   face  面部     —— 看表情和口型
   *   wide  远景     —— 场上多了一个玩家代理时用（见下）
   *
   * 为什么需要 wide：默认的 full 是一张"肖像"，镜头 32°、退到 3.2 m，
   * 横向 1 m 就到画面边缘。玩家代理站在她侧前方 33°（= 门控的 peripheral），
   * 在 full 里必然被裁在画框边上 —— 这不奇怪，是"人像镜头装不下两个人"。
   * 所以感知模式切 wide：退到 6 m、目标降到腰，她能留 45% 画高，
   * 玩家代理落在画面 1/5 处，两边都能看清。
   *
   * @param {'full'|'upper'|'face'|'wide'} mode
   */
  function focus(mode = 'full') {
    if (!subject) return;
    currentMode = mode;
    const { h, groundY, center, width } = subject;

    const presets = {
      full: { fitH: h * 1.16, fitW: Math.max(width, h * 1.02) * 1.04, targetY: 0.58, camY: 0.68 },
      upper: { fitH: h * 0.60, fitW: h * 0.86, targetY: 0.76, camY: 0.80 },
      face: { fitH: h * 0.30, fitW: h * 0.40, targetY: 0.855, camY: 0.865 },
      // camX：2026-11-25 玩家换成等身人形之后加的。
      // 原来 wide 只是"退远"，机位几乎正对 +Z —— 玩家是个小胶囊时不挡人，
      // 但换成同身高的人形、又站到她正前方 (0,1.6) 时，两人会在画面里
      // 叠成一个"双头人"。给机位一点侧偏，深度差就变成横向分离。
      // 0.38 是试出来的：够把两人分开，她仍保留 3/4 正面、不是纯侧脸。
      wide: { fitH: h * 2.20, fitW: Math.max(width, h * 2.0) * 1.05, targetY: 0.50, camY: 0.55, camX: 0.38 },
    };
    const p = presets[mode] ?? presets.full;

    const vfov = (camera.fov * Math.PI) / 180;
    const distV = p.fitH / 2 / Math.tan(vfov / 2);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
    const distH = p.fitW / 2 / Math.tan(hfov / 2);
    const dist = Math.max(distV, distH);

    controls.target.set(center.x, groundY + h * p.targetY, center.z);
    camera.position.set(
      center.x + dist * (p.camX ?? 0.08),
      groundY + h * p.camY,
      center.z + dist,
    );
    camera.near = Math.max(0.01, dist * 0.02);
    camera.far = dist * 30;
    camera.updateProjectionMatrix();
    controls.update();
  }

  /**
   * 把相机对准角色。
   *
   * 注意：不能用「静止包围盒」直接算距离。静止时手臂是放下的，
   * 一旦抬手/挥手，包围盒会瞬间变大，画面就切到手臂。
   * 所以按身高留一个固定的宽裕框（宽度至少一个身高），
   * 保证任何姿势都在画面里。
   *
   * @param {import('@pixiv/three-vrm').VRM} vrm
   */
  function frameAvatar(vrm) {
    vrm.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(vrm.scene);
    if (box.isEmpty()) return;

    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    subject = {
      h: size.y || 1.6,
      width: size.x,
      groundY: box.min.y,
      center,
    };

    focus('full');

    // 地面光晕对齐到脚下
    pool.position.set(center.x, 0.002, center.z);
    pool.scale.setScalar(Math.max(0.6, (size.y || 1.6) * 0.5));
  }

  function render(dt) {
    controls.update();
    renderer.render(scene, camera);
    void dt;
  }

  return {
    renderer,
    scene,
    camera,
    controls,
    render,
    frameAvatar,
    focus,
    resize,
    /** 画布尺寸变了之后重新取景（比如开关调试面板） */
    refit() {
      resize();
      focus(currentMode);
    },
    get mode() {
      return currentMode;
    },
  };
}

/**
 * 遮挡演示用的隔断（M2 的 G3 没有它就没法验）
 *
 * 默认隐藏：正常演示时场上只有她和玩家代理，多一块板子只会碍眼。
 * 面板里勾上「遮挡墙」才显示，并同时把它塞进 occluder 的 collider 数组。
 *
 * 材质设了 DoubleSide。盒体是闭合的，射线从哪边来都会命中朝外的那个面，
 * 所以单面在这块板上其实不会出错 —— 但哪天把它换成一块薄板（更省三角）时，
 * 单面就变成"从背面挡不住"，而那时候没人会想到是材质。提前设上，成本为零。
 * （这条坑在 scripts/check-m2.js 的 E 节用平面材质的反证钉住了。）
 *
 * @param {THREE.Scene} scene
 * @param {{width?:number, height?:number, pos?:[number,number], rotY?:number}} [o]
 */
export function createPartition(scene, o = {}) {
  const { width = 2.0, height = 1.8, pos = [1.45, 1.5], rotY = -Math.PI / 4 } = o;

  const panel = new THREE.Mesh(
    new THREE.BoxGeometry(width, height, 0.08),
    new THREE.MeshStandardMaterial({
      color: 0x2b3340,
      roughness: 0.92,
      metalness: 0.05,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
    }),
  );
  panel.name = 'partition';
  panel.position.set(pos[0], height / 2, pos[1]);
  panel.rotation.y = rotY;
  panel.castShadow = true;
  panel.receiveShadow = true;
  panel.visible = false;
  scene.add(panel);

  // 一道边线，暗色板子在暗场里否则看不出轮廓
  const edge = new THREE.LineSegments(
    new THREE.EdgesGeometry(panel.geometry),
    new THREE.LineBasicMaterial({ color: 0x4d5b73, transparent: true, opacity: 0.9 }),
  );
  edge.position.copy(panel.position);
  edge.rotation.copy(panel.rotation);
  edge.visible = false;
  scene.add(edge);

  return {
    mesh: panel,
    setVisible(v) {
      panel.visible = !!v;
      edge.visible = !!v;
    },
    get visible() {
      return panel.visible;
    },
  };
}
