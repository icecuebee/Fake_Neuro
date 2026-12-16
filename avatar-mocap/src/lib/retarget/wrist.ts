import { Vector3, Quaternion, Object3D } from "three";
type Mark = { x: number; y: number; z?: number };

// Directed little-to-index span avoids a palm/back sign guess. Measure in bone space once.
export function restSpan(hand: Object3D, index: Object3D, little: Object3D) {
  return index
    .getWorldPosition(new Vector3())
    .sub(little.getWorldPosition(new Vector3()))
    .applyQuaternion(hand.getWorldQuaternion(new Quaternion()).invert())
    .normalize();
}

export function wristTarget(
  rest: Vector3,
  span: Vector3,
  fore: Vector3,
  aim: Vector3,
  marks: Mark[] | null,
  parent: Quaternion,
) {
  if (!marks?.[17] || fore.lengthSq() < 0.001 || aim.lengthSq() < 0.001) return;
  const axis = fore.clone().normalize();
  const along = aim.clone().normalize();
  if (axis.dot(along) < -0.35) return;
  const across = new Vector3();
  // Hand z is relative to the wrist, only used for the transverse slope, never arm reach.
  for (const [i, j, w] of [
    [5, 17, 1],
    [9, 13, 0.65],
  ]) {
    const a = marks[i],
      b = marks[j];
    across.addScaledVector(new Vector3(b.x - a.x, (b.y - a.y) * 0.75, (b.z ?? 0) - (a.z ?? 0)), w);
  }
  const width = across.length();
  across.projectOnPlane(axis);
  if (!Number.isFinite(width) || width < 0.013 || across.length() < Math.max(0.009, width * 0.33))
    return;
  const inv = parent.clone().invert();
  const dest = along.clone().applyQuaternion(inv);
  const transverse = across
    .normalize()
    .applyQuaternion(new Quaternion().setFromUnitVectors(axis, along))
    .applyQuaternion(inv);
  const swing = new Quaternion().setFromUnitVectors(rest, dest);
  const base = span.clone().applyQuaternion(swing).projectOnPlane(dest).normalize();
  if (base.lengthSq() < 0.5) return;
  const roll = Math.atan2(dest.dot(base.clone().cross(transverse)), base.dot(transverse));
  return new Quaternion().setFromAxisAngle(dest, roll).multiply(swing).normalize();
}

export function followWrist(hand: Object3D, target: Quaternion, dt: number) {
  const angle = hand.quaternion.angleTo(target);
  if (!Number.isFinite(angle) || angle < 1e-6) return;
  // Shortest path, bounded even after stalls or tracking loss.
  hand.quaternion.slerp(target, Math.min(1 - Math.exp(-19 * dt), Math.min(0.24, dt * 8) / angle));
}

export function thumbAxis(
  node: Object3D,
  next: Object3D,
  across: Vector3,
  palm: Vector3,
  root: boolean,
) {
  const dir = next
    .getWorldPosition(new Vector3())
    .sub(node.getWorldPosition(new Vector3()))
    .normalize();
  const toward = across
    .clone()
    .negate()
    .addScaledVector(palm, root ? 0.85 : 0.28)
    .normalize();
  const axis = dir.cross(toward);
  if (axis.lengthSq() < 0.0001) return;
  return axis.normalize().applyQuaternion(node.getWorldQuaternion(new Quaternion()).invert());
}
