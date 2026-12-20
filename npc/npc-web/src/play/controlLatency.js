/**
 * 控制延迟：从"她的系统知道该动"到"她真的开始动"隔了多久
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么单独立一个指标
 * ══════════════════════════════════════════════════════════════
 * 之前所有延迟都记在"说出第一个字"（P4 首声）上，因为那时她唯一的行为
 * 就是说话。一旦开始测"现场控制"，问题变成**身体什么时候响应**：
 *
 *   reflex   你抬手 → 她回声         上限 500 ms，否则不像反射像思考
 *   dialogue 你回车 → 她起手做动作   2 s 级，那是模型决定的，不是控制环
 *
 * 两条路的判据完全不同，混在一起算平均会得出一个谁都对不上的数。
 * 所以按 source 分开记，只对 reflex 算"≤500 ms 的比例"。
 *
 * ══════════════════════════════════════════════════════════════
 * 两个定义上的坑
 * ══════════════════════════════════════════════════════════════
 * 1. 起点取"识别器第一次给出这个 token"的时刻，不是"你手抬起来"的时刻。
 *    后者包含人体运动时间（300 ms 上下），拿它算延迟等于把人的动作算进
 *    系统的账里 —— 那会让指标看起来永远不达标，而且改代码也没用。
 * 2. 样本容量固定（环形），只留最近 N 次。要看趋势不要看终身平均：
 *    十分钟前的那次卡顿和现在的实现没关系。
 */

/** 现场控制的判据：反射路径 ≤500 ms 算"当场"。 */
export const OK_MS = 500;

/**
 * @param {object} [o]
 * @param {number} [o.capacity] 保留最近多少次
 * @param {number} [o.okMs] 达标线
 */
export function createControlLatency(o = {}) {
  const { capacity = 40, okMs = OK_MS } = o;
  /** @type {{source:string, ms:number}[]} */
  let ring = [];

  function push(source, ms) {
    if (!Number.isFinite(ms) || ms < 0) return null;
    const v = Math.round(ms);
    ring.push({ source, ms: v });
    if (ring.length > capacity) ring = ring.slice(-capacity);
    return v;
  }

  /** 最近秩百分位（样本少时比插值诚实：n=1 时 p50=p90=那一个值） */
  function pct(sorted, p) {
    if (!sorted.length) return null;
    const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[i];
  }

  function summarize(list) {
    if (!list.length) return { n: 0, p50: null, p90: null, max: null, ok: 0, okRate: null };
    const ms = list.map((x) => x.ms).sort((a, b) => a - b);
    const ok = ms.filter((x) => x <= okMs).length;
    return {
      n: ms.length,
      p50: pct(ms, 50),
      p90: pct(ms, 90),
      max: ms[ms.length - 1],
      ok,
      okRate: Math.round((ok / ms.length) * 100) / 100,
    };
  }

  return {
    record: push,

    /** 整体 + 按来源 */
    stats() {
      const bySource = {};
      for (const s of new Set(ring.map((x) => x.source))) {
        bySource[s] = summarize(ring.filter((x) => x.source === s));
      }
      return { ...summarize(ring), okMs, bySource, samples: ring.slice() };
    },

    /** 面板/日志用的一行字。没有样本时返回 null，调用点自己决定写不写。 */
    format() {
      const s = summarize(ring);
      if (!s.n) return null;
      const parts = [`p50 ${s.p50} ms`];
      if (s.n >= 3) parts.push(`p90 ${s.p90} ms`);
      parts.push(`≤${okMs} ms ${s.ok}/${s.n}`);
      return parts.join(' · ');
    },

    /** 只给 reflex —— "现场"这个词只对它有定义 */
    reflexLine() {
      const r = summarize(ring.filter((x) => x.source === 'reflex'));
      if (!r.n) return null;
      return `反射 ${r.ok}/${r.n} 次 ≤${okMs} ms（p50 ${r.p50} · p90 ${r.p90}）`;
    },

    /**
     * 位置类反射（靠近 / 退开 / 看不清）。
     *
     * **必须和手势反射分开报**：手势那条含识别器的 362 ms 稳定确认，
     * 位置这条基本只差一帧（阈值一跨过就知道）。混进同一个 p50，
     * 手势的 360 ms 会被位置的一二十毫秒稀释成"看起来很快"，
     * 而下一次改识别器时又看不出变化 —— 两个数各自才说得清。
     */
    proximityLine() {
      const r = summarize(ring.filter((x) => x.source === 'proximity'));
      if (!r.n) return null;
      return `贴近 ${r.ok}/${r.n} 次 ≤${okMs} ms（p50 ${r.p50} · p90 ${r.p90}）`;
    },

    reset() {
      ring = [];
    },

    get size() {
      return ring.length;
    },
  };
}
