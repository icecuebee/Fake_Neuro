/**
 * 身体占用仲裁（谁现在有权动她）
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要它
 * ══════════════════════════════════════════════════════════════
 * 在她身上，同一时刻可能有四个来源想驱动身体：
 *
 *   dialogue  玩家说了一句话，LLM 给了计划        —— 最高
 *   reflex    她看见你抬手/挥手，条件反射回声      —— 中
 *   recall    「你刚才走开了」这类记得的事          —— 低
 *   idle      呼吸、微动（不经过这里，只是概念上的底）
 *
 * 现在的代码靠**调用顺序 + 一个布尔**维持秩序（`playBuilt` 前先看
 * `reactionFired`、回想还要求 `!reactionFired`）。这在两条路时够用，
 * 但它把"谁优先"写进了流程的先后，一旦加第三条路（现场控制、主动发起、
 * 群体对话）就会静默重叠：台词叠在一起、两个手势抢同一个手臂通道。
 *
 * 所以把规则提出来，变成**有名字、可断言**的东西：
 *
 *   1. 高优先级可以抢占低优先级（对话 > 反射 > 回想）
 *   2. **同优先级在持有期内不能再抢** —— "0.8 s 内只反应一次"，
 *      否则你连按两下，她两次回声叠成抽筋
 *   3. 低优先级抢不到就**让位**，并且要能说清是让给谁（日志/面板用）
 *   4. 锁**按时过期** —— 任何来源忘记 release（异常、切标签页、模型卡住）
 *      都不会把她永久锁死。这是最关键的一条：宁可偶尔重叠，也不要卡住
 *
 * 它不播任何东西，也不认识 plan。只回答一个问题：
 * **"此刻这个来源能拿到身体吗？"**
 */

/** 优先级：数字大的赢。改这里就等于改产品规则，别在调用点临时调数值。 */
export const PRIORITY = Object.freeze({
  idle: 0,
  recall: 1,
  reflex: 2,
  dialogue: 3,
});

/** 默认持有期。反射/回想的动作大约 1.2 s，0.8 s 内不许别人抢。 */
export const DEFAULT_HOLD_MS = 800;

/**
 * @param {object} [o]
 * @param {() => number} [o.now] 时钟（毫秒；测试注入）
 * @param {number} [o.holdMs] 默认持有期
 */
export function createArbiter(o = {}) {
  const { now = () => performance.now(), holdMs = DEFAULT_HOLD_MS } = o;

  /** @type {{source:string, prio:number, since:number, holdMs:number}|null} */
  let holder = null;

  const stats = { granted: 0, denied: 0, preempted: 0, expired: 0, bySource: {}, deniedBy: {} };
  for (const k of Object.keys(PRIORITY)) {
    stats.bySource[k] = 0;
    stats.deniedBy[k] = 0;
  }

  function prioOf(source) {
    const p = PRIORITY[source];
    if (typeof p !== 'number') {
      // 拼错名字会让一次调用静默变成"最低优先级"，比抛错难查得多
      throw new Error(`arbiter: 未知来源 "${source}"（可用：${Object.keys(PRIORITY).join(' / ')}）`);
    }
    return p;
  }

  function isExpired(t) {
    return !!holder && t - holder.since >= holder.holdMs;
  }

  /** 当前持有者；已过期的清掉并标记（顺手记一次，方便观察锁有没有被漏放） */
  function liveHolder() {
    if (!holder) return { h: null, expired: false };
    if (isExpired(now())) {
      stats.expired += 1;
      holder = null;
      return { h: null, expired: true };
    }
    return { h: holder, expired: false };
  }

  function view(h) {
    return h ? { source: h.source, prio: h.prio, ageMs: Math.round(now() - h.since) } : null;
  }

  const api = {
    /**
     * 申请身体。
     *
     * @param {'dialogue'|'reflex'|'recall'|'idle'} source
     * @param {{holdMs?:number}} [opts] holdMs 按本次动作时长给（台词长就多占一会儿）
     * @returns {{granted:boolean, reason:string, holder:{source:string,prio:number}|null}}
     *   reason: idle / renew / preempt / expired / lower-priority / busy
     */
    request(source, opts = {}) {
      const prio = prioOf(source);
      const t = now();
      const want = Number.isFinite(opts.holdMs) ? Math.max(50, opts.holdMs) : holdMs;
      const { h: cur, expired } = liveHolder();
      const at = cur ? { source: cur.source, prio: cur.prio } : null;

      const deny = (reason) => {
        stats.denied += 1;
        stats.deniedBy[source] += 1;
        return { granted: false, reason, holder: at };
      };
      const grant = (reason) => {
        holder = { source, prio, since: t, holdMs: want };
        stats.granted += 1;
        stats.bySource[source] += 1;
        if (reason === 'preempt') stats.preempted += 1;
        return { granted: true, reason, holder: { source, prio } };
      };

      if (!cur) return grant(expired ? 'expired' : 'idle');
      if (cur.source === source) {
        // 同一来源重入 = 续锁（她正在做同一件事，不能算"抢"）
        holder = { source, prio, since: t, holdMs: want };
        return grant('renew');
      }
      if (prio > cur.prio) return grant('preempt');
      return deny('lower-priority');
    },

    /** 主动结束占用。没拿到锁也能安全调用。 */
    release(source) {
      if (holder && holder.source === source) holder = null;
    },

    /**
     * 只问不申请："此刻这个来源拿得到吗？"
     *
     * 用处：回想是**消费语义**（`memory.takeRecall` 之后那条记忆就没了），
     * 所以要先问一句再决定消不消费。真正播放时还会再 request 一次（同一来源
     * 算续锁，不会丢）。
     */
    canTake(source) {
      const prio = prioOf(source);
      const { h } = liveHolder();
      if (!h) return true;
      return h.source === source || prio > h.prio;
    },

    /** 时间到了但没人来申请，也把锁收掉（面板/测试要看干净状态） */
    tick() {
      liveHolder();
    },

    get holder() {
      return view(liveHolder().h);
    },

    stats() {
      return {
        ...stats,
        bySource: { ...stats.bySource },
        deniedBy: { ...stats.deniedBy },
        holder: view(liveHolder().h),
      };
    },

    reset() {
      holder = null;
      stats.granted = 0;
      stats.denied = 0;
      stats.preempted = 0;
      stats.expired = 0;
      for (const k of Object.keys(stats.bySource)) {
        stats.bySource[k] = 0;
        stats.deniedBy[k] = 0;
      }
    },
  };

  return api;
}
