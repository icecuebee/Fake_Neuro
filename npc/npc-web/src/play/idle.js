/**
 * 程序化层（idle / 无意识微动）
 *
 * 这一层不是「锦上添花」，是及格线。一个完全不动的角色，即使 LLM 再聪明，
 * 第一眼也是「贴图立牌」。反过来，只靠呼吸 + 眨眼 + 微摆，观感就能过一大截。
 *
 * 三个要点：
 *   1. 所有量都是**加法扰动**，叠在基础姿态和手势之上，不抢主控
 *   2. 用多个不可通约的周期（4.0 / 9.0 / 13.0 秒）叠加，不会出现机械循环感
 *   3. 眨眼是状态机不是正弦 —— 正弦眨眼一眼假
 *
 * 真人参考值：静息眨眼 15–20 次/分（每 3–4 秒一次），单次闭眼 100–155ms，
 * 约每 5 次里夹一次双眨。
 *
 * 这里输出的角度已经换算成**真实轴**（right / up / forward），
 * 因为 idle 的量很小，不值得再走一遍语义轴解析；
 * 但左右符号必须自己写对，注释里标了。
 */

import * as THREE from 'three';

const TAU = Math.PI * 2;

/** 平滑值噪声：几个不可通约的正弦相加，便宜且看不出周期 */
function noise1(t, seed = 0) {
  return (
    Math.sin(t * 0.713 + seed * 1.7) * 0.5 +
    Math.sin(t * 1.271 + seed * 3.1) * 0.3 +
    Math.sin(t * 2.113 + seed * 5.3) * 0.2
  );
}

function rand(a, b) {
  return a + Math.random() * (b - a);
}

export function createIdle() {
  let t = 0;

  /* ── 眨眼状态机 ── */
  let nextBlinkAt = rand(1.2, 3.0);
  let blinkStart = -1;
  let blinkDur = 0.13;
  let queuedDouble = false;

  /* ── 视线微跳（saccade），外部拿去偏移 lookAt 目标 ── */
  const saccade = new THREE.Vector3();

  /* ── 重心：几秒换一次脚，极慢 ── */
  let weightShift = 0;
  let weightTarget = 0;
  let nextWeightAt = rand(5, 10);

  /**
   * 推进一帧。
   * @param {number} dt 秒
   * @returns {{
   *   bones: Record<string, Array<{axis: string, deg: number}>>,
   *   blink: number,
   *   saccade: THREE.Vector3,
   *   breath: number,
   * }}
   */
  let focus=0;
  function update(dt,working=false) {
    // 力量动作先稳住躯干，完成后用较慢的呼气和抬肩回到静息幅度。
    focus+=((working?1:0)-focus)*(1-Math.exp(-dt*(working?9:2.6)));
    const loose=1-0.76*focus;
    t += dt;

    /* ── 眨眼 ── */
    if (blinkStart < 0 && t >= nextBlinkAt) {
      blinkStart = t;
      blinkDur = rand(0.11, 0.155);
      queuedDouble = Math.random() < 0.2; // 20% 双眨，破除机械感
    }
    let blink = 0;
    if (blinkStart >= 0) {
      const p = (t - blinkStart) / blinkDur;
      if (p >= 1) {
        blinkStart = -1;
        if (queuedDouble) {
          queuedDouble = false;
          nextBlinkAt = t + rand(0.06, 0.11);
        } else {
          nextBlinkAt = t + rand(2.8, 5.2); // ≈ 15–20 次/分
        }
      } else {
        // 闭得快、开得慢
        const tri = p < 0.42 ? p / 0.42 : 1 - (p - 0.42) / 0.58;
        blink = tri * tri * (3 - 2 * tri);
      }
    }

    /* ── 重心 ── */
    if (t >= nextWeightAt) {
      weightTarget = rand(-1, 1);
      nextWeightAt = t + rand(7, 14);
    }
    weightShift += (weightTarget - weightShift) * Math.min(1, dt * 0.6);

    /* ── 呼吸（4 秒），胸腹相位差 0.6 ── */
    const phase=TAU*t/4+0.22*noise1(t*0.42,3);
    const breath=loose*Math.sin(phase+0.16*Math.sin(phase));
    const breath2=loose*Math.sin(phase-0.52);

    /* ── 慢摆（9 / 13 秒） ── */
    const sway = loose*Math.sin((TAU * t) / 9.0);
    const sway2 = loose*Math.sin((TAU * t) / 13.0 + 1.1);

    /* ── 头颈微动 ── */
    const headYaw = noise1(t * 0.55, 1) * 1.6;
    const headPitch = noise1(t * 0.47, 2) * 1.1;
    const headRoll = noise1(t * 0.39, 3) * 0.9;

    /* ── 视线微跳 ── */
    // 单位是**度**（±1.4° 的视角），由 rig 乘距离换成米再加到目标点上。
    // 2026-11-25 之前 rig 把它当米直接加，1.6m 处等于 ±41°，目标点一直在飘。
    saccade.set(noise1(t * 0.9, 7) * 1.4, noise1(t * 0.8, 8) * 0.9, 0);

    // 轴符号提示：+right = 抬头/后仰，+up = 向角色左侧，+forward = 向角色右侧歪
    //            右臂 +up = 向前，左臂 +up = 向后（T-pose 反对称）
    const bones = {
      hips: [
        { axis: 'forward', deg: sway * 1.3 + weightShift * 1.1*loose },
        { axis: 'up', deg: sway2 * 0.9 },
      ],
      spine: [
        { axis: 'right', deg: breath * 0.7 },
        { axis: 'forward', deg: -sway * 0.8 },
      ],
      chest: [{ axis: 'right', deg: breath2 * 1.1 + breath * 0.4 }],
      neck: [
        { axis: 'up', deg: headYaw * 0.4 },
        { axis: 'right', deg: headPitch * 0.4 },
      ],
      head: [
        { axis: 'up', deg: headYaw },
        { axis: 'right', deg: headPitch + breath * 0.25 },
        { axis: 'forward', deg: headRoll },
      ],
      rightUpperArm: [{ axis: 'up', deg: sway * 0.9 }],
      leftUpperArm: [{ axis: 'up', deg: loose * Math.sin(TAU*t/9-0.33) * 0.76 }],
      // 抬肩：右 = forward 负转，左 = forward 正转
      rightShoulder: [{ axis: 'forward', deg: -breath * 0.9 }],
      leftShoulder: [{ axis: 'forward', deg: loose*Math.sin(phase-0.24)*0.78 }],
    };

    const restHands={
      left: 8.5 + 2.2*noise1(t*0.76,2) + 1.6*breath2,
      right: 10 + 2.5*noise1(t*0.81,5) + 1.5*breath,
    };
    saccade.multiplyScalar(loose);
    return { bones, blink, saccade, breath, restHands, focus };
  }

  return {
    update,
    get time() {
      return t;
    },
  };
}
