/**
 * 眼骨行程 —— `VRMLookAtRangeMap.outputScale`
 *
 * 为什么单独一个文件：
 *   这是"她到底有没有在看你"这件事的**唯一物理上限**。之前排查了三轮才定位到它
 *   （先是怪目标取成了镜头，改完发现还是不动，最后才量到眼球世界转角只有 12°），
 *   所以它必须能被单独读到、单独断言，而不是埋在 rig 里当一行魔数。
 *
 *   但定位到它不代表它是病因。真正让"她没有在看你"的是头不转（见下方常量注释）；
 *   行程只是把责任揽了过去。这个文件因此也负责把"试过了、不行"记下来。
 *
 * 语义（读 three-vrm 源码确认，不是凭记忆）：
 *   `VRMLookAtRangeMap.map(src) = outputScale * saturate(|src| / inputMaxValue)`
 *   - `inputMaxValue`：输入角的上限（度），超过就饱和，**默认 90**
 *   - `outputScale`  ：对 bone applier 而言是**最大转角（度）**，VRM 1.0 默认 10
 *   符号在外层处理（源码里 `if (yaw < 0) 用 Inner，else 用 Outer`），
 *   所以 Inner/Outer 只是"往内/往外"两套，跟正负无关。
 *
 * ⚠ 2026-11-25 第二个修正：`inputMaxValue` 也必须改，否则增益是 1/9。
 *   只改 outputScale 的话，"眼 10°"的真实含义是"输入 90° 才输出 10°"，
 *   于是残差 8° 时眼球只转 0.9° —— 画面上是"眼球根本没动，头微微偏"。
 *   S1b 把需求切成 0–10° 的残差交给眼睛，而这个区间恰好是增益最吃亏的地方。
 *   把 inputMaxValue 一起写成与行程相同的值，映射就变成：
 *     |输入| ≤ 10° → 一比一（看得见的侧视）
 *     |输入| > 10° → 封顶 10°（不会翻白眼，正是实测出来的眼眶边界）
 *   这不是"调大行程"，输出上限一个字没变，仍然是最多转 10°。
 *
 * 关键推论：**改 outputScale 只改幅度，不改形状。**
 *   映射始终是线性的，20° 行程就是 8° 行程的 2.5 倍，方向判断一个字都不会变 ——
 *   所以调这个数绝不会"把方向调反"。反过来说：**方向对了但观感不对，就不该再往这个数上加**，
 *   那是头颈的活。
 */

/**
 * 水平单侧最大眼转（度）。
 *
 * ⚠ 2026-11-25 实测修正：这里是 10，不是最初设想的 25。
 *
 * 原计划按"人眼水平极限 45°、舒适区 30°"取 25°，但拿 AvatarSample_A 扫了
 * 0/8/12/15/18/22/25 七档（玩家固定在右侧 89°，脸部特写对照图见
 * `npm run eye:scan` 生成的 `shots/eye-range-ladder.png`，截图不入库）：
 *
 *   8°   虹膜已经贴到眼角，只剩一半在眼眶里
 *   12°  更贴边，上缘被眼睑压住
 *   18°  虹膜基本看不见，像眯起来的斜眼
 *   25°  只剩眼白 —— 就是"翻白眼"
 *
 * 这个模型的眼眶可视角度本来就窄，模型自带的 outputScale 正好是 **8°**，
 * 不是规范默认的 10° —— 作者是照着自己的眼眶调过的。
 * 所以"人偶感"的成因从来不是行程太小，而是**头不转**：眼球被逼着独自承担
 * 90° 的方位差，无论行程设多少都会顶到边。行程只是替头颈背锅。
 *
 * 取 10° 是"比原版略大、仍不越界"的一档：能看出"瞥了一眼"，但头一转，
 * lookAt 算的是**相对头部**的角，需要的眼转会自动变小、虹膜自己回到中间。
 * 也就是说：头颈接上以后，这个值大一点也不会翻白眼；头颈没接之前，多大都翻。
 */
export const EYE_RANGE_H = 10;

/**
 * 垂直单侧最大眼转（度）。
 *
 * 眼上抬比下压更受限，但同上，模型眼眶在纵向更窄（眉眼距离短），
 * 一起取 10°。抬头看玩家的高度差通常不足 10°，这个值实际很少吃满。
 */
export const EYE_RANGE_V = 10;

/**
 * 安全区间。低于 6° 等于没在动；高于 20° 在本模型上必然翻白眼
 * （22° 那档实测只剩眼白），所以上限压到 20 而不是生理上的 45。
 * 换模型要重新扫一遍这张表，别照搬。
 */
export const EYE_RANGE_SAFE = { min: 6, max: 20 };

/**
 * 已实测过的越界值，只用于文档与断言，不会生效。
 * 想复现"翻白眼"的现场，把 h 传 25 即可 —— clamp 会先把它夹到 20。
 */
export const EYE_RANGE_TESTED_BAD = 25;

const KEYS = [
  ['hIn', 'rangeMapHorizontalInner'],
  ['hOut', 'rangeMapHorizontalOuter'],
  ['vUp', 'rangeMapVerticalUp'],
  ['vDown', 'rangeMapVerticalDown'],
];

/**
 * 读出当前行程。返回 null 表示这个 applier 根本不是 bone 类型
 * （expression applier 用 blendshape 做视线，没有角度概念）。
 *
 * @param {object} applier vrm.lookAt.applier
 * @returns {{scale: Record<string, number>, inputMax: Record<string, number>} | null}
 */
export function readEyeRange(applier) {
  if (!applier) return null;
  const scale = {};
  const inputMax = {};
  for (const [k, prop] of KEYS) {
    const rm = applier[prop];
    if (!rm || typeof rm.outputScale !== 'number' || typeof rm.inputMaxValue !== 'number') {
      return null;
    }
    scale[k] = rm.outputScale;
    inputMax[k] = rm.inputMaxValue;
  }
  return { scale, inputMax };
}

/**
 * 把行程写死成指定角度，并把**输入饱和角一起写成同一个值**。
 * 幂等，重复调用没有副作用。
 *
 * 为什么要一起写 `inputMaxValue`：模型自带 90°，那意味着"输入 90° 才转满 10°"，
 * 增益 1/9。S1b 把 0–10° 的残差交给眼睛，而这一段恰好是增益最吃亏的地方 ——
 * 残差 8° 只转 0.9°，画面上就是"眼球没动、头微微偏"。
 * 写成同一个值之后，映射在 [0, 行程] 上严格一比一，之后封顶：
 * 小角度看得见侧视，大角度仍封在 10°（不会翻白眼）。
 *
 * 跟着**实际写入的** outputScale 走，而不是写一个固定常量：
 * 否则有人把水平行程改成 12° 而饱和角还停在 10°，增益变成 1.2，
 * 虹膜会比行程更早被推出去。
 *
 * @param {object} applier vrm.lookAt.applier
 * @param {{h?: number, v?: number}} [want]
 * @returns {{ok: boolean, reason?: string, before: object|null, after: object|null, clamped: boolean}}
 */
export function setEyeRange(applier, want = {}) {
  const before = readEyeRange(applier);
  if (!before) {
    return {
      ok: false,
      reason: 'applier 不是 bone 类型（没有 rangeMap），眼睛行程改不了',
      before: null,
      after: null,
      clamped: false,
    };
  }

  const clamp = (x) => Math.min(EYE_RANGE_SAFE.max, Math.max(EYE_RANGE_SAFE.min, x));
  const h = clamp(want.h ?? EYE_RANGE_H);
  const v = clamp(want.v ?? EYE_RANGE_V);

  applier.rangeMapHorizontalInner.outputScale = h;
  applier.rangeMapHorizontalOuter.outputScale = h;
  applier.rangeMapVerticalUp.outputScale = v;
  applier.rangeMapVerticalDown.outputScale = v;

  // 一比一：饱和角 = 该轴的行程
  applier.rangeMapHorizontalInner.inputMaxValue = h;
  applier.rangeMapHorizontalOuter.inputMaxValue = h;
  applier.rangeMapVerticalUp.inputMaxValue = v;
  applier.rangeMapVerticalDown.inputMaxValue = v;

  return {
    ok: true,
    before,
    after: readEyeRange(applier),
    clamped: h !== (want.h ?? EYE_RANGE_H) || v !== (want.v ?? EYE_RANGE_V),
  };
}

/**
 * 给定目标方位角，算眼睛实际会转多少度。纯算术，用来在 node 里断言语义。
 *
 * 默认按"一比一 + 封顶"算（`inputMaxValue` 取 `outputScale`），
 * 也就是当前实际生效的映射。要复现模型自带的 1/9 增益，显式传第三个参数 90。
 *
 * 注意：这是**单眼**的理论值。左右眼会因为眼眶朝向略有差异，
 * 实测世界四元数差个 1–2° 是正常的，不要拿它当精确对账。
 *
 * @param {number} inputDeg 目标相对头部正前方的方位角（度，带符号）
 * @param {number} outputScale 行程（度）
 * @param {number} [inputMaxValue] 输入饱和角（度），默认等于 outputScale
 */
export function eyeAngleFor(inputDeg, outputScale, inputMaxValue = outputScale) {
  const t = Math.min(1, Math.abs(inputDeg) / inputMaxValue);
  return Math.sign(inputDeg) * t * outputScale;
}
