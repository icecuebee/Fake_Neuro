/**
 * 安全模式与能力检测：出问题时用 ?safe=1 打开，关掉花哨特效再试一次。
 */

export function isSafeMode(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("safe") === "1";
  } catch {
    return false;
  }
}

/** three r182 需要 WebGL2；老显卡 / 关了硬件加速的浏览器会没有 */
export function supportsWebGL2(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2"));
  } catch {
    return false;
  }
}
