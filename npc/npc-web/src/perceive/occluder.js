/**
 * 遮挡查询：把 gate.js 的 `occluder(from, to) => boolean` 接到 three 的 Raycaster
 *
 * 三个必须做对的地方（都是踩过才知道的）：
 *
 * 1. **只对 collider 数组求交，绝不对 scene 递归。**
 *    scene 里有地面圆盘和脚下的光晕。递归求交的话，所有低于胸口的射线
 *    都会先命中地面 —— 结果是"永远 occluded"，而且看起来像是逻辑写错了，
 *    其实是把地板当成了障碍物。
 *
 * 2. **排除自己。**
 *    从眼睛出发的射线最先命中的往往是自己的衣领/头发/肩膀。
 *    这里靠"collider 里根本不放角色"来保证，而不是靠 firstHit 判距离。
 *    将来若要给角色本身加遮挡（比如手臂挡脸），也应该单独建 collider，
 *    不要顺手把 vrm.scene 塞进来。
 *
 * 3. **near / far 每次都要设。**
 *    Raycaster 的 near/far 是累积状态，忘了设就会拿到 0.5 m 外的命中。
 *    far 取 `dist - 0.02`，避免把目标点自己（探针贴在身体表面）当成遮挡。
 */

import * as THREE from 'three';

/**
 * @param {THREE.Object3D[]} [initial]
 */
export function createOccluder(initial = []) {
  const colliders = [];
  const ray = new THREE.Raycaster();
  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3();
  let enabled = true;

  /** 命中缓存，避免每帧 new 数组（每 tick 最多十几次查询） */
  let hits = [];

  function add(obj) {
    if (!obj) return obj;
    if (!colliders.includes(obj)) colliders.push(obj);
    // 静态道具：加进来时把世界矩阵算好，不然第一帧射线打在原点
    obj.updateMatrixWorld(true);
    return obj;
  }

  function remove(obj) {
    const i = colliders.indexOf(obj);
    if (i >= 0) colliders.splice(i, 1);
  }

  /**
   * @param {{x:number,y:number,z:number}|THREE.Vector3} from 眼睛
   * @param {{x:number,y:number,z:number}|THREE.Vector3} to 探针
   * @returns {boolean} true = 被挡住
   */
  function query(from, to) {
    if (!enabled || colliders.length === 0) return false;

    origin.set(from.x, from.y, from.z);
    dir.set(to.x - from.x, to.y - from.y, to.z - from.z);
    const dist = dir.length();
    if (dist < 1e-3) return false;
    dir.divideScalar(dist);

    ray.set(origin, dir);
    ray.near = 0.02;
    ray.far = Math.max(0.02, dist - 0.02);
    hits = ray.intersectObjects(colliders, false /* ← 不递归 */);
    return hits.length > 0;
  }

  for (const o of initial) add(o);

  return {
    query,
    add,
    remove,
    get colliders() {
      return colliders;
    },
    setEnabled(v) {
      enabled = !!v;
    },
    get enabled() {
      return enabled;
    },
    /** 调试用：最近一次查询命中了什么 */
    get lastHits() {
      return hits.map((h) => ({ name: h.object.name, distance: +h.distance.toFixed(3) }));
    },
  };
}
