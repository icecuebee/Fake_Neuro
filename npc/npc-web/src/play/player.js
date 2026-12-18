/**
 * 播放器：把编译好的计划按时间轴推到 rig 上
 *
 * 几个必须处理的细节：
 *   1. 打断：新计划到来时，实时手势继承姿势与速度，旧版对照用 220ms 淡出
 *   2. 空档：说话结束后回到 idle，但不要瞬间归零
 *   3. 注视：由 gaze 事件驱动，没有事件时默认看玩家（人也是这样）
 */

import { createMotionFilter } from './motionFilter.js';
import { sampleCompiled } from '../compile/compile.js';

// 新计划从起手阶段开始时，拿刚刚显示的姿势填补尚未抬起的那部分。
// 只接同侧且即将使用的手臂。已经进入重拍、另一侧和长空档照常跟随目标。
function armHandoffs(compiled, time, pose) {
  const links = [];
  for (const side of ['left','right']) {
    const upper = side+'UpperArm';
    if (!pose[upper]) continue;
    const windows = [];
    for (const g of compiled.gestures) {
      if (!g.ch.startsWith('arm')) continue;
      const keys = g.bones[upper]?.[0]?.keys;
      if (keys) windows.push({start:g.t0,end:g.t0+g.dur*keys[1][0]});
    }
    const keys = compiled.motion.body?.find(track => track.bone===upper)?.keys ?? [];
    for (let i=1; i<keys.length; i++) {
      if (!keys[i-1].curves && keys[i].curves) windows.push({start:keys[i-1].t,end:keys[i].t});
    }
    const first = windows.filter(w => w.end>time).sort((a,b) => a.start-b.start)[0];
    if (!first) continue;
    // 离下一次起手越远，保留的姿势越少。计划迟到且起手已过半时，直接跟随当前目标。
    const wait = Math.max(0,(first.start-time-0.12)/0.4);
    const late = Math.max(0,(time-first.start)/(first.end-first.start)*2);
    const fade = Math.max(wait,late);
    if (fade<1) links.push({...first,side,pose,weight:1-fade*fade*(3-2*fade)});
  }
  return links;
}

function applyHandoff(link, time, bones) {
  const { start,end,side,pose } = link;
  if (time>=end) return;
  const u = Math.max(0,(time-start)/(end-start));
  const release = 1-u*u*u*(10+u*(6*u-15));
  for (const suffix of ['Shoulder','UpperArm','LowerArm','Hand']) {
    const bone = side+suffix;
    if (!pose[bone]) continue;
    const curves = bones[bone] ??= [];
    for (const c of pose[bone]) {
      curves.push({...c,w:c.w*release*link.weight});
    }
  }
}

/** 打断时旧动作的释放时长 */
const RELEASE_MS = 220;

/**
 * @param {object} rig
 * @param {object} [opts]
 * @param {() => number} [opts.now] 秒级时钟。只用来算「上一段多久以前结束」，
 *        动画本身仍然按 dt 累加 —— 注入是为了自检能塞假时钟。
 */
export function createPlayer(rig, opts = {}) {
  const now = opts.now ?? (() => performance.now() / 1000);

  /** @type {ReturnType<import('../compile/compile.js').compilePlan>|null} */
  let current = null;
  let elapsed = 0;
  const motion = createMotionFilter();
  let displayed = {}, handoffs = [];
  let bodyMs = 0, targetOffset = 0, lastWord = -1;

  // 只校正身体时钟。每帧限制在原速的 0.65~1.35 倍，避免补播、倒放和口型跳帧。
  function word(compiled, charIndex) {
    if (!playing || current !== compiled || source === 'replay' ||
        !Number.isInteger(charIndex) || charIndex <= lastWord) return;
    const expected = compiled.motion?.grid[charIndex];
    if (!Number.isFinite(expected)) return;
    lastWord = charIndex;
    targetOffset = Math.max(-320, Math.min(320, expected - elapsed));
  }
  let playing = false;
  /** 这一段是谁起的（对话 / 反射 / 回想 / 重放 / 手动）。回灌时要如实说 */
  let source = null;

  /**
   * 上一段的结局。**必须区分 cut 与 finished** ——
   * 回灌如果把「被玩家连发第二句掐掉」说成「演完了」，她就会以为
   * 观众看到了完整的动作，然后不再补 —— 而观众实际只看到开头。
   */
  let last = null;

  /** 打断残留：冻结的旧取样，按权重线性释放 */
  let ghost = null;
  let ghostAge = 0;

  /** 调试用：上一帧的活动 token */
  let activeTokens = [];

  /** 一个计划里出现的全部动作 token（去重，保持出现顺序） */
  function tokensOf(compiled) {
    const out = [];
    for (const g of compiled?.gestures ?? []) {
      if (g.token && !out.includes(g.token)) out.push(g.token);
    }
    for (const track of compiled?.motion?.body ?? []) {
      const token = 'body:' + track.part;
      if (!out.includes(token)) out.push(token);
    }
    const mind = compiled?.motion?.mind;
    if (mind && !mind.still && (mind.state !== 'calm' || mind.to)) {
      for (const token of ['body:head', 'body:torso']) if (!out.includes(token)) out.push(token);
    }
    return out;
  }

  /** 记下上一段的结局。at 用注入时钟，和回灌的 agoSec 同一个口径 */
  function closeLast(outcome) {
    if (!current) return;
    last = {
      tokens: tokensOf(current),
      outcome,
      playedSec: elapsed / 1000,
      durationSec: current.durationMs / 1000,
      endedAt: now(),
    };
  }

  /**
   * @param {object} compiled
   * @param {object} [playOpts]
   * @param {string} [playOpts.source] 是谁起的：dialogue / reflex / recall / replay / manual
   * @param {object} [playOpts.continuationOf] 同一句的起势计划，接管时不记作打断
   * @param {number} [playOpts.startAtMs]
   *        **从时间轴的第几毫秒开始播**，不是从 0。
   *
   *        流式让台词先出口（~1.4 s），而身体要等整包（~2.0 s）。等身体到时，
   *        这句话已经说了 0.6 s —— 此刻若从 0 开始播，口型会整整落后 0.6 s，
   *        比"少一个起手动作"糟得多（P2 的判据就是口型）。
   *
   *        所以这里把时钟拨到"这句话现在说到第几毫秒"。副作用是已经过去的
   *        动作不再重播（它们本就该在过去发生），首帧可能直接落在某个动作的
   *        中间。实时动作从当前关节位置和速度接手，旧计划仍用 ghost 过渡。
   */
  function play(compiled, playOpts = {}) {
    // 同一句的完整计划接管预览时，保留已跟随语音校正的身体时差。
    const continuing = playing && current && playOpts.continuationOf === current;
    const phase = continuing ? bodyMs - elapsed : 0;
    if (playing && current) {
      // 没播完就被替换 = 被打断。这一笔要在覆盖 current 之前记。
      if (playOpts.continuationOf !== current) closeLast('cut');
      ghost = current.motion || compiled.motion ? null : sampleCompiled(current, elapsed).bones;
      ghostAge = 0;
    }
    if (compiled.motion) ghost = null;
    else motion.reset();
    current = compiled;
    // 过期的实时动作不再补播。旧版对照仍沿用从头起播的行为。
    const wantAt = Number(playOpts.startAtMs) || 0;
    elapsed = compiled.motion ? Math.max(0, Math.min(wantAt, compiled.durationMs))
      : wantAt > 0 && wantAt < compiled.durationMs ? wantAt : 0;
    bodyMs = Math.max(0, Math.min(compiled.durationMs, elapsed + phase));
    handoffs = compiled.motion ? armHandoffs(compiled,bodyMs/1000,displayed) : [];
    if (!continuing) { targetOffset = 0; lastWord = -1; }
    playing = true;
    source = playOpts.source ?? 'dialogue';
    rememberMind();
    activeTokens = [];
  }

  // 无声反射和历史重放不改写当前对白留下的心态。
  function rememberMind() {
    if (source !== 'reflex' && source !== 'replay') rig?.motor?.observe(current.motion?.mind, bodyMs / 1000);
  }

  function stop({ reset = false } = {}) {
    handoffs = [];
    if (reset) { rig?.motor?.reset(); motion.reset(); displayed = {}; }
    ghost = null;
    if (playing) closeLast('cut');
    playing = false;
    current = null;
    source = null;
    activeTokens = [];
  }

  /**
   * 推进一帧，产出给 rig.apply 的参数。
   * @param {number} dt 秒
   * @returns {{
   *   gestureBones: Record<string, Array<{axis:string,deg:number,w:number}>>,
   *   expressions: Record<string, number>,
   *   mouth: {shape:string,open:number}|null,
   *   gaze: string,
   *   activeTokens: string[],
   *   progress: number,
   *   playing: boolean,
   * }}
   */
  function sample(dt) {
    const dtMs = dt * 1000;

    /** @type {Record<string, Array<{axis:string,deg:number,w:number}>>} */
    let gestureBones = {};
    const dynamic = !!current?.motion;
    let expressions = {};
    let mouth = null;
    let gaze = 'player';

    if (playing && current) {
      elapsed += dtMs;
      const error = elapsed - dtMs + targetOffset - bodyMs;
      const limit = dtMs * 0.35;
      bodyMs += dtMs + Math.max(-limit, Math.min(limit, error));
      rememberMind();
      const s = sampleCompiled(current, elapsed, bodyMs);
      activeTokens = s.activeTokens;

      for (const [bone, list] of Object.entries(s.bones)) {
        gestureBones[bone] = list.map((r) => ({ ...r }));
      }
      expressions = s.expressions;
      mouth = s.mouth;

      // 当前生效的注视事件（后到的覆盖先到的）
      for (const g of current.gaze) {
        if (elapsed >= g.t0 * 1000 && elapsed <= (g.t0 + g.dur) * 1000) {
          gaze = g.target;
        }
      }

      if (elapsed >= current.durationMs && bodyMs >= current.durationMs) {
        // 自然播完。和 'cut' 是两种结局，回灌的说法完全不同
        closeLast('finished');
        playing = false;
        current = null;
        activeTokens = [];
      }
    }

    // stop() 立即取消旧意图，但允许关节带着原速度回到站姿。
    if (dynamic) for (const link of handoffs) applyHandoff(link,bodyMs/1000,gestureBones);
    if (dynamic || motion.active) gestureBones = motion.step(gestureBones, dt);
    displayed = dynamic || motion.active ? gestureBones : {};

    /* ── 打断残留释放 ── */
    if (ghost) {
      ghostAge += dtMs;
      const a = 1 - ghostAge / RELEASE_MS;
      if (a <= 0) {
        ghost = null;
      } else {
        const k = a * a; // 二次缓出，收得干脆
        for (const [bone, list] of Object.entries(ghost)) {
          const target = (gestureBones[bone] ||= []);
          for (const r of list) {
            // ghost 的 w 乘 k 后并进当前通道；deg 保持原目标
            const existing = target.find((x) => x.axis === r.axis && Math.abs(x.deg - r.deg) < 1e-3);
            if (existing) existing.w = Math.max(existing.w, r.w * k);
            else target.push({ ...r, w: r.w * k });
          }
        }
      }
    }

    const progress = current ? Math.min(1, elapsed / current.durationMs) : 0;

    return { gestureBones, expressions, mouth, gaze, activeTokens, progress, playing };
  }

  return {
    play,
    word,
    get bodyMs() { return bodyMs; },
    get dynamic() { return !!current?.motion; },
    stop,
    sample,
    get playing() {
      return playing;
    },
    get elapsedMs() {
      return elapsed;
    },
    get durationMs() {
      return current?.durationMs ?? 0;
    },
    get progress() {
      return current ? Math.min(1, elapsed / current.durationMs) : 0;
    },
    /**
     * 身体此刻的状态快照，给 brain/selfState.js 用（她自己的本体感觉）。
     *
     * 只有两个字段是必须的：**现在在演什么**、**上一段怎么结束的**。
     * 多给的东西（ghost、骨骼）一律不带 —— 回灌进 prompt 的是离散事实，
     * 不是角度数值（和「LLM 只输出离散决策」是同一条约束的镜像）。
     */
    get state() {
      const durationSec = current ? current.durationMs / 1000 : 0;
      /** @type {any} */
      const s = {
        playing,
        tokens: current ? tokensOf(current) : [],
        active: [...activeTokens],
        elapsedSec: elapsed / 1000,
        durationSec,
        source,
        last: null,
      };
      if (last) {
        s.last = {
          tokens: last.tokens,
          outcome: last.outcome,
          playedSec: last.playedSec,
          durationSec: last.durationSec,
          agoSec: Math.max(0, now() - last.endedAt),
        };
      }
      return s;
    },
  };
}
