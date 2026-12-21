import { guide } from '../motion/body-director.mjs';
import { interactionGuide } from '../motion/interaction-plan.mjs';
import { orderGuide } from '../motion/turn-order.mjs';
const motionGuide = ['' , guide, interactionGuide, orderGuide].join('\n');
import {passRequest} from './standPickup.js';
/**
 * 大脑调度层
 *
 * 职责：拿到玩家输入 → 产出**已校验、可直接编译**的计划。
 * 它是「LLM 输出不可靠」这道坎的唯一兜底：
 *   1. 解析（容忍 markdown / 前后废话）
 *   2. 校验 + 归一化（中文 token、越界数值、缺省字段）
 *   3. 有一次机会把错误原文喂回模型让它自己改
 *   4. 还不行就退回一个安全的「沉默但活着」计划，不让主循环崩
 *
 * 第 4 步很重要：交互系统不能因为模型抽风就整场黑掉。
 */

import { validatePlan } from '../plan/validate.js';
import { LIMITS } from '../plan/schema.js';
import { propose } from './initiative.js';
import { agencyPrompt } from './cupAgency.js';
import { verbalRequest, cupContext, cupPrompt, decideCup } from './cupDecision.js';
import { assessHand, resolveHand, handCue, handPrompt, guardSpeech } from './handIntent.js';
import { buildSystemPrompt, buildUserMessage } from './prompt.js';
import { createMemory } from './memory.js';
import { createLLM, extractJSON } from './llm.js';
import { createPlanStreamReader } from './streamParse.js';
import { continueMind } from './continuity.js';
import { validateMind } from '../plan/mind.js';
import { interpret } from './interpret.js';
import { waitPrompt, decideWaiting } from './waiting.js';
import { resolvePickup } from './standPickup.js';
import { behaviorContext, behaviorPrompt, localChoice, resolveChoice } from './behavior.js';
import * as mockBrain from './mock.js';

/** 校验连续失败时的兜底计划：不动，只眨眼，说一句「嗯」 */
export function fallbackPlan(turnId) {
  return {
    turn_id: turnId,
    intent: '（校验失败，退回安全计划）',
    self_check: { want_to_convey: ['还在'] },
    utterance: { text: '嗯。', prosody: { rate: 1, pitch_shift: 0, volume: 0.85 } },
    timeline: [],
    gaze: [{ t0: 0, dur: 1.2, target: 'player' }],
    expression: [],
    locomotion: null,
  };
}

/**
 * @param {object} opts
 * @param {object} opts.persona
 * @param {'mock'|'llm'} opts.mode
 * @param {{endpoint:string, model:string, apiKey?:string, timeoutMs?:number, onEvent?:Function}} [opts.llmConfig]
 *        timeoutMs：单次请求的上限，默认 30 s。**没有超时是一次挂起就整场卡死** ——
 *        主循环会一直停在「思考中…」，玩家只能刷新页面。
 *        onEvent：llm.js 的内部重试（json_object 降级 / HTTP 错误）从这里冒出来，
 *        压测脚本靠它把"隐形重发"数清楚。
 * @param {Set<string>} [opts.availableExpressions]
 * @param {(s:string)=>void} [opts.onStatus]
 * @param {object} [opts.memory] S3 的 createMemory() 实例。
 *        由 main 注入**同一个**实例：主循环往里写感知观测，这里往里写对话轮次，
 *        两边读的是同一份记忆，不会出现「prompt 里的她」和「画面里的她」记性不同。
 */
export function createBrain(opts) {
  const { persona, availableExpressions, onStatus } = opts;
  let mode = opts.mode ?? 'mock';
  let llmConfig = opts.llmConfig ?? null;
  let llm = null;

  /** S3 工作记忆：最近 3 轮 + last_seen + absence，衰减复用 gate 的 ttl/tau */
  const mem = opts.memory ?? createMemory();
  let turnCounter = 0;

  function rebuildLLM() {
    llm = null;
    if (mode === 'llm' && llmConfig?.endpoint && llmConfig?.model) {
      llm = createLLM(llmConfig);
    }
  }
  rebuildLLM();

  function setMode(next) {
    mode = next;
    rebuildLLM();
  }

  function setLLMConfig(cfg) {
    llmConfig = cfg;
    rebuildLLM();
  }

  function status(msg) {
    onStatus?.(msg);
  }

  /** 把校验错误变成给模型看的一句话 */
  function repairMessage(errors) {
    return (
      '你刚才的输出没通过校验，问题如下：\n' +
      errors.map((e) => `- ${e}`).join('\n') +
      '\n请只输出修正后的 JSON，不要解释。'
    );
  }

  /**
   * @param {string} playerText
   * @param {object} [opts]
   * @param {object|null} [opts.gesture] S3.5：本轮断句窗口里认出的离散动作结论。
   *        没有输入过程 / 关掉开关 / 没看见时为 null —— 那两种大脑都走原逻辑。
   * @param {object|null} [opts.presence] 此刻的方位与可见性（perceive/presence.js
   *        的 presenceOf()）。null = 这一回合不注入当下观测，提示词逐字不变。
   * @param {object|null} [opts.self] 她自己身体此刻的状态（`player.state`）。
   * @param {object} [opts.behavior] 对话时的环境、原心态和上一行为。
   * @param {()=>boolean} [opts.isCurrent] 失效的请求不再写入对话记忆。
   * @param {boolean} [opts.stream] 单次覆盖流式开关。A/B 对照用 ——
   *        两边的 prompt / 记忆必须完全一样，否则测的是提示词长度不是流式。
   * @param {(p:{text:string, prosody:object, atMs:number}) => void} [opts.onPartial]
   *        **台词刚闭合**就回调（不等整个 JSON）。上层在这时开口说话。
   *        只在第一次尝试里回调：修复重试是"说错了重来"，那时台词已经出口。
   * @returns {Promise<{
   *   plan: object,
   *   behavior: object|null,
   *   raw: string,
   *   validation: {ok:boolean, errors:string[], warnings:string[]},
   *   repaired: boolean,
   *   latencyMs: number,
   *   source: 'mock'|'llm'|'fallback',
   *   attempts: number,
   *   failure: null|'network'|'timeout'|'invalid',
   *   usage?: object|null,
   *   utteranceLocked?: boolean,
   *   timings?: {firstDeltaMs:number|null, utteranceMs:number|null, completeMs:number|null, streamed:boolean},
   * }>}
   */
  async function think(playerText, opts = {}) {
    const t0 = performance.now();
    const deadline=()=>AbortSignal.timeout(opts.requestBudgetMs
      ? Math.max(1,Math.ceil(opts.requestBudgetMs-(performance.now()-t0)))
      : (llmConfig?.timeoutMs ?? 30_000));
    const requestSignal=()=>opts.signal?AbortSignal.any([opts.signal,deadline()]):deadline();
    turnCounter += 1;
    const turnId = turnCounter;
    const routeCup=opts.localCommands===true && passRequest(playerText) &&
      !!opts.behavior?.scene?.exchange;
    const gesture = opts.gesture ?? null;
    const presence = opts.presence ?? null;
    const previous = mem.snapshot(mem.now()).turns.at(-1);
    const invitation=opts.behavior?.invitation;
    const hand = assessHand(playerText,gesture,presence,opts.behavior?.scene?.world,previous);
    if(hand && invitation?.confirmed && !hand.conflict && !hand.stop && !hand.offAxis &&
        hand.objects.some(o=>o.id===invitation.target && o.holder===invitation.holder)){
      hand.response=invitation.direction;
      hand.local=invitation.direction;
      hand.ask=hand.local==='request';
      hand.give=hand.local==='offer';
    }
    const cup=hand ? cupContext(playerText,hand,opts.behavior.scene)
      : verbalRequest(playerText,opts.behavior?.scene,gesture);
    const agency=mem.cupHistory?.assess(playerText,cup,opts.behavior?.mood);
    if(cup)cup.agency=agency;
    const cue = hand ? (mode==='mock' || !llm ? handCue(resolveHand(hand,'mock'),opts.behavior.mood) : null)
      : gesture ? interpret(playerText, gesture, presence, previous) : null;
    opts.onInterpret?.(cue);
    const context = opts.behavior ? behaviorContext(playerText, opts.behavior, presence,
      gesture, previous, cue, hand) : null;
    if(context && (agency?.pressed || agency?.reminder || agency?.release || cup && agency?.stage==='closed')){
      context.allow=context.allow.filter(k=>['none','nod','shake','lean_back','tilt_left'].includes(k));
    }
    const waiting=opts.behavior?.waiting;
    if(waiting && context)context.allow=context.allow.filter(k=>k!=='offerHand');
    const decide = (key, source, reading, exchange, line, motive, waitAction) => {
      if(!context)return null;
      const choice=resolveChoice(context,key,source);
      if(invitation?.declined || invitation?.verbal){
        choice.chosen='none';
        choice.boundaryLine=invitation.declined?'好的，我不再问了。':'好，等你准备好再伸手吧。';
        decideWaiting(choice,waiting,source,waitAction,line);
        return choice;
      }
      if(agency?.reminder)choice.boundaryLine='我还没有改变主意，请别再催了。';
      if(agency?.release && (source==='mock' || /给你|递给|我接|我拿|可以交接/.test(line??'')))
        choice.boundaryLine='谢谢你愿意听我说。让我再想一想吧。';
      if(hand){
        const u=choice.understanding=resolveHand(hand,source,reading,opts.behavior.liveObjects?.());
        if(cup){
          choice.exchange=decideCup(cup,u,source,exchange,context.mood,line,motive);
          if(choice.exchange.chosen==='transfer')u.confirm=false;
          if(choice.exchange.chosen==='refuse' && !choice.exchange.playerStop){
            if(source==='mock')choice.chosen=context.allow.includes('shake')?'shake':'none';
            else if(!['none','shake','lean_back'].includes(choice.chosen))choice.chosen='none';
          }
        }
        if(u.reason || u.chosen==='stop' || choice.exchange?.playerStop){
          if(!['none','nod','lean_back'].includes(choice.chosen)){
            choice.chosen='none';
            choice.reason=u.reason??'尊重暂停';
          }
        }
      }
      if(cup?.verbal){
        const live=opts.behavior.liveObjects?.() ?? opts.behavior.scene.world.objects;
        const target=live.find(o=>o.id===cup.cup.id && o.holder==='npc')?.id;
        const exchangeChoice=decideCup(cup,{chosen:'request',target},source,exchange,context.mood,line,motive);
        choice.exchange=exchangeChoice;
        if(exchangeChoice.line)choice.boundaryLine=exchangeChoice.line;
        if(exchangeChoice.chosen==='transfer')choice.chosen='none';
      }
      decideWaiting(choice,waiting,source,waitAction,line);
      if(!hand && !cup?.verbal)resolvePickup(choice,source,playerText,line,opts.behavior.liveObjects);
      return choice;
    };
    const safeChoice = context ? { ...decide('none','fallback'), reason:'模型请求或解析失败' } : null;
    // Peer lines are stored in the resident's attributed scene history, never as player turns.
    const current = () => !opts.peerTurn && opts.isCurrent?.() !== false;
    // 已经说出口的拒绝要立即记下。后续即使被打断，也不能用半包应答授权交接。
    let recorded=false;
    function rememberDecision(behavior){
      if(recorded || !agency || !behavior || !current())return;
      mem.cupHistory.record(agency,behavior.exchange);
      recorded=true;
    }
    // 早播已决定的感受不能在整包或格式修复到达时再平滑一次。
    function preparePlan(raw, choice) {
      const v = validatePlan(raw, { availableExpressions, behavior:choice?.chosen });
      if (!v.ok || !choice) return v;
      const speech = v.plan.utterance;
      if(choice.boundaryLine)speech.text=choice.boundaryLine;
      if(choice.understanding) {
        speech.reading=choice.understanding.chosen;
        if(choice.exchange)speech.exchange=choice.exchange.chosen;
        if(choice.exchange?.agency?.motive)speech.motive=choice.exchange.agency.motive;
        speech.text=guardSpeech(speech.text,choice);
      }
      choice.continuity ??= continueMind(context, raw.utterance?.mind, speech.text);
      const trace = choice.continuity;
      if (trace.mind) speech.mind = trace.mind;
      if (trace.rule === 'restore') v.warnings.push('未得到有效新心态，沿用上次心态');
      return v;
    }
    /* 她自己身体此刻的状态。只进 system prompt（不是玩家给的输入），
     * mock 大脑不用它 —— 规则大脑的动作是查表来的，本来就不会"忘了自己刚做过什么"。 */
    const self = opts.self ?? null;
    const onPartial = opts.onPartial ?? null;
    /* 上一句被打断的记录（`{reason,text,charsSpoken,totalChars,agoSec}`）。
     * 空对象/undefined 时 prompt 逐字不变 —— 和 self / gesture / presence 同一个契约。 */
    const interrupted = opts.interrupted ?? null;
    /** 流式开关：单次参数优先，其次配置，默认开 */
    const useStream =
      opts.stream ?? (llmConfig?.stream !== false);

    /* ── mock ── */
    if (routeCup || mode === 'mock' || !llm) {
      if (mode === 'llm' && !llm) status('LLM 未配置，已回退到规则大脑');
      const r = await mockBrain.think(playerText, turnId, gesture, presence, cue, routeCup);
      const behavior = context ? decide(localChoice(context, playerText, cue), 'mock') : null;
      if(routeCup && behavior && !behavior.exchange){
        if(behavior.pickup){
          behavior.pickup.passAfter=true;
          behavior.boundaryLine='好，我去拿杯子，再递给你。';
        }else if(!behavior.boundaryLine){
          behavior.boundaryLine=opts.behavior.scene.exchange.holder==='player'
            ?'杯子已经在你手上啦。':'我还没看清杯子的位置，先确认一下吧。';
        }
      }
      const v = preparePlan(r.plan, behavior);
      if(current() && v.ok){rememberDecision(behavior);remember(playerText,v);}
      return {
        plan: v.plan ?? fallbackPlan(turnId),
        behavior, raw: r.raw,
        validation: { ok: v.ok, errors: v.errors, warnings: v.warnings },
        repaired: false,
        latencyMs: Math.round(performance.now() - t0),
        source: 'mock',
        attempts: 1,
        // mock 输出永远应该合法；不合法说明词表和校验器脱节了，当失败记
        failure: v.ok ? null : 'invalid',
        usage: null,
      };
    }

    /* ── LLM ── */
    // 每次请求都重新取一遍：contextLines 会按当前时刻算 age / confidence，
    // 缓存下来会把「3 秒前」写成永久的 3 秒前。
    const system = buildSystemPrompt(persona, {
      behavior: context && [behaviorPrompt(context),waitPrompt(waiting),handPrompt(hand),cupPrompt(cup),agencyPrompt(agency,cup)].filter(Boolean).join('\n'),
      memory: mem.contextLines(mem.now()),
      turnId,
      gesture,
      presence,
      self,
      interrupted,
    });
    const messages = [
      { role: 'system', content: system + (opts.sceneContext?'\n'+opts.sceneContext:'') + (opts.bodyContext ? motionGuide : '') + (opts.bodyContext ? '\n'+opts.bodyContext : '') },
      // 台词、方位、动作在同一条 user 消息里，才算「同一轮一起理解」
      { role: 'user', content: opts.peerTurn
          ? 'turn_id 用 '+turnId+'。'+opts.peerTurn
          : buildUserMessage(playerText, turnId, gesture, presence, cue)
        + (opts.visibleExpression ? '\n视野中玩家模型的面部变化：'+opts.visibleExpression : '') },
    ];

    let lastRaw = '';
    let lastValidation = { ok: false, errors: [], warnings: [] };
    let usage = null;

    /* ── 流式的四格计时 ──
     * 这四个数字就是这一版要拿出来的东西：非流式只能看到最后一个（≈2.0 s），
     * 而台词在第二个就定了。没有它们，"流式快了"就只是感觉。 */
    const timings = { firstDeltaMs: null, utteranceMs: null, completeMs: null, streamed: false };
    /** 已经出口的台词。一旦说过就不能再改（见 lockedUtterance 的说明） */
    let spoken = null;
    let lockedChoice = null;
    function safePlan() {
      if (safeChoice && lockedChoice) {
        safeChoice.continuity = lockedChoice.continuity;
        if(hand)safeChoice.understanding = lockedChoice.understanding;
        if(lockedChoice.exchange){
          const x=lockedChoice.exchange;
          safeChoice.exchange={...x,chosen:x.chosen==='refuse'?'refuse':'ask',stage:'cancelled',reason:'回复不完整',line:spoken?.text};
        }
      }
      return preparePlan(lockUtterance(fallbackPlan(turnId), spoken),safeChoice);
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      status(attempt === 0 ? '思考中…' : '正在修正输出格式…');

      let content;
      /** 流式时扫描器已经给了完整对象，就不必再 extractJSON 一遍 */
      let streamedJson = null;
      try {
        if (useStream && typeof llm.requestStream === 'function') {
          const reader = createPlanStreamReader();
          timings.streamed = true;
          const r = await llm.requestStream(messages, {
            jsonMode: true,
            signal: requestSignal(),
            onDelta: (delta) => {
              if (timings.firstDeltaMs == null) {
                timings.firstDeltaMs = Math.round(performance.now() - t0);
              }
              const ev = reader.push(delta);
              if (!ev) return;

              /* 台词闭合 —— 这是整个流式改造的目的。只在第一次尝试、
               * 且还没说过话时回调：修复重试说明这一版整包有问题，
               * 但**台词已经出声了，不能换一句**（人也没法把话吞回去）。 */
              if (ev.text != null && !spoken && attempt === 0) {
                timings.utteranceMs = Math.round(performance.now() - t0);
                let text = String(ev.text).trim();
                /* 超长的台词校验器会截断。提前说出去就等于说了那句没截断的，
                 * 所以这种直接不提前——等整包，让校验器处理。 */
                if (text && text.length <= LIMITS.textMaxLen) {
                  lockedChoice = decide(ev.behavior, 'llm', ev.reading, ev.exchange, text, ev.motive, ev.waitAction);
                  text = guardSpeech(text,lockedChoice);
                  if (lockedChoice) lockedChoice.continuity = continueMind(context, ev.mind, text);
                  const mind = lockedChoice ? lockedChoice.continuity.mind : validateMind(ev.mind, text);
                  spoken = { ...(lockedChoice ? { behavior:lockedChoice.chosen } : {}), text, prosody: ev.prosody ?? {}, ...(mind ? { mind } : {}) };
                  status('台词已出，等动作…');
                  try {
                    onPartial?.({ ...spoken, body:reader.utterance?.body, execution:reader.utterance?.execution, atMs: timings.utteranceMs });
                    if(onPartial && lockedChoice?.exchange?.chosen==='refuse')rememberDecision(lockedChoice);
                  } catch (e) {
                    // 上层回调炸了不能把这一回合带下水
                    console.error('[brain] onPartial 回调异常：', e);
                  }
                }
              }
              if (ev.poses && !ev.json && attempt === 0 && opts.onPoses) {
                timings.firstPoseMs ??= Math.round(performance.now() - t0);
                try { opts.onPoses(ev.poses); }
                catch (e) { console.warn('[brain] 姿态预播失败，等待完整计划', e); }
              }
              if (ev.json && timings.completeMs == null) {
                timings.completeMs = Math.round(performance.now() - t0);
              }
            },
          });
          content = r.content;
          usage = r.usage ?? usage;
          lastRaw = content;
          if (reader.json) streamedJson = reader.json;
          if (timings.completeMs == null) timings.completeMs = Math.round(performance.now() - t0);
        } else {
          const r = await llm.request(messages, {
            jsonMode: true,
            // 默认 30 s：比"正常最慢"留足余量，又不会让一整场演示卡在一个挂起连接上
            signal: requestSignal(),
          });
          content = r.content;
          usage = r.usage ?? usage;
          lastRaw = content;
        }
      } catch (e) {
        console.error('[brain] LLM 请求失败：', e);
        status(`LLM 请求失败：${e.message}`);
        /* 流可能是在台词出口之后才断的（网络抖一下、超时）。说过就要记。 */
        if (current()) rememberOnlySpeech(playerText, spoken);
        const v = safePlan();
        return {
          plan: v.plan, behavior:safeChoice,
          raw: lastRaw,
          validation: { ok: false, errors: [e.message], warnings: [] },
          repaired: false,
          latencyMs: Math.round(performance.now() - t0),
          source: 'fallback',
          attempts: attempt + 1,
          // 超时和连不上要分开：前者说明"模型太慢/挂了"，后者说明"网络/配置"，
          // 压测报告里混成一类会误导调参方向
          failure: e?.name === 'TimeoutError' ? 'timeout' : 'network',
          usage: null,
          utteranceLocked: !!spoken,
          timings,
        };
      }

      let parsed;
      try {
        parsed = streamedJson ?? extractJSON(content);
      } catch (e) {
        lastValidation = { ok: false, errors: [`JSON 解析失败：${e.message}`], warnings: [] };
        if (attempt === 0) {
          messages.push({ role: 'assistant', content });
          messages.push({ role: 'user', content: repairMessage(lastValidation.errors) });
          continue;
        }
        break;
      }

      // Some compatible endpoints place IK steps beside utterance. Keep
      // ordinary top-level expressive body tracks in the normal validator.
      if(opts.bodyContext&&parsed?.utterance&&typeof parsed.utterance==='object'){
        if(!parsed.utterance.execution&&parsed.execution)parsed.utterance.execution=parsed.execution;
        if(Array.isArray(parsed.body)&&parsed.body.length&&parsed.body.every(s=>
            typeof s?.target==='string'&&(s.hand||s.who||s.foot||s.move||s.wrap))){
          parsed.utterance.body??=parsed.body;
          parsed.body=[];
        }
      }
      const behavior = lockedChoice ?? decide(parsed?.utterance?.behavior, 'llm',parsed?.utterance?.reading,parsed?.utterance?.exchange,parsed?.utterance?.text,parsed?.utterance?.motive,parsed?.utterance?.waitAction);
      const v = preparePlan(parsed, behavior);
      if (behavior?.reason) v.warnings.push(behavior.reason);
      lastValidation = { ok: v.ok, errors: v.errors, warnings: v.warnings };

      if (v.ok) {
        if(current()){rememberDecision(behavior);remember(playerText,v,spoken);}
        return {
          plan: lockUtterance(v.plan, spoken), behavior, body:parsed?.utterance?.body, execution:parsed?.utterance?.execution, raw: content,
          validation: lastValidation,
          repaired: attempt > 0,
          latencyMs: Math.round(performance.now() - t0),
          source: 'llm',
          attempts: attempt + 1,
          failure: null,
          usage,
          utteranceLocked: !!spoken,
          timings,
        };
      }

      /* 台词已经出口时**仍然重试**：重试只为了把身体救回来，台词由
       * lockUtterance 钉死，所以不会出现"说两句不一样的话"。
       * 这一条曾经写成"说过就不再重试"，结果是——她说了半句话然后站在那儿
       * 一动不动，而原因只是模型把某个动作 token 写错了。身体值得再等两秒。 */
      if (attempt === 0) {
        messages.push({ role: 'assistant', content });
        messages.push({ role: 'user', content: repairMessage(v.errors) });
      }
    }

    // 两次都没过：退回安全计划，但把错误留在日志里
    console.warn('[brain] 两轮校验均失败，退回安全计划', lastValidation.errors);
    status('输出不合法，已退回安全计划');
    if (current()) rememberOnlySpeech(playerText, spoken);
    const safe = safePlan();
    return {
      plan: safe.plan, behavior:safeChoice,
      raw: lastRaw,
      validation: lastValidation,
      repaired: false,
      latencyMs: Math.round(performance.now() - t0),
      source: 'fallback',
      attempts: 2,
      failure: 'invalid',
      usage,
      utteranceLocked: !!spoken,
      timings,
    };
  }

  /**
   * 把"已经出口的那句台词"钉回计划里。
   *
   * 为什么需要：流式让台词在整包校验**之前**就说出去了。之后如果整包没过校验、
   * 走了修复重试，模型会给出另一句话 —— 但前一句已经响过了。物理上没有"撤回"，
   * 所以规则是：**台词锁死，只让身体跟着新计划走**。
   *
   * 不加这一层会出现两种都很糟的结果：要么说两句不一样的话，要么气泡/记忆里
   * 记着她"说过"一句其实没出声的话。两种都会让日志和画面对不上。
   *
   * @param {object} plan 已校验的计划
   * @param {{text:string, prosody:object}|null} spoken 真正出口的那句
   */
  function lockUtterance(plan, spoken) {
    if (!spoken) return plan;
    return {
      ...plan,
      utterance: {
        ...(plan.utterance ?? {}),
        text: spoken.text,
        ...(spoken.mind ? { mind: spoken.mind } : {}),
        prosody: { ...(plan.utterance?.prosody ?? {}), ...spoken.prosody },
      },
    };
  }

  /** 记一轮对话。mock / LLM 两条模式都记 —— 记忆不属于某一种大脑 */
  function remember(playerText, v, spoken=null) {
    if (!v.plan) return;
    mem.pushTurn({
      playerText,
      /* 记**真正说出口的**那句，不是最终计划里的那句。流式早播 + 修复重试时
       * 两者会不同，记错了下一轮她会"记得"自己说过没说的话。 */
      herText: spoken?.text ?? v.plan.utterance?.text ?? '',
      emotion: v.plan.expression?.[0]?.emotion ?? null,
    });
  }

  /**
   * 计划没走通、但话已经说出口了 —— 仍然要记。
   *
   * 记忆记的是「我说过什么」，不是「模型算成功过什么」。少记这一笔的后果很具体：
   * 下一轮她会以为自己没说过那句，于是把同一句话再说一遍，而玩家刚听过。
   */
  function rememberOnlySpeech(playerText, spoken) {
    if (!spoken) return;
    mem.pushTurn({ playerText, herText: spoken.text, emotion: null });
  }

  return {
    think,
    propose:(opportunity,signal)=>propose({mode,llm,persona},opportunity,signal),
    setMode,
    setLLMConfig,
    get mode() {
      return mode;
    },
    /** prompt 里那几行（纯文本），调试 / 端到端断言用它验「记忆真的进了上下文」 */
    get memory() {
      return mem.contextLines(mem.now());
    },
    /** 结构化快照：轮次、上次看见、absence、待回想、TTL/tau */
    get memoryState() {
      return mem.snapshot(mem.now());
    },
    /** 实例本身，供 main 与主循环共用同一份记忆 */
    get memoryStore() {
      return mem;
    },
    get ready() {
      return mode === 'mock' || !!llm;
    },
  };
}
