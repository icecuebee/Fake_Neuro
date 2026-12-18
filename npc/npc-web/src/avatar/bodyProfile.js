import { Quaternion, Vector3 } from 'three';

export const PALM_DEPTH = 0.009;
const pos = node => node.getWorldPosition(new Vector3());
const rotation = node => node.getWorldQuaternion(new Quaternion());
const fingers = ['Index','Middle','Ring','Little'];

// 同一具角色只有一份标定结果。尺寸用世界米制，控制轴用规范腕骨局部坐标。
// 接触始终重新读取蒙皮骨，不能拿 IK 请求的位置充当已触碰的位置。
export function createBodyProfile(vrm) {
  const arms = {}, handAxes = {}, fingerJoints = {}, palms = {};
  const origin = pos(vrm.scene);
  for (const side of ['left','right']) {
    const raw = suffix => vrm.humanoid.getRawBoneNode(side+suffix);
    const control = suffix => vrm.humanoid.getNormalizedBoneNode(side+suffix);
    const upper = raw('UpperArm'), lower = raw('LowerArm'), wrist = raw('Hand');
    const roots = fingers.map(f=>raw(f+'Proximal'));
    const sensor = [1,0,2,3].find(i=>roots[i]);
    if (sensor != null) fingerJoints[side+fingers[sensor]+'Proximal'] = roots[sensor];
    if (!upper || !lower || !wrist) { arms[side] = null; continue; }

    const shoulder = pos(upper), elbow = pos(lower), hand = pos(wrist);
    const sign = side==='right' ? -1 : 1;
    const palm = makePalm(roots, wrist, control, hand.clone().sub(elbow), sign);
    arms[side] = {
      shoulder: shoulder.clone().sub(origin),
      length: shoulder.distanceTo(elbow)+elbow.distanceTo(hand),
      palm: palm?.length ?? null,
      palmSource: palm?.source ?? 'unavailable',
    };
    if (palm) {
      handAxes[side] = palm.axes;
      palms[side] = palm.sample;
    }
  }
  return { arms, handAxes, fingerJoints,
    readPalm(side, options) { return palms[side]?.(options) ?? null; },
  };
}

function makePalm(roots, wrist, control, forearm, sign) {
  const [index,middle,,little] = roots;
  const hand = control('Hand');
  if (!hand) return null;
  let axes, length, source;
  const origin = pos(wrist);
  let local;

  if (index && middle && little) {
    const along = control('MiddleProximal').position.clone().normalize();
    const across = control('IndexProximal').position.clone().sub(control('LittleProximal').position);
    axes = { along, palm: along.clone().cross(across).multiplyScalar(sign).normalize() };
    length = origin.distanceTo(pos(middle));
    source = 'measured';
  } else {
    // 缺中指时用相邻指根插值。指根不足时从前臂估计，腕骨转动仍来自模型。
    const points = roots.map(j=>j && pos(j));
    const first = points.findIndex(Boolean), last = points.findLastIndex(Boolean);
    let offset, normal;
    if (last>first) {
      const center = points[1] ?? points[first].clone().lerp(points[2] ?? points[last],
        first===0 ? 1/(points[2]?2:last) : 0);
      offset = center.clone().sub(origin);
      normal = offset.clone().cross(points[first].clone().sub(points[last])).multiplyScalar(sign);
      source = 'partial';
    }
    if (!normal || normal.lengthSq()<1e-12) {
      offset = first>=0 ? points[first].clone().sub(origin) : forearm.multiplyScalar(0.25);
      const axis = offset.clone().normalize();
      normal = new Vector3(0,-1,0).addScaledVector(axis,axis.y);
      source = 'wrist';
    }
    length = offset.length();
    if (length<1e-5 || normal.lengthSq()<1e-10) return null;
    normal.normalize();
    const axesFor = node => {
      const inv=rotation(node).invert();
      return {along:offset.clone().normalize().applyQuaternion(inv),palm:normal.clone().applyQuaternion(inv)};
    };
    axes = axesFor(hand);
    local = axesFor(wrist);
  }

  function sample({span=false, radius=0}={}) {
    const start = pos(wrist);
    let along, normal, point;
    if (index && little && (span || middle)) {
      const a=pos(index), b=pos(little);
      // 托球以掌宽中点为基准，握持和交接以中指根为基准。
      point=span ? a.clone().lerp(b,0.5) : pos(middle);
      along=point.clone().sub(start).normalize();
      normal=along.clone().cross(a.sub(b)).normalize().multiplyScalar(sign);
    } else {
      const q=rotation(wrist);
      along=local.along.clone().applyQuaternion(q).normalize();
      normal=local.palm.clone().applyQuaternion(q);
      point=start.clone().addScaledVector(along,length);
    }
    point.addScaledVector(normal,PALM_DEPTH+radius);
    return {wrist:start,along,normal,point,source};
  }
  return {axes,length,source,sample};
}
