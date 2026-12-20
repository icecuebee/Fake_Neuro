/**
 * M2 自检：遮挡查询 + 玩家代理的几何
 *
 * 这两块是 M2 里唯一"错了也不会崩、只会看起来怪"的部分：
 *   - occluder 接错（对 scene 递归）→ 永远 occluded，像逻辑 bug，其实是把地板当墙
 *   - 材质写成单面 → 从这头挡得住、从那头挡不住，最难查的一类
 *   - 胶囊半球经线手算错 → 线框比人矮一截，肉眼几乎看不出来
 *
 * 全部能在 node 里跑（three 的 Raycaster 不依赖 DOM）：
 *
 *   node scripts/check-m2.js
 */

import * as THREE from 'three';
import { createOccluder } from '../src/perceive/occluder.js';
import { createPartition } from '../src/stage.js';
import { capsuleWireGeometry } from '../src/play/body.js';

/* ══════════════════════════════════════════════════════════════
 * 断言工具
 * ══════════════════════════════════════════════════════════════ */

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';

let pass = 0;
const failures = [];

function assert(cond, msg) {
  if (cond) pass += 1;
  else failures.push(msg);
}
function near(a, b, eps = 1e-6) {
  return Math.abs(a - b) <= eps;
}
function section(title) {
  console.log(`\n${title}`);
}

const P = (x, y, z) => ({ x, y, z });

/* ══════════════════════════════════════════════════════════════
 * 场景：和 demo 一致的一堵隔断 + 一块地面
 * ══════════════════════════════════════════════════════════════ */

const scene = new THREE.Scene();

// 地面：故意放进 scene —— 它就是那个"递归求交会挡掉所有低射线"的元凶
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(9, 64),
  new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }),
);
ground.name = 'ground';
ground.rotation.x = -Math.PI / 2;
scene.add(ground);

const partition = createPartition(scene, { width: 2.0, height: 1.8, pos: [0, 2.0], rotY: 0 });
partition.setVisible(true);
scene.updateMatrixWorld(true);

// 她的眼睛（比墙顶 1.8 略低，站在原点朝 +Z）
const eye = P(0, 1.55, 0);
const wall = partition.mesh;

const occ = createOccluder([wall]);

section('A. 基本的"挡"与"不挡"');
{
  // 墙在 z=2.0，厚 0.08；x∈[-1,1] y∈[0,1.8]
  assert(occ.query(eye, P(0, 1.4, 3.0)) === true, '墙正后方 3 m 的胸口 → 应被挡');
  assert(occ.query(eye, P(0, 0.9, 3.0)) === true, '墙正后方 3 m 的腰 → 应被挡（低于墙顶）');
  assert(occ.query(eye, P(2.6, 1.4, 3.0)) === false, '从墙的左边绕过去 → 不应被挡');
  assert(occ.query(eye, P(-2.6, 1.0, 3.0)) === false, '从墙的右边绕过去 → 不应被挡');
  // 墙前 1.5 m：还没走到墙
  assert(occ.query(eye, P(0, 1.4, 1.5)) === false, '墙前面的人 → 不应被挡');
}

section('B. 起点/终点边界（near-far）');
{
  // 目标贴在墙前表面（z≈1.96），far 会停在它前面 → 不算挡
  assert(occ.query(eye, P(0, 1.4, 1.95)) === false, '目标紧贴墙的前表面 → 不挡（far = dist-0.02）');
  // 目标贴在后表面（z≈2.04）→ 射线已经穿过墙面
  assert(occ.query(eye, P(0, 1.4, 2.05)) === true, '目标紧贴墙的后表面 → 挡');
  // 零长度射线不能崩，也不能算挡
  assert(occ.query(eye, P(0, 1.55, 0)) === false, '起点=终点（零长度）→ 不挡且不抛错');
}

section('C. 地面陷阱：只对 collider 求交，不对 scene 递归');
{
  // 一个低于胸口、但走得很远的目标。如果 occluder 用 scene 递归，
  // 它会先命中地面圆盘，全部判成遮挡。
  assert(occ.query(eye, P(0.0, 0.5, 3.0)) === true, '墙后的低处目标 → 挡（是墙挡的，不是地面）');
  assert(occ.query(eye, P(3.5, 0.5, 2.0)) === false, '墙外 3.5 m 的低处目标 → 不挡（地面不该参与）');

  // 反证：这一步模拟"错的做法"，确认递归求交真的会把地板算成障碍。
  // 顺带暴露第二个坑：装饰用的 LineSegments 也在 scene 里，
  // 而 Line 的 raycast 默认 threshold = 1（世界单位），
  // 一根离射线一米内的线就会被判成"挡住"。
  const ray = new THREE.Raycaster();
  ray.set(new THREE.Vector3(0, 1.55, 0), new THREE.Vector3(1, -0.3, 0.8).normalize());
  const wrong = ray.intersectObjects(scene.children, true);
  assert(
    wrong.some((h) => h.object.name === 'ground'),
    '反证：对 scene 递归时地面会被命中（所以绝不能传 scene）',
  );
  assert(
    wrong.some((h) => h.object.type === 'LineSegments'),
    '反证：装饰线框也会被 Line.raycast 命中（threshold 默认 1 m）',
  );
}

section('D. 递归陷阱：collider 必须是 Mesh 本身，不能是它的父节点');
{
  // intersectObjects(recursive=false) 不会往下找 —— 传 group 等于没传
  const group = new THREE.Group();
  const inner = new THREE.Mesh(
    new THREE.BoxGeometry(2, 1.8, 0.08),
    new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }),
  );
  inner.position.set(0, 0.9, 2.0);
  group.add(inner);
  group.updateMatrixWorld(true);

  const occGroup = createOccluder([group]);
  assert(
    occGroup.query(eye, P(0, 1.4, 3.0)) === false,
    'collider 传 group（不递归）→ 挡不住，所以必须传 mesh 本身',
  );

  const occMesh = createOccluder([inner]);
  assert(occMesh.query(eye, P(0, 1.4, 3.0)) === true, 'collider 传同一棵树的 mesh → 挡得住');
}

section('E. 单面材质 = 从背面挡不住（薄板必须 DoubleSide）');
{
  // 用平面而不是盒体来演示：闭合的盒子从任何方向都会命中朝外的那个面，
  // 单面也挡得住，看不出问题。真正的坑出在薄板（PlaneGeometry）上 ——
  // 这也是最容易"以后顺手优化成一块板"的地方。
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 1.8),
    new THREE.MeshStandardMaterial({ side: THREE.FrontSide }),
  );
  plane.position.set(0, 0.9, 2.0);
  plane.rotation.y = Math.PI; // 法线转向 −Z，即"正面朝向站在原点的人"
  plane.updateMatrixWorld(true);

  const occOne = createOccluder([plane]);
  assert(occOne.query(eye, P(0, 1.4, 3.0)) === true, '单面薄板：从正面 → 挡得住');
  assert(
    occOne.query(P(0, 1.4, 4.0), P(0, 1.4, 0)) === false,
    '单面薄板：从背面 → 挡不住（错误行为，必须 DoubleSide）',
  );

  const plane2 = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 1.8),
    new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }),
  );
  plane2.position.copy(plane.position);
  plane2.rotation.copy(plane.rotation);
  plane2.updateMatrixWorld(true);
  const occTwo = createOccluder([plane2]);
  assert(occTwo.query(P(0, 1.4, 4.0), P(0, 1.4, 0)) === true, '双面薄板：从背面 → 挡得住');
}

section('F. 开关与空集');
{
  assert(createOccluder([]).query(eye, P(0, 1.4, 3.0)) === false, '空 collider → 一律不挡（= 全通透）');

  const occ2 = createOccluder([wall]);
  occ2.setEnabled(false);
  assert(occ2.query(eye, P(0, 1.4, 3.0)) === false, 'setEnabled(false) → 不挡（用于 A/B 对照）');
  occ2.setEnabled(true);
  assert(occ2.query(eye, P(0, 1.4, 3.0)) === true, 'setEnabled(true) → 恢复遮挡');

  occ2.remove(wall);
  assert(occ2.query(eye, P(0, 1.4, 3.0)) === false, 'remove 之后 → 不挡');
  assert(occ2.colliders.length === 0, 'remove 之后 collider 数组为空');
}

section('G. 胶囊线框的包围盒 = 身高');
{
  const height = 1.7;
  const radius = 0.26;
  const geo = capsuleWireGeometry(height, radius);
  geo.computeBoundingBox();
  const bb = geo.boundingBox;

  assert(near(bb.min.y, 0, 1e-4), `线框底部在 y=0（实际 ${bb.min.y.toFixed(4)}）`);
  assert(near(bb.max.y, height, 1e-4), `线框顶部在 y=${height}（实际 ${bb.max.y.toFixed(4)}）`);
  assert(near(bb.min.x, -radius, 1e-4), `X 最小 = −半径（实际 ${bb.min.x.toFixed(4)}）`);
  assert(near(bb.max.x, radius, 1e-4), `X 最大 = +半径（实际 ${bb.max.x.toFixed(4)}）`);
  assert(near(bb.min.z, -radius, 1e-4), `Z 最小 = −半径（实际 ${bb.min.z.toFixed(4)}）`);
  assert(geo.attributes.position.count > 200, '线段数量足够多（不是空 geometry）');
  assert(geo.attributes.position.count % 2 === 0, 'LineSegments 的点数必须是偶数');
}

section('H. 隔断默认隐藏（正常演示时场上不该多一块板）');
{
  const s2 = new THREE.Scene();
  const p2 = createPartition(s2);
  assert(p2.visible === false, 'createPartition 默认 visible=false');
  p2.setVisible(true);
  assert(p2.visible === true, 'setVisible(true) 生效');
  assert(p2.mesh.material.side === THREE.DoubleSide, '隔断材质是 DoubleSide（将来换成薄板不会重犯 E 节的错）');
  assert(/^partition$/.test(p2.mesh.name), '隔断有 name，便于 occluder 命中时辨认');
}

/* ══════════════════════════════════════════════════════════════
 * 汇总
 * ══════════════════════════════════════════════════════════════ */

console.log('\n' + '='.repeat(52));
if (failures.length) {
  console.log(`${RED}✗ ${failures.length} 项失败${RESET} / 通过 ${pass} 项\n`);
  for (const f of failures) console.log(`${RED}  · ${f}${RESET}`);
  process.exitCode = 1;
} else {
  console.log(`${GREEN}✓ 全部通过${RESET}（${pass} 项断言）`);
  console.log(`${DIM}遮挡只认 collider 数组；单面墙的坑已被反证钉死。${RESET}`);
}
