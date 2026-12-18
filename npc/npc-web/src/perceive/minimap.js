/**
 * 感知小地图（顶视）
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么是 2D 顶视图，而不是 3D 视锥线框
 * ══════════════════════════════════════════════════════════════
 * 方案里写的是"视锥线框"，做了三版，都不成立：
 *
 *   v1  3D 矩形棱锥，半径 3.4 m。
 *       检测锥水平半角 ±90°，远端四边形退化成**穿过她身体的竖直平面**，
 *       从正面机位看正好铺满屏幕 → 整幅画面变成一团放射线。
 *   v2  同 v1，半径收到 1.6 m，棱线压淡。
 *       锥还是指向镜头的：镜头就在她正前方 3.4 m，锥的前半截全在镜头后面。
 *   v3  地面扇形（把锥放倒）。
 *       她朝 +Z，镜头也在 +Z，扇形正好铺在"她和镜头之间"——
 *       那块地面在画面下边缘以下，等于没画。
 *
 * 共同原因是同一件事：**镜头站在她的视野里**。
 * 任何"把视野画在世界里"的东西，从这个机位都会糊在镜头上。
 * 而 ±90° 这个数值本身也没有"锥"可画 —— 它是半个空间。
 *
 * 所以换成顶视小地图：它是同一组数字的另一种投影，
 * 不受机位影响，而且"她朝哪、你在哪个角度、挡没挡住"一眼就看完。
 * 代价是它不在世界坐标里，所以点不到、没有透视感 —— 调试工具够用。
 *
 * 画的东西全部来自 gate.update 的输出（visibility / attended / distance），
 * 不自己算可见性 —— 否则图上和面板上会给出两个结论。
 */

const D2R = Math.PI / 180;

const COLORS = {
  bg: 'rgba(13, 16, 21, 0.86)',
  border: 'rgba(60, 70, 88, 0.9)',
  grid: 'rgba(255, 255, 255, 0.06)',
  gridText: 'rgba(138, 147, 165, 0.75)',
  detectFill: 'rgba(110, 168, 254, 0.09)',
  detectEdge: 'rgba(110, 168, 254, 0.38)',
  fovealFill: 'rgba(255, 180, 84, 0.14)',
  fovealEdge: 'rgba(255, 180, 84, 0.72)',
  self: '#e6e9ef',
  wall: 'rgba(120, 132, 152, 0.9)',
};

/** 可见性 → 点颜色（和面板左侧色条同一套语义） */
const DOT = {
  clear: '#58d68d',
  partial: '#ffb454',
  peripheral: '#6ea8fe',
  occluded: '#b085f5',
  out_of_fov: '#4b5364',
  too_far: '#3a4150',
  too_close: '#ff6b6b',
};

/**
 * @param {HTMLCanvasElement} canvas
 * @param {typeof import('./gate.js').DEFAULTS} cfg 与 gate 同一份配置
 * @param {{ size?: number, range?: number }} [opts]
 */
export function createMinimap(canvas, cfg, opts = {}) {
  const size = opts.size ?? 168;
  const range = opts.range ?? 8.6; // 场地半径（= body 的 bounds）

  // 视网膜下别糊：按 dpr 放大位图，CSS 尺寸固定
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;

  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const c = size / 2;
  const S = (size / 2 - 10) / range; // 米 → 像素

  /** 世界 xz → 地图像素。+Z 朝下（和屏幕一致：镜头在 +Z，所以"画面里"在下方） */
  const px = (wx) => c + wx * S;
  const py = (wz) => c + wz * S;

  /** 一段扇面路径（角度按 gate 的 h：0 = 她的正前 = 地图下方） */
  function fanPath(radius, halfDeg, headingRad) {
    ctx.beginPath();
    ctx.moveTo(c, c);
    const steps = 40;
    for (let i = 0; i <= steps; i++) {
      const h = headingRad + (-halfDeg + (2 * halfDeg * i) / steps) * D2R;
      ctx.lineTo(c + Math.sin(h) * radius * S, c + Math.cos(h) * radius * S);
    }
    ctx.closePath();
  }

  let visible = true;

  /**
   * @param {object} frame gate.update 的输出
   * @param {{
   *   positions?: Record<string, {x:number, z:number}>,
   *   wall?: {visible:boolean, position:{x:number,z:number}, rotY:number, width:number}|null,
   * }} [extra]
   *   positions 给的是**真实世界坐标**（脚底）。
   *   不用 distance + angle 反推：距离是到脸（0.85×身高）的斜距，
   *   拿它乘水平角去画，人一低头就会画偏半米。面板要的是角度，地图要的是位置。
   */
  function draw(frame, extra = {}) {
    if (!visible) return;
    ctx.clearRect(0, 0, size, size);

    /* 底 */
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, size, size);

    /* 距离圈 */
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    for (let m = 2; m <= 6; m += 2) {
      ctx.beginPath();
      ctx.arc(c, c, m * S, 0, Math.PI * 2);
      ctx.stroke();
    }
    // maxDist：过了这个圈她就看不见了
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(255, 107, 107, 0.32)';
    ctx.beginPath();
    ctx.arc(c, c, Math.min(range, cfg.maxDist) * S, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    /* 她的朝向（世界前方向量 → 地图角度）。h 的 0 在地图下方 */
    const f = frame.self.forward;
    const heading = Math.atan2(f.x, f.z);

    /* 检测锥 */
    fanPath(Math.min(range, cfg.maxDist), cfg.fovHalfH, heading);
    ctx.fillStyle = COLORS.detectFill;
    ctx.fill();
    ctx.strokeStyle = COLORS.detectEdge;
    ctx.lineWidth = 1;
    ctx.stroke();

    /* 精看锥 */
    fanPath(Math.min(range, cfg.maxDist), cfg.fovealHalfH, heading);
    ctx.fillStyle = COLORS.fovealFill;
    ctx.fill();
    ctx.strokeStyle = COLORS.fovealEdge;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    /* 遮挡墙：一条线段（宽度按真实尺寸） */
    if (extra.wall && extra.wall.visible) {
      const { position, rotY, width } = extra.wall;
      const hx = Math.cos(rotY) * (width / 2);
      const hz = -Math.sin(rotY) * (width / 2);
      ctx.strokeStyle = COLORS.wall;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(px(position.x - hx), py(position.z - hz));
      ctx.lineTo(px(position.x + hx), py(position.z + hz));
      ctx.stroke();
    }

    /* 实体 */
    for (const e of frame.entities) {
      const p = extra.positions?.[e.id];
      // 没有真实位置时（比如未来喂进没有 pos 的实体）退回极坐标近似
      const x = p ? px(p.x) : px(e.distance * Math.sin(e.angle.h * D2R));
      const z = p ? py(p.z) : py(e.distance * Math.cos(e.angle.h * D2R));
      ctx.beginPath();
      ctx.arc(x, z, e.attended ? 4.5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = DOT[e.visibility] ?? '#888';
      ctx.fill();
      if (e.attended) {
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (e.heard) {
        ctx.strokeStyle = 'rgba(255,180,84,0.9)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(x, z, 7, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    /* 她自己 */
    ctx.beginPath();
    ctx.arc(c, c, 3, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.self;
    ctx.fill();
    ctx.strokeStyle = COLORS.self;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.lineTo(c + Math.sin(heading) * 13, c + Math.cos(heading) * 13);
    ctx.stroke();

    /* 角标 */
    ctx.fillStyle = COLORS.gridText;
    ctx.font = '10px "Cascadia Code", Consolas, monospace';
    ctx.fillText('视野 顶视', 8, 14);
    ctx.fillText(`${cfg.maxDist}m`, 8, size - 8);

    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
  }

  function setVisible(v) {
    visible = !!v;
    canvas.style.display = visible ? 'block' : 'none';
    if (!visible) ctx.clearRect(0, 0, size, size);
  }

  return {
    canvas,
    draw,
    setVisible,
    get visible() {
      return visible;
    },
  };
}
