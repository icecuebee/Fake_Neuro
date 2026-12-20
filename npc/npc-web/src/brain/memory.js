/**
 * 工作记忆（S3）
 *
 * ══════════════════════════════════════════════════════════════
 * 它记的不是「聊天记录」，是「她这个人还记得什么」
 * ══════════════════════════════════════════════════════════════
 * S2.5 之前有三份互不相认的短时状态散在别处：
 *   · brain/index.js 的 memory[] —— 只记对话文本，容量 4，且**只有 LLM 模式**才喂进 prompt
 *   · gate.js 的 frame.memory[] —— 记「看不见之后残留的位置」，只画面板上
 *   · reaction.js 的 pendingMiss —— 记「刚才有一次没被看见的动作」，TTL 硬编码 8 秒
 *
 * S3 把它们收成一份，并且补上最关键的空白：**last_seen**
 *   —— 上次看见的是谁、多久前、当时在做什么、可见性如何、把握多大。
 *
 * ══════════════════════════════════════════════════════════════
 * 衰减复用同一套常数，不另起一套
 * ══════════════════════════════════════════════════════════════
 * gate.js 里早就有 `ttl: 8.0 / tau: 4.0`，并且 `memoryOf()` 用的就是
 * `exp(-age / tau)`。她的「记得刚才看见你」和「记得刚才跟你聊过」本来
 * 就该是同一条遗忘曲线 —— 所以这里**直接 import DEFAULTS**，不写第二个数。
 * check-memory.js 的 A 节会把「两边是同一个值」钉住，防止哪天有人偷偷改。
 *
 * ══════════════════════════════════════════════════════════════
 * 最重要的一条：记忆不许比当时的感知更确定
 * ══════════════════════════════════════════════════════════════
 * 具身对等契约在记忆层同样成立。看不见的时候你做了什么，她**不知道**，
 * 记忆里也不能凭空多出一条。所以：
 *   · seen === false 的帧，一个动作都不写，只累积「这段时间没看见」
 *   · 余光 / 半遮挡 / 识别器在猜 → 记成 `glimpsed`，台词只能是疑问句
 *   · 清清楚楚看见并认出 → 才记成 `observed`，可以断言
 *   · `heard` 只写「听见那边有动静」，不推断是什么动静
 *
 * 规划里那句验收「背对她做动作再转回来，她提『你刚才是挥手吗』」，
 * 严格按字面实现会破契约：她在正后方根本没有获得「挥手」这个信息。
 * 本版改成因果成立的同义场景：**在余光里做动作 → 走开 → 回正面**，
 * 她扫到过一点但没看清，回来才敢用疑问句提。纯背后做动作的反证见
 * memory-e2e 的【3】：那种情况她**不提任何具体动作**。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么用「片段（episode）」而不是每帧刷新 lastSeen
 * ══════════════════════════════════════════════════════════════
 * 若每帧 seen 都把 lastSeen.at 刷成当前时刻，「多久前看见」永远是 0 秒，
 * 衰减也就永远不发生。人记得的是「刚才那一段」：从看见开始、到看不见
 * 结束，中间这段里她看见了什么。所以：
 *   · seen 上升沿 → 开一段 episode
 *   · seen 期间   → 往里累加当段最强的动作结论
 *   · seen 下降沿 → 封存成 lastEpisode
 *   · 重新 seen   → 拿 absence 的时长 + lastEpisode 的内容结算一次回想
 *
 * 本模块不碰 DOM、不碰 three、不认识骨骼，只吃观测的离散结论。
 * 说什么由 brain/recall.js 决定，什么时候说由 play/recallTrigger.js 决定。
 */

import { createCupHistory } from './cupAgency.js';
import { DEFAULTS } from '../perceive/gate.js';

import {createExperience} from './experience.js';

export const MEMORY = Object.freeze({
  /** 最近几轮对话进 prompt。规划写死 3 */
  capacity: 3,
  /** 离开不足这么久不算「走开」，别为一次 teleport 抖动就发一句感慨 */
  minAwaySec: 1.2,
  /** 把握低于这个值，台词只能用疑问句 */
  uncertainBelow: 0.55,
  /** lastHit 兜底的有效期：动作播完 recognition 会回落成 none，但结论还在 */
  hitMaxAgeSec: 2.0,
});

/** 认知状态：她当时到底看清了没有 */
export const CERTAINTY = Object.freeze({
  OBSERVED: 'observed',
  GLIMPSED: 'glimpsed',
});

/** 给台词 / prompt 用的中文，别把内部 token 念给人听（§12 的契约延续到 S3） */
export const ACTION_CN = Object.freeze({
  reach_out: '伸出右手', look_up: '抬头', look_down: '低头', wave_left: '左手挥手', point_forward: '向前指',
  wave: '挥手',
  nod: '点头',
  thumbs_up: '竖拇指',
  raise_hand: '举手',
  shrug: '耸肩',
  shake: '摇头', palm_up: '摊手', hand_chest: '把手放在心口',
  lean_forward: '向前倾身', lean_back: '向后仰',
});

export const VIS_CN = Object.freeze({
  clear: '看得很清楚',
  partial: '被挡住一半',
  peripheral: '只在余光里',
  occluded: '被完全挡住',
  out_of_fov: '不在视野里',
  too_far: '太远了',
  too_close: '太近了',
});

/** 指数遗忘曲线。和 gate.js 的 memoryOf() 完全同一个式子 */
export function confidenceOf(age, tau = DEFAULTS.tau, ttl = DEFAULTS.ttl) {
  if (!Number.isFinite(age) || age < 0 || age > ttl) return 0;
  return Math.exp(-age / tau);
}

function clip(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/**
 * 判断这一帧的认知状态。返回 null = 没有值得记的动作结论。
 *
 * 余光 / 半遮挡 / 识别器明确标了 ambiguous —— 三种都只能算「瞥到」。
 * 这不是保守，是把 §9.2「seen 与 attended 分开」的原则延伸到记忆：
 * 扫到一团在动 ≠ 看清是哪个动作。
 */
function classify({ seen, visibility, recognition }) {
  if (!seen) return null;
  const sem = recognition?.sem;
  const ok = recognition?.reason === 'ok'
    && typeof sem === 'string'
    && sem !== 'none'
    && sem !== 'unknown';
  if (!ok) return null;
  if (visibility === 'peripheral' || visibility === 'partial' || recognition.ambiguous) {
    return CERTAINTY.GLIMPSED;
  }
  return CERTAINTY.OBSERVED;
}

/**
 * @param {object} [cfg]
 * @param {number} [cfg.ttl] 默认直接取 gate.js 的 DEFAULTS.ttl
 * @param {number} [cfg.tau] 默认直接取 gate.js 的 DEFAULTS.tau
 * @param {number} [cfg.capacity]
 * @param {number} [cfg.minAwaySec]
 * @param {() => number} [cfg.clock] 秒。测试里注入假时钟，页面里用 performance.now()
 */
export function createMemory(cfg = {}) {
  const experience=createExperience(cfg.style);
  const cupHistory=createCupHistory();
  const c = {
    ttl: cfg.ttl ?? DEFAULTS.ttl,
    tau: cfg.tau ?? DEFAULTS.tau,
    capacity: cfg.capacity ?? MEMORY.capacity,
    minAwaySec: cfg.minAwaySec ?? MEMORY.minAwaySec,
    clock: cfg.clock ?? (() => (typeof performance !== 'undefined'
      ? performance.now() / 1000
      : Date.now() / 1000)),
  };

  /** @type {{at:number, playerText:string, herText:string, emotion:string|null}[]} */
  let turns = [];
  /** 当前这段「看得见」。null = 现在看不见 */
  let episode = null;
  /** 上一次封存的「看得见」片段 */
  let lastEpisode = null;
  /** 当前这段「没看见」。null = 现在看得见 */
  let absence = null;
  /** 重新看见时结算出来、还没被消费的一次回想 */
  let pendingRecall = null;
  let prevSeen = false;
  let prevVisibility = null;

  const now = () => c.clock();

  /** 记一轮对话。由 brain/index.js 在计划校验成功之后调用（mock / LLM 两条模式都记） */
  function pushTurn({ playerText, herText, emotion = null, at = now(), initiative = false }) {
    turns.push({
      at,
      ...(initiative?{initiative:true}:{}),
      playerText: clip(playerText, 60),
      herText: clip(herText, 60),
      emotion: emotion ?? null,
    });
    while (turns.length > c.capacity) turns.shift();
    return turns.length;
  }

  /**
   * 把这一帧的动作结论累加进当前片段。
   *
   * **上升沿和持续 seen 都要调**：第一帧看见时往往正好是识别器给出结论
   * 的那一帧，只在「持续」分支里写会丢掉整段里唯一的一次动作（纯模块
   * 自检 C 节第一次跑就抓到了这个洞，页面里则表现为「站着不动时她不记」）。
   */
  function recordConclusion(ep, { visibility, recognition, lastHit }) {
    const cls = classify({ seen: true, visibility, recognition });
    if (cls && recognition?.sem) {
      // 只升不降：一段里先瞥见、后看清，按看清算；反过来不覆盖
      if (!ep.action
        || (ep.certainty === CERTAINTY.GLIMPSED && cls === CERTAINTY.OBSERVED)) {
        ep.action = recognition.sem;
        ep.certainty = cls;
      }
    }
    // lastHit 是「最近一次真的认出」—— 它比这一帧的瞬时结论更可信，
    // 所以不是「为空时才补」，而是**在有效期内覆盖**：
    //
    // 识别器在 2 帧起手时会把 wave 判成 raise_hand（§12.4① 的既有遗留），
    // 几百毫秒后改口成 wave，而 lastHit 只在 reason==='ok' 时覆写，
    // 最终留下的就是正确结论。真浏览器里余光挥手，第一版记忆写成了
    // 「好像在举手」，端到端【2】直接抓到了这一条 —— 记忆层不该比
    // 表达层更急，反射有 confirmSec，这里就用 lastHit 当最终结论。
    //
    // certainty 仍按**当前可见性**判：hit 只负责「是什么动作」，
    // 不负责「看清了没有」，余光不会因为有了 hit 就升级成 observed。
    const hit = lastHit && Number.isFinite(lastHit.ageSec)
      && lastHit.ageSec <= MEMORY.hitMaxAgeSec ? lastHit : null;
    if (hit?.sem && hit.sem !== 'none' && hit.sem !== 'unknown') {
      const vague = hit.ambiguous
        || visibility === 'peripheral' || visibility === 'partial'
        || hit.visibility === 'peripheral' || hit.visibility === 'partial';
      ep.action = hit.sem;
      ep.certainty = vague ? CERTAINTY.GLIMPSED : CERTAINTY.OBSERVED;
    }
  }

  /**
   * 每帧喂一次观测。只吃离散结论，不认识骨骼帧。
   *
   * @param {object} o
   * @param {number} o.now 秒（和管线同一个输入时钟）
   * @param {boolean} o.seen 门控这一帧看不看得见
   * @param {string|null} [o.visibility]
   * @param {boolean} [o.heard]
   * @param {number|null} [o.distance]
   * @param {object|null} [o.recognition] pipeline.observe 的结论
   * @param {object|null} [o.lastHit] 上一次真的认出的动作（含 ageSec）
   */
  function observe({ now: t, seen, visibility = null, heard = false,
    distance = null, recognition = null, lastHit = null }) {
    const isSeen = !!seen;

    if (isSeen && !prevSeen) {
      /* ── 重新看见：结算上一段 absence ── */
      if (absence) {
        const awaySec = Math.max(0, t - absence.since);
        if (awaySec >= c.minAwaySec) {
          const ep = lastEpisode;
          const glimpse = ep?.action && ep.certainty === CERTAINTY.GLIMPSED;
          pendingRecall = {
            at: t,
            kind: glimpse ? 'glimpse' : 'returned',
            awaySec: +awaySec.toFixed(3),
            sem: glimpse ? ep.action : null,
            certainty: glimpse ? ep.certainty : null,
            // 离开时她最后一刻的可见性，和「上次看见」的可见性是两件事
            visibility: absence.lastVisibility,
            lastVisibility: ep?.visibility ?? null,
            heard: !!absence.heard,
            // 把握按**离开时长**衰减：走开越久，越不敢肯定刚才那点印象
            confidence: +confidenceOf(awaySec, c.tau, c.ttl).toFixed(3),
            episodeAgeSec: ep ? +Math.max(0, t - ep.until).toFixed(3) : null,
          };
        }
        absence = null;
      }
      episode = {
        since: t,
        until: t,
        visibility,
        distance,
        action: null,
        certainty: null,
        heard: false,
      };
      // 别漏掉「刚看见的这一帧」：短动作常常在上升沿就给出结论
      episode.heard = !!heard;
      recordConclusion(episode, { visibility, recognition, lastHit });
    } else if (isSeen && episode) {
      /* ── 还在看：累加这一段的结论，但不重置「多久前」── */
      episode.until = t;
      if (visibility !== prevVisibility) episode.visibility = visibility;
      if (distance != null) episode.distance = distance;
      episode.heard = episode.heard || !!heard;
      recordConclusion(episode, { visibility, recognition, lastHit });
    } else if (!isSeen && prevSeen) {
      /* ── 刚看不见：封存片段，开始记「这段没看见」── */
      lastEpisode = { ...episode };
      episode = null;
      absence = {
        since: t,
        until: t,
        lastVisibility: visibility ?? prevVisibility ?? null,
        heard: !!heard,
      };
    } else if (!isSeen) {
      /* ── 一直看不见：绝不写动作，只延长时间和听觉 ── */
      if (absence) {
        absence.until = t;
        absence.heard = absence.heard || !!heard;
        if (visibility) absence.lastVisibility = visibility;
      } else {
        absence = {
          since: t, until: t,
          lastVisibility: visibility ?? prevVisibility ?? null,
          heard: !!heard,
        };
      }
    }

    prevSeen = isSeen;
    prevVisibility = visibility;
  }

  /** 供 prompt / 面板读的「上次看见」。当前正看着就用当前片段 */
  function seenSnapshot(t) {
    const ep = episode ?? lastEpisode;
    if (!ep) return null;
    const age = Math.max(0, t - ep.until);
    const conf = confidenceOf(age, c.tau, c.ttl);
    return {
      at: ep.until,
      ageSec: +age.toFixed(3),
      visibility: ep.visibility,
      distance: ep.distance,
      action: ep.action,
      actionCn: ep.action ? (ACTION_CN[ep.action] ?? null) : null,
      certainty: ep.certainty,
      heard: !!ep.heard,
      confidence: +conf.toFixed(3),
      expired: conf <= 0,
      ongoing: episode !== null,
    };
  }

  /**
   * 给 system prompt 的上下文块。**纯文本，不含任何内部 token 之外的实现细节**。
   *
   * 对话轮次按容量保留（亲口说过的话不按 8 秒过期），感知片段按 ttl 过滤，
   * 并且把「把握多少」明写出来 —— 这就是「记忆 + 不确定」在 LLM 侧的落地。
   */
  function contextLines(t = now()) {
    const lines = [];
    if (turns.length) {
      lines.push(`最近 ${turns.length} 轮对话（从旧到新）：`);
      turns.forEach((r, i) => {
        if(r.initiative){lines.push('  '+(i+1)+') 你主动问「'+r.herText+'」');return;}
        lines.push(`  ${i + 1}) 玩家「${r.playerText}」→ 你「${r.herText}」${r.emotion ? `（${r.emotion}）` : ''}`);
      });
    }

    const seen = seenSnapshot(t);
    if (seen && !seen.expired) {
      const bits = [
        `约 ${seen.ageSec.toFixed(1)} 秒前`,
        VIS_CN[seen.visibility] ?? seen.visibility ?? '看见过',
      ];
      if (seen.distance != null) bits.push(`${Number(seen.distance).toFixed(2)} m`);
      if (seen.actionCn) {
        bits.push(seen.certainty === CERTAINTY.GLIMPSED
          ? `好像在${seen.actionCn}（没看清）`
          : `在${seen.actionCn}`);
      } else {
        bits.push('没注意到有什么动作');
      }
      bits.push(`把握 ${Math.round(seen.confidence * 100)}%`);
      lines.push(`上次看见你：${bits.join(' · ')}`);
      if (seen.heard) lines.push('  那段里还听见你那边有动静（但没看见具体是什么）');
    } else if (lastEpisode) {
      lines.push('上次看见你：已经过去挺久了，细节记不清了');
    } else {
      lines.push('上次看见你：还没有印象（这是第一次注意到对方）');
    }

    if (absence) {
      const away = Math.max(0, (absence.until ?? t) - absence.since);
      lines.push(
        `此刻没看见你：已经 ${away.toFixed(1)} 秒` +
          `（离开时${VIS_CN[absence.lastVisibility] ?? '不在视野里'}）` +
          (absence.heard ? '，期间听见那边有动静' : ''),
      );
    }
    return lines;
  }

  /** 纯数据快照，给 F2 面板 / __npc / 端到端断言 / 日志用 */
  function snapshot(t = now()) {
    return {
      now: +t.toFixed(3),
      ttl: c.ttl,
      tau: c.tau,
      capacity: c.capacity,
      turns: turns.map((r) => ({ ...r })),
      lastSeen: seenSnapshot(t),
      absence: absence ? { ...absence } : null,
      pendingRecall: pendingRecall ? { ...pendingRecall } : null,
      episode: episode ? { ...episode } : null,
      prevSeen,
    };
  }

  /** 取走一次待回想（一次性）。超过 ttl 就当忘了，不能拿陈年旧事来搭话 */
  function takeRecall(t = now()) {
    if (!pendingRecall) return null;
    const age = t - pendingRecall.at;
    if (age > c.ttl || age < -0.001) {
      pendingRecall = null;
      return null;
    }
    const out = { ...pendingRecall };
    pendingRecall = null;
    return out;
  }

  /** 被 S2.5 的反应抢了话：这笔回想结清，不许下一帧再补一句 */
  function clearRecall() {
    pendingRecall = null;
  }

  function reset() {
    experience.reset();
    cupHistory.reset();
    turns = [];
    episode = null;
    lastEpisode = null;
    absence = null;
    pendingRecall = null;
    prevSeen = false;
    prevVisibility = null;
  }

  return {
    now,
    experience,
    cupHistory,
    pushTurn,
    observe,
    contextLines,
    snapshot,
    takeRecall,
    clearRecall,
    reset,
    get pendingRecall() {
      return pendingRecall ? { ...pendingRecall } : null;
    },
    get config() {
      return { ...c, clock: undefined };
    },
  };
}
