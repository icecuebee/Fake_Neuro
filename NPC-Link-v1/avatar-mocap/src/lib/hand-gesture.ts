/**
 * 手部手势：MediaPipe 给的是 21 个点，这里用“指尖离手腕远不远”判断手指伸没伸开。
 * 结果是“张开手掌 / 握拳 / 比耶 / 竖大拇指 …”这种人能懂的名字。
 */

import type { Gesture } from "@/lib/motion-types";

type Point = { x: number; y: number };

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function detectGesture(landmarks: Point[] | null | undefined): Gesture {
  if (!landmarks || landmarks.length < 21) return "unknown";

  const wrist = landmarks[0];
  const palm = dist(landmarks[0], landmarks[9]) || 1e-6;

  // 指尖比第二关节离手腕更远 → 这根手指是伸开的
  const extended = (tip: number, pip: number) =>
    dist(landmarks[tip], wrist) > dist(landmarks[pip], wrist) * 1.12;

  const index = extended(8, 6);
  const middle = extended(12, 10);
  const ring = extended(16, 14);
  const pinky = extended(20, 18);
  const thumbOut = dist(landmarks[4], landmarks[5]) > palm * 0.85;

  const count = [index, middle, ring, pinky].filter(Boolean).length;

  if (count === 4) return "open";
  if (count === 0) return thumbOut ? "thumb_up" : "fist";
  if (index && middle && !ring && !pinky) return "peace";
  if (index && !middle && !ring && !pinky) return "point";
  return "partial";
}
