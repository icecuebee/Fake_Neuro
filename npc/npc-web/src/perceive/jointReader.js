import { Quaternion, MathUtils } from 'three';

// 观测器只持有蒙皮骨节点和中立姿态。局部转角不受玩家整体平移、转身影响。
// 各模型骨轴不同，参考动作在加载时经该角色的同一套骨骼测量一次。
export function createJointReader(rig) {
  const names = ['head', 'neck', 'chest', 'spine', 'hips'];
  for (const side of ['left','right']) {
    for (const joint of ['Shoulder','UpperArm','LowerArm','Hand'])
      names.push(side + joint);
  }
  const joints = Object.entries({
    ...Object.fromEntries(names.map(name=>[name, rig.vrm.humanoid.getRawBoneNode(name)])),
    ...rig.fingerJoints,
  }).filter(([,node])=>node).map(([name,node])=>({ name,node,inverse:node.quaternion.clone().invert() }));
  const rotation = new Quaternion();
  return function readJoints() {
    const bones = {};
    for (const {name, node, inverse} of joints) {
      rotation.multiplyQuaternions(inverse, node.quaternion).normalize();
      const {x,y,z,w} = rotation;
      const sin = Math.hypot(x,y,z);
      if (!(sin > 1e-6)) {
        if (!name.endsWith('Proximal')) bones[name] = [];
        continue;
      }
      const degrees = MathUtils.radToDeg(2 * Math.atan2(sin, Math.abs(w)));
      // 指根弯曲归到手掌可见性组，避免遮住手后仍从手指泄露信息。
      if (name.endsWith('Proximal')) {
        const hand = name.startsWith('right') ? 'rightHand' : 'leftHand';
        (bones[hand] ??= []).push({ axis:'fingerAngle', deg:degrees, w:1 });
        continue;
      }
      const scale = (w < 0 ? -degrees : degrees) / sin;
      bones[name] = ['x','y','z'].map(axis => ({
        axis:'joint.' + axis, deg:rotation[axis] * scale, w:1,
      }));
    }
    return bones;
  };
}
