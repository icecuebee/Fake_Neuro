/**
 * 感知层的单一配置点
 *
 * 为什么要有这个文件（而不是在 main.js 里直接 new gate）：
 *   视野锥的**判定**（gate.js）和视野的**画法**（minimap.js）必须读同一组角度。
 *   分两处写，第一次调参就会画出一个锥、判一个锥 —— 面板说"看不见"，
 *   线框却罩着人，比没有线框更难排查。
 *
 * 数字仍然全部来自 gate.js 的 DEFAULTS，这里不做第二份拷贝，
 * 只提供一个显式的运行时对象。将来接滑杆调参也只改这里。
 */

import { DEFAULTS } from './gate.js';

export const PERCEPTION = { ...DEFAULTS };

/** 门控节拍（Hz）。人眼注意切换有 200–300ms 滞留，12.5Hz 已经比人快。 */
export const GATE_HZ = 12.5;
export const GATE_PERIOD = 1 / GATE_HZ;
