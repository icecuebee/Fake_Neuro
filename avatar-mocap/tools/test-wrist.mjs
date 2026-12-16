import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { Object3D, Vector3, Quaternion } from "three";
import { VRMHumanoid } from "@pixiv/three-vrm";
import { restSpan, wristTarget, followWrist, thumbAxis } from "../src/lib/retarget/wrist.ts";
import { measureRestDir } from "../src/lib/retarget/ik.ts";
import { handCurls } from "../src/lib/retarget/fingers.ts";
const folder = "src/assets/models/";
const pos = (o) => o.getWorldPosition(new Vector3());
let hands = 0;
for (const name of readdirSync(folder).filter((s) => s.endsWith(".vrm"))) {
  const bytes = readFileSync(folder + name);
  const json = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
  const nodes = json.nodes.map((x) => {
    const o = new Object3D();
    if (x.translation) o.position.fromArray(x.translation);
    if (x.rotation) o.quaternion.fromArray(x.rotation);
    if (x.scale) o.scale.fromArray(x.scale);
    return o;
  });
  json.nodes.forEach((x, i) => x.children?.forEach((j) => nodes[i].add(nodes[j])));
  const root = new Object3D();
  json.scenes[json.scene ?? 0].nodes.forEach((i) => root.add(nodes[i]));
  root.updateMatrixWorld(true);
  const ext = json.extensions;
  const refs = ext.VRM
    ? ext.VRM.humanoid.humanBones.map(({ bone, node }) => [
        bone
          .replace("ThumbProximal", "ThumbMetacarpal")
          .replace("ThumbIntermediate", "ThumbProximal"),
        { node: nodes[node] },
      ])
    : Object.entries(ext.VRMC_vrm.humanoid.humanBones).map(([k, v]) => [
        k,
        { node: nodes[v.node] },
      ]);
  const vrm = new VRMHumanoid(Object.fromEntries(refs));
  for (const side of ["left", "right"]) {
    const bone = (s) => vrm.getNormalizedBoneNode(side + s);
    const hand = bone("Hand"),
      index = bone("IndexProximal"),
      little = bone("LittleProximal");
    const rest = measureRestDir(hand, bone("MiddleProximal"));
    const span = restSpan(hand, index, little);
    const palm = pos(index)
      .sub(pos(hand))
      .cross(pos(little).sub(pos(hand)))
      .normalize();
    if (palm.y > 0) palm.negate();
    assert.ok(palm.y < -0.45, name + side);
    for (const [a, b] of [
      ["Metacarpal", "Proximal"],
      ["Proximal", "Distal"],
    ]) {
      const start = bone("Thumb" + a),
        end = bone("Thumb" + b);
      const axis = thumbAxis(start, end, span, palm, a === "Metacarpal");
      assert.ok(axis && Math.abs(axis.length() - 1) < 1e-6);
      const ref = span
        .clone()
        .negate()
        .addScaledVector(palm, a === "Metacarpal" ? 0.85 : 0.28);
      const direction = pos(end).sub(pos(start)).normalize();
      assert.ok(direction.clone().applyAxisAngle(axis, 0.05).dot(ref) > direction.dot(ref));
    }
    const fore = new Vector3(0, 1, 0),
      parent = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.9);
    const marks = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
    assert.equal(wristTarget(rest, span, fore, fore, marks, parent), undefined);
    let prev;
    for (let deg = -185; deg <= 185; deg += 5) {
      const x = new Vector3(1, 0, 0).applyAxisAngle(fore, (deg * Math.PI) / 180);
      marks[17] = { x: x.x * 0.1, y: 0, z: x.z * 0.1 };
      const target = wristTarget(rest, span, fore, fore, marks, parent);
      const world = parent.clone().multiply(target);
      assert.ok(rest.clone().applyQuaternion(world).dot(fore) > 0.9999);
      assert.ok(
        span.clone().applyQuaternion(world).projectOnPlane(fore).normalize().dot(x) > 0.9999,
      );
      if (prev) assert.ok(prev.angleTo(target) < 0.09);
      prev = target;
      const before = hand.quaternion.clone();
      followWrist(hand, target, 0.1);
      assert.ok(before.angleTo(hand.quaternion) < 0.241);
    }
    hands++;
  }
  console.log(name, "both hands OK");
}
assert.equal(hands, 4);
const m = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
m[9].y = 1;
m[17].x = 1;
for (let i = 1; i <= 4; i++) m[i].x = -i * 0.25;
assert.deepEqual(handCurls(m).Thumb, [0, 0, 0]);
m[4].x = -0.75;
m[4].y = 0.25;
assert.ok(handCurls(m).Thumb[2] > 1);
