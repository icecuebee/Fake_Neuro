import {bindConnection} from "./localConnection.js";
import { describeGesture } from './brain/gestureContext.js';

/**
 * UI 层：只碰 DOM，不含任何业务逻辑
 *
 * 面板里刻意暴露了「坐标系来源」「每根骨的实时角度」「原始 LLM 输出」，
 * 因为这类项目最典型的失败模式是「看起来能动，但其实是错的」，
 * 必须能一眼看到内部状态。
 */

const SETTINGS_KEY = 'npc-web.settings.v1';
const LOCAL_ENDPOINT = '/__npc_llm';

export async function localProfile(timeoutMs=3000) {
  try {
    const response = await fetch(LOCAL_ENDPOINT + '/status', { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    const profile = await response.json();
    return profile.ready && profile.model ? profile : null;
  } catch {
    return null; // 纯静态部署仍可手动填写
  }
}

/** @returns {{mode:string|null, local?:boolean, endpoint:string, model:string, apiKey:string, tts:boolean, debug:boolean}} */
export function loadSettings() {
  const def = { mode: null, endpoint: '', model: '', apiKey: '', tts: true, debug: false };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return def;
    return { ...def, ...JSON.parse(raw) };
  } catch {
    return def;
  }
}

/** @param {object} s */
export function saveSettings(s) {
  try {
    const saved = s.local ? { mode: 'llm', local: true, debug: s.debug, tts: s.tts } : s;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(saved));
    return true;
  } catch (e) {
    console.warn('[ui] 保存设置失败', e);
    return false;
  }
}

const $ = (id) => document.getElementById(id);

export function createUI(profile = null, offlineOnly = false, sessionAPI = false) {
  const el = {
    boot: $('boot'),
    bootTitle: $('boot')?.querySelector('.boot-title'),
    bootDetail: $('boot-detail'),

    dock: $('dock'),
    input: $('input'),
    send: $('send'),
    speech: $('speech'),
    speechText: $('speech-text'),
    speechEmo: $('speech-emo'),

    debug: $('debug'),
    brainMode: $('brain-mode'),
    llmEndpoint: $('llm-endpoint'),
    llmModel: $('llm-model'),
    llmKey: $('llm-key'),
    ttsToggle: $('tts-toggle'),
    saveSettings: $('save-settings'),
    brainStatus: $('brain-status'),

    avatarInfo: $('avatar-info'),
    planJson: $('plan-json'),
    planErrors: $('plan-errors'),
    channels: $('channels'),
    recordCount: $('record-count'),
    downloadLog: $('download-log'),

    perceptionStats: $('perception-stats'),
    perceptionEntities: $('perception-entities'),
    perceptionEvents: $('perception-events'),
    fovToggle: $('fov-toggle'),
    fovGroundToggle: $('fovground-toggle'),
    humanToggle: $('human-toggle'),
    proxyToggle: $('proxy-toggle'),
    wallToggle: $('wall-toggle'),
    attentionToggle: $('attention-toggle'),
    reactToggle: $('react-toggle'),
    memoryToggle: $('memory-toggle'),
    fusionToggle: $('fusion-toggle'),
    shout: $('shout'),
    proxyReset: $('proxy-reset'),
    minimap: $('minimap'),
  };

  let settings = offlineOnly
    ? { mode: 'mock', tts: sessionAPI, debug: false, endpoint: '', model: '', apiKey: '' }
    : loadSettings();
  let session;
  $('link-lock').hidden = !offlineOnly || sessionAPI;
  $('api-toggle').hidden = offlineOnly && !sessionAPI;
  if(sessionAPI){
    el.brainMode.closest("label").hidden=true;
    el.saveSettings.hidden=true;
    el.llmEndpoint.placeholder="https://服务地址/v1";
    el.llmKey.placeholder="输入本次联调使用的 API Key";
  }
  $('api-info').hidden = offlineOnly;
  if (offlineOnly) {
    el.brainMode.disabled = true;
    el.saveSettings.disabled = true;
  }
  const localOption = el.brainMode.querySelector('[value="local"]');
  localOption.disabled = !profile;
  const manual = { endpoint: settings.endpoint, model: settings.model, apiKey: settings.apiKey };
  // 新页面和旧版 LLM 配置优先读文件；明确保存过的规则或手动模式仍生效。
  const automatic = profile && settings.mode !== 'mock' && settings.local !== false;
  el.brainMode.value = automatic ? 'local' : settings.mode === 'llm' && !settings.local ? 'llm' : 'mock';
  function displaySource() {
    const mock = el.brainMode.value === 'mock';
    $('mode-state').textContent = mock ? '当前使用 Mock · 离线规则' : '当前使用 API · 对话可能计费';
    $('use-mock').hidden = mock;
    const local = el.brainMode.value === 'local';
    $('manual-connection').hidden = !sessionAPI && el.brainMode.value !== 'llm';
    $('api-toggle').textContent = mock ? '启动 API' : '暂停 API';
    for (const field of [el.llmEndpoint, el.llmModel, el.llmKey]) field.disabled = local;
    el.llmEndpoint.value = local ? profile.host : manual.endpoint;
    el.llmModel.value = local ? profile.model : manual.model;
    el.llmKey.value = local ? '' : manual.apiKey;
    if(!sessionAPI) el.llmKey.placeholder = local ? '已加载 · 仅服务端使用' : 'sk-…';
    $('llm-source').textContent = sessionAPI ? '兼容 OpenAI 的接口。开启后会向所填服务发送对话、动作语义和上下文，可能计费。配置加密保存到当前浏览器。刷新后默认暂停。' : offlineOnly ? '联调仅使用离线规则，未加载个人配置' : local ? '已载入 .llm.local.json · ' + profile.model
      : profile ? '本地配置可用，可切换到 LLM（本地配置）' : '本地配置不可用，可使用规则或手动模式';
  }
  displaySource();
  if(sessionAPI){
    const status=document.createElement('div');
    status.id='connection-storage';status.className='dim small';
    const clear=document.createElement('button');
    clear.id='forget-connection';clear.className='mini';clear.textContent='清除本机配置';
    $('api-settings').append(status,clear);
    void bindConnection([el.llmEndpoint,el.llmModel,el.llmKey],status,clear);
  }
  el.ttsToggle.checked = settings.tts !== false;
  function showPanel(open) {
    if (!open && el.debug.contains(document.activeElement)) document.activeElement.blur();
    el.debug.inert = !open;
    el.debug.classList.toggle('open', open);
    $('app').classList.toggle('panel-open', open);
    el.dock.classList.toggle('shifted', open);
  }
  showPanel(!!settings.debug);

  function readSettings() {
    const local = el.brainMode.value === 'local';
    settings = {
      ...settings,
      local,
      mode: sessionAPI ? (session ? 'llm':'mock') : offlineOnly ? 'mock' : local ? 'llm' : el.brainMode.value,
      sessionSignal:session?.signal,
      endpoint: local ? LOCAL_ENDPOINT : el.llmEndpoint.value.trim(),
      model: local ? profile.model : el.llmModel.value.trim(),
      apiKey: local ? '' : el.llmKey.value.trim(),
      tts: el.ttsToggle.checked,
    };
    return settings;
  }

  readSettings();

  /* ── 加载遮罩 ── */
  function boot(title, detail = '', isError = false) {
    el.bootTitle.textContent = title;
    el.bootDetail.textContent = detail;
    el.bootDetail.classList.toggle('error', isError);
    el.boot.classList.remove('hide');
  }

  function bootDone() {
    el.boot.classList.add('hide');
  }

  function bootError(title, detail) {
    boot(title, detail, true);
  }

  /* ── 说话气泡 ── */
  let speechTimer = null;
  function showSpeech(text, emoLabel, holdMs = 6000) {
    el.speechText.textContent = text;
    el.speechEmo.textContent = emoLabel ? `〔${emoLabel}〕` : '';
    el.speech.hidden = !text;
    if (speechTimer) clearTimeout(speechTimer);
    if (text) {
      speechTimer = setTimeout(() => {
        el.speech.hidden = true;
      }, Math.max(holdMs, 2400));
    }
  }

  /* ── 角色信息 ── */
  function setAvatarInfo(obj) {
    el.avatarInfo.innerHTML = '';
    for (const [k, v] of Object.entries(obj)) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = Array.isArray(v) ? (v.length ? `${v.length} 个` : '无') : String(v);
      dd.title = Array.isArray(v) ? v.join(', ') : String(v);
      el.avatarInfo.append(dt, dd);
    }
  }

  /* ── 计划展示 ── */
  function setPlan(plan, validation, extra = {}) {
    const sourceName = { llm: 'AI 对话', mock: '离线规则', manual: '本地试演', fallback: '备用回应' };
    const parts = { left: '左臂', right: '右臂', head: '头部', torso: '躯干', shoulders: '肩膀' };
    const tracks = extra.compiled?.motion?.body ?? [];
    const names = [...new Set(tracks.map(t => parts[t.part]))];
    const actions = extra.compiled?.gestures?.length ?? 0;
    const summary = [sourceName[extra.source] ?? extra.source, plan?.intent];
    const mind = extra.compiled?.motion?.mind;
    if (mind) {
      const when = mind.pivotSec == null ? '' : ' · ' + mind.pivotSec.toFixed(2) + ' 秒转折';
      summary.push(mind.label + ' · ' + Math.round(mind.intensity * 100) + '%' + when);
    } else if (plan?.utterance?.mind?.intensity === 0) summary.push('心态强度 0% · 原动作');

    if (names.length) summary.push('生成姿态 · ' + names.join('、'));
    if (actions) summary.push('基础动作 · ' + actions + ' 个');
    if (!names.length && !actions) summary.push(mind && (mind.state !== 'calm' || mind.to) ? '由心态驱动头部和躯干' : '没有身体动作');
    $('plan-summary').textContent = plan ? summary.filter(Boolean).join('\n') : '本次没有有效计划';
    el.planJson.textContent = plan ? JSON.stringify(plan, null, 2) : '（还没有回合）';

    const errs = validation?.errors ?? [];
    const warns = validation?.warnings ?? [];
    const meta = [];
    if (extra.source) meta.push(`来源 ${extra.source}`);
    if (extra.latencyMs != null) meta.push(`${extra.latencyMs}ms`);
    if (extra.repaired) meta.push('已修复 1 次');
    if (extra.compiled) {
      meta.push(`${(extra.compiled.durationMs / 1000).toFixed(2)}s`);
      meta.push(extra.compiled.gestures.length + ' 动作');
      const tracks = extra.compiled.motion?.body;
      if (tracks?.length) meta.push(tracks.length + ' 条生成骨骼轨道');
    }

    const lines = [];
    if (meta.length) lines.push(`✓ ${meta.join(' · ')}`);
    if (errs.length) lines.push(...errs.map((e) => `✗ ${e}`));
    if (warns.length) lines.push(...warns.map((w) => `⚠ ${w}`));

    el.planErrors.textContent = lines.join('\n');
    el.planErrors.classList.toggle('ok', errs.length === 0 && !!plan);
  }

  /* ── 实时通道 ── */
  function setChannels(data) {
    const rows = [];
    for (const [k, v] of Object.entries(data)) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      dd.title = String(v);
      rows.push(dt, dd);
    }
    el.channels.innerHTML = '';
    el.channels.append(...rows);
  }

  function setRecordCount(n) {
    el.recordCount.textContent = `${n} 回合`;
  }

  /* ── 感知帧 ── */
  const VIS_LABEL = {
    clear: '看清',
    partial: '部分遮挡',
    peripheral: '余光',
    occluded: '被挡住',
    out_of_fov: '视野外',
    too_far: '太远',
    too_close: '太近',
  };

  /**
   * 一句话说清「她为什么没反应」。
   *
   * 五种情况必须长得不一样，混掉任何一种，事后都没法回答
   * 「她当时是没看，还是没看懂」—— 而那正是具身测试要问的：
   *   没看（门控拒绝）  → 没看 · out_of_fov
   *   刚入窗，帧还不够  → 看了，还在看…
   *   看了但站着没动    → 看了，你站着没动
   *   只在余光里        → 余光扫到 · 没看清（不说"你没动"，那是判决不是观测）
   *   看了但没认出来    → 看了，没认出 · no-match
   *   认出来了          → wave · 92%（在猜时多一个标记）
   */
  function describeRecognition(r) {
    if (!r) return '—';
    if (r.by === 'gate') return `没看 · ${r.reason}`;
    if (r.reason === 'pending') return '看了，还在看…';
    if (r.sem === 'none') {
      // 余光档看不清细节，说"你站着没动"是过度自信 —— 她其实只扫到一团人形
      return r.gate?.visibility === 'peripheral' ? '余光扫到 · 没看清' : '看了，你站着没动';
    }
    if (r.sem === null) return `看了，没认出 · ${r.reason}`;
    const conf = `${Math.round((r.conf ?? 0) * 100)}%`;
    return `${r.sem} · ${conf}${r.ambiguous ? ' · 在猜' : ''}`;
  }

  /**
   * 「上次认出」。
   *
   * 面板上「识别」一行是**此刻**的结论：动作播完 0.35 s 就回到 none。
   * 你按完 1 再抬头看面板，看到的一定是 none —— 但那不代表她没认出来。
   * 把上一次的命中带时间戳留下来，才看得见"她刚认出了什么"。
   */
  function describeLastHit(h) {
    if (!h) return '—';
    const sec = h.ageSec ?? 0;
    // 5 秒以上就不再提了 —— 那时候"她刚看见"已经不是当前心境的一部分
    if (sec > 5) return '—';
    return `${h.sem} · ${Math.round((h.conf ?? 0) * 100)}%${h.ambiguous ? ' · 在猜' : ''} · ${sec.toFixed(1)}s 前`;
  }

  /** 她上一次**用身体/台词**给出的反应。和「上次认出」分开：一个是观测，一个是表达 */
  function describeReaction(r) {
    if (!r) return '—';
    const sec = r.ageSec ?? 0;
    // 台词比一行字更值得留久一点，但也不该一直挂着
    if (sec > 8) return '—';
    return `${r.label} · ${sec.toFixed(1)}s 前`;
  }

  /** S3：她上一次回想。和「她的反应」分开：一个是即时反射，一个是事后想起 */
  function describeRecallLine(r) {
    if (!r) return '—';
    const sec = r.ageSec ?? 0;
    if (sec > 12) return '—';
    return `${r.label} · ${sec.toFixed(1)}s 前`;
  }

  /**
   * S3：把工作记忆快照压成一行。
   *
   * 面板要能同时回答三个问题：聊过几轮、上次看见是多久前、现在是不是没看见。
   * 把握百分比也要露出来 —— 「记忆 + 不确定」不该只藏在 prompt 里。
   */
  function describeMemory(m) {
    if (!m) return '—';
    const parts = [`${m.turns.length}/${m.capacity} 轮`];
    const s = m.lastSeen;
    if (s && !s.expired) {
      parts.push(`上次看见 ${s.ageSec.toFixed(1)}s前`);
      if (s.actionCn) {
        parts.push(s.certainty === 'glimpsed' ? `瞥到${s.actionCn}` : `在${s.actionCn}`);
      }
      parts.push(`${Math.round(s.confidence * 100)}%`);
    } else if (s) {
      parts.push('上次看见已模糊');
    }
    if (m.absence) {
      parts.push(`没看见 ${Math.max(0, m.absence.until - m.absence.since).toFixed(1)}s`);
    }
    if (m.pendingRecall) parts.push('待回想');
    return parts.join(' · ');
  }

  /** S3.5：本轮窗口 / 本轮动作。窗口是「她凭哪一段时间在理解」，动作是那段里认出来的东西 */
  function describeFusionWindow(f) {
    if (!f || !f.on) return '关（只按文字理解）';
    const w = f.window;
    if (!w) return '开 · 本轮无输入过程';
    const span = `${w.spanSec.toFixed(1)}s${w.clamped ? ' · 已夹上限' : ''}`;
    return `${span} · ${f.gesture?.frames ?? 0} 帧 · ${f.gesture?.segments?.length ?? 0} 段`;
  }

  function describeFusionGesture(f) {
    if (!f || !f.on || !f.gesture) return '—';
    return describeGesture(f.gesture);
  }


  /**
   * 把一帧 PerceptionFrame 摊成人能读的东西。
   *
   * 刻意显示 seen 和 attended 两栏而不是一个"看见了"：
   * "余光扫到但没看清"这个中间态是整套行为像不像人的关键，
   * 面板上看不出来，就会以为它不存在，然后在实现里把它删掉。
   *
   * @param {object|null} frame gate.update 的返回值
   * @param {{recentEvents?: string[], hz?: number, frameMs?: number,
   *          want?: number|null, recognition?: object|null, gesture?: string|null,
   *          lastHit?: object|null, lastReaction?: object|null, lastRecall?: object|null,
   *          memory?: object|null, fusion?: object|null,
   *          heading?: {deg:number, forward:{x:number,z:number}}}} [extra]
   */
  function setPerception(frame, extra = {}) {
    if (!frame) {
      el.perceptionStats.innerHTML = '';
      el.perceptionEntities.innerHTML = '';
      el.perceptionEvents.textContent = '';
      return;
    }

    const stats = {
      节拍: `${extra.hz ?? 12.5} Hz · 第 ${frame.tick} 帧${extra.frameMs != null ? ` · ${extra.frameMs.toFixed(2)}ms` : ''}`,
      看见: `${frame.stats.seen} / ${frame.stats.considered} 个实体`,
      注意: frame.attended ?? '—',
      // S1c：这一行回答"她为什么没转头"。没有它，看不见和算错了两件事在面板上长得一样
      转头意愿:
        extra.want == null
          ? '关（无条件转）'
          : `${Math.round(extra.want * 100)}%${extra.want < 0.05 ? ' · 不转' : ''}`,
      // S2：这一行回答"她为什么没反应"。两条因果链必须分开显示 ——
      // 门控拒绝（没看）和识别器拒绝（看了没懂）在她的世界里完全不同。
      // 玩家朝向：A/D 转身后 W 会沿这个方向走，面板上要能直接读到
      玩家朝向: extra.heading
        ? `${extra.heading.deg.toFixed(0)}° · W→(${extra.heading.forward.x.toFixed(2)}, ${extra.heading.forward.z.toFixed(2)})`
        : '—',
      玩家动作: extra.gesture ?? '—',
      识别: describeRecognition(extra.recognition),
      上次认出: describeLastHit(extra.lastHit),
      她的反应: describeReaction(extra.lastReaction),
      她的回想: describeRecallLine(extra.lastRecall),
      工作记忆: describeMemory(extra.memory),
      // S3.5：窗口边界和窗口里认出的动作分开显示 —— 「理解了哪一段」和「那段里有什么」是两件事
      本轮窗口: describeFusionWindow(extra.fusion),
      本轮动作: describeFusionGesture(extra.fusion),
      // gate 的「看不见之后的残留位置」和 S3 的工作记忆是两件事，别混成一行
      感知残留: frame.memory.length
        ? frame.memory.map((m) => `${m.id} ${m.age.toFixed(1)}s前`).join('、')
        : '—',
      眼睛: `(${frame.self.eye.x.toFixed(2)}, ${frame.self.eye.y.toFixed(2)}, ${frame.self.eye.z.toFixed(2)})`,
    };

    const rows = [];
    for (const [k, v] of Object.entries(stats)) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      // 「她的反应」这一行只有标签，完整台词放在 hover 里 —— 面板只有 380px，
      // 塞进去会被 ellipsis 吃掉，而台词恰恰是这次要让人看见的东西（气泡里也有）
      dd.title = (k === '她的反应' && extra.lastReaction)
        ? `${extra.lastReaction.text}（${extra.lastReaction.visibility ?? '—'}）`
        : (k === '她的回想' && extra.lastRecall)
          ? `${extra.lastRecall.text}（把握 ${Math.round((extra.lastRecall.confidence ?? 0) * 100)}%）`
          : (k === '本轮窗口' && extra.fusion?.window)
            ? `${extra.fusion.window.since.toFixed(2)}s → ${extra.fusion.window.until.toFixed(2)}s（取帧到 ${extra.fusion.window.captureUntil.toFixed(2)}s）`
            : (k === '本轮动作' && extra.fusion?.gesture)
              ? `候选 ${(extra.fusion.gesture.candidates ?? []).join('/') || '全套'} · 分段 ${JSON.stringify((extra.fusion.gesture.segments ?? []).map((s) => `${s.sem ?? s.reason}:${s.frames}帧`))}`
              : String(v);
      rows.push(dt, dd);
    }
    el.perceptionStats.innerHTML = '';
    el.perceptionStats.append(...rows);

    el.perceptionEntities.innerHTML = '';
    for (const e of frame.entities) {
      const row = document.createElement('div');
      row.className = `pe-row ${e.visibility}`;

      const head = document.createElement('div');
      head.className = 'pe-head';

      const id = document.createElement('span');
      id.className = 'pe-id';
      id.textContent = e.id;

      const vis = document.createElement('span');
      vis.className = 'pe-vis';
      vis.textContent = `${VIS_LABEL[e.visibility] ?? e.visibility} · ${e.visibility}`;

      const flags = document.createElement('span');
      flags.className = 'pe-flags';
      flags.textContent = [e.seen ? 'seen' : '', e.attended ? 'attended' : '', e.heard ? '♪' : '']
        .filter(Boolean)
        .join(' ');

      head.append(id, vis, flags);

      const meta = document.createElement('div');
      meta.className = 'pe-meta';
      // 一行放得下才不会被 ellipsis 吃掉 —— 380px 的面板里大约 46 个字符
      meta.textContent =
        `${e.distance.toFixed(2)}m · h${e.angle.h >= 0 ? '+' : ''}${e.angle.h.toFixed(1)}` +
        ` v${e.angle.v >= 0 ? '+' : ''}${e.angle.v.toFixed(1)}` +
        ` · sal ${e.salience.toFixed(2)} · conf ${e.confidence.toFixed(2)}` +
        ` · 挡${Math.round(e.occludedRatio * 100)}%`;

      row.append(head, meta);
      el.perceptionEntities.append(row);
    }

    const list = extra.recentEvents ?? [];
    el.perceptionEvents.textContent = list.length ? list.join('\n') : '（暂无事件）';
  }

  function setBrainStatus(msg, isError = false) {
    $('local-status').textContent = msg;
    el.brainStatus.textContent = msg;
    el.brainStatus.style.color = isError ? 'var(--bad)' : 'var(--dim)';
  }

  /* ── 事件 ── */
  function bind({
    onSend,
    onModeChange,
    onSaveSettings,
    onDownloadLog,
    onToggleDebug,
    onTtsToggle,
    onVizChange,
    onShout,
    onProxyReset,
    onAttentionChange,
    onReactionChange,
    onRecallChange,
    onFusionChange,
    onUtteranceStart,
  }) {
    /* ── S3.5：一句话的起止，就是动作理解的窗口 ──
     *
     * 开始信号取 focus / input / compositionstart 里最早的那个：
     *   · 用户先点进输入框、想了几秒才打字 → focus 才是真正的话轮起点
     *   · 中文输入法 compositionstart 会早于第一个 input 事件
     *   · 一次输入过程里这些事件会连着来好几次，只有第一次算数
     * compositionend **不是**结束：拼音选完字还在同一句话里，
     * 真正的结束只有 Enter / 点击发送。
     */
    let utteranceStarted = false;
    const markStart = () => {
      if (utteranceStarted) return;
      utteranceStarted = true;
      onUtteranceStart?.();
    };

    const submit = () => {
      const text = el.input.value.trim();
      if (!text || onSend(text) === false) return;
      el.input.value = '';
      utteranceStarted = false;
    };

    el.send.addEventListener('click', submit);
    el.input.addEventListener('focus', markStart);
    el.input.addEventListener('input', markStart);
    el.input.addEventListener('compositionstart', markStart);
    el.input.addEventListener('keydown', (e) => {
      // e.isComposing 防的是「拼音候选还没上屏就按了 Enter」被当成提交
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    });

    function switchAPI(enable) {
      if(sessionAPI){
        if(enable){
          try {
            const url = new URL(el.llmEndpoint.value.trim());
            if(url.username || url.password || url.search || url.hash ||
               !(url.protocol==='https:' || (url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))))throw Error();
          } catch {setBrainStatus('填写 HTTPS 接口地址或本机 HTTP 地址',true);return;}
          if(!el.llmModel.value.trim() || !el.llmKey.value.trim()){
            setBrainStatus('请填写模型名和 API Key',true);return;
          }
          session=new AbortController();
        } else { session?.abort(); session=null; }
        manual.endpoint=el.llmEndpoint.value.trim();
        manual.model=el.llmModel.value.trim();
        manual.apiKey=el.llmKey.value.trim();
        el.brainMode.value=enable?'llm':'mock';
        displaySource();
        for(const field of [el.llmEndpoint,el.llmModel,el.llmKey])field.disabled=enable;
        $("forget-connection").disabled=enable;
        onModeChange?.(readSettings());
        setBrainStatus(enable?'API 已启用 · 等待请求':'API 已暂停 · 使用 Mock');
        return;
      }
      el.brainMode.value=enable?'llm':'mock';
      el.brainMode.dispatchEvent(new Event('change'));
    }
    $('api-toggle').onclick=()=>switchAPI(el.brainMode.value==='mock');
    el.brainMode.addEventListener('change', () => {
      if (!settings.local) {
        manual.endpoint = el.llmEndpoint.value;
        manual.model = el.llmModel.value;
        manual.apiKey = el.llmKey.value;
      }
      displaySource();
      onModeChange?.(readSettings());
    });
    el.ttsToggle.addEventListener('change', () => {
      const s = readSettings();
      onTtsToggle?.(s.tts);
    });
    el.saveSettings.addEventListener('click', () => {
      const s = readSettings();
      const ok = saveSettings(s);
      setBrainStatus(ok ? '已保存' : '保存失败');
      onSaveSettings?.(s);
    });

    el.downloadLog.addEventListener('click', () => onDownloadLog?.());

    /* ── 感知可视化开关 ── */
    // human 是"玩家长什么样"，不叫可视化：它常驻，按 P 收起调试图层时
    // 两具人形都还在（那正是正式演示要的画面）。胶囊线框默认关 ——
    // 人形在了，再叠一层半透明壳只会糊成一团。
    const viz = {
      fov: el.fovToggle?.checked ?? true,
      fovGround: el.fovGroundToggle?.checked ?? true,
      human: el.humanToggle?.checked ?? true,
      proxy: el.proxyToggle?.checked ?? false,
      wall: el.wallToggle?.checked ?? false,
    };

    function applyViz(patch = {}) {
      Object.assign(viz, patch);
      if (el.fovToggle) el.fovToggle.checked = viz.fov;
      if (el.fovGroundToggle) el.fovGroundToggle.checked = viz.fovGround;
      if (el.humanToggle) el.humanToggle.checked = viz.human;
      if (el.proxyToggle) el.proxyToggle.checked = viz.proxy;
      if (el.wallToggle) el.wallToggle.checked = viz.wall;
      onVizChange?.({ ...viz });
    }

    el.fovToggle?.addEventListener('change', () => applyViz({ fov: el.fovToggle.checked }));
    el.fovGroundToggle?.addEventListener('change', () => applyViz({ fovGround: el.fovGroundToggle.checked }));
    el.humanToggle?.addEventListener('change', () => applyViz({ human: el.humanToggle.checked }));
    el.proxyToggle?.addEventListener('change', () => applyViz({ proxy: el.proxyToggle.checked }));
    el.wallToggle?.addEventListener('change', () => applyViz({ wall: el.wallToggle.checked }));
    el.shout?.addEventListener('click', () => onShout?.());
    el.proxyReset?.addEventListener('click', () => onProxyReset?.());

    /* ── 门控驱动转头（S1c）。这不是可视化开关，是行为开关 ── */
    if (el.attentionToggle) {
      el.attentionToggle.addEventListener('change', () => {
        onAttentionChange?.(el.attentionToggle.checked);
      });
    }

    /* ── 感知反应（S2.5）。同样是行为开关：关掉就只剩面板那一行字 ── */
    if (el.reactToggle) {
      el.reactToggle.addEventListener('change', () => {
        onReactionChange?.(el.reactToggle.checked);
      });
    }

    /* ── 开关只控制主动回忆 ── */
    if (el.memoryToggle) {
      el.memoryToggle.addEventListener('change', () => {
        onRecallChange?.(el.memoryToggle.checked);
      });
    }

    /* ── 对白配动作（S3.5）。关掉 = 一句话仍只按文字理解，用于 A/B 反证 ── */
    if (el.fusionToggle) {
      el.fusionToggle.addEventListener('change', () => {
        onFusionChange?.(el.fusionToggle.checked);
      });
    }

    let currentPage = 'mock';
    const tabs = document.querySelectorAll('[data-page]');
    function selectPage(page) {
      const api = page === 'api';
      currentPage = page;
      $('mock-tools').hidden = api;
      $('api-settings').hidden = !api;
      tabs.forEach(tab => tab.setAttribute('aria-pressed', String(tab.dataset.page === page)));
      el.debug.scrollTop = 0;
    }
    function toggleDebug(page = 'mock') {
      const open = !el.debug.classList.contains('open') || currentPage !== page;
      if (open) selectPage(page);
      showPanel(open);
      onToggleDebug?.(open);
    }
    selectPage('mock');
    tabs.forEach(tab => tab.addEventListener('click', () => toggleDebug(tab.dataset.page)));
    $('panel-close').onclick = () => toggleDebug(currentPage);
    $('use-mock').onclick = () => switchAPI(false);
    return {
      toggleDebug,
      /** 一键收起/展开感知可视化（线框 + 胶囊）。**不动玩家人形** ——
       * 收起之后画面里应该剩下两个人在互动，而不是又退回一个胶囊 */
      togglePerception() {
        const on = !(viz.fov || viz.fovGround || viz.proxy);
        applyViz({ fov: on, fovGround: on, proxy: false });
        return on;
      },
      get viz() {
        return { ...viz };
      },
      /** __npc.setFovFan() 改了开关之后同步 checkbox */
      setFovGroundToggle(on) {
        if (el.fovGroundToggle) el.fovGroundToggle.checked = !!on;
        viz.fovGround = !!on;
      },
      /** 外部（快捷键 / __npc）改开关后，把 UI 同步上 —— 否则面板和实际状态不一致 */
      setAttentionToggle(on) {
        if (el.attentionToggle) el.attentionToggle.checked = !!on;
      },
      /** __npc.setReaction() 改了开关之后同步 checkbox，别让面板骗人 */
      setReactionToggle(on) {
        if (el.reactToggle) el.reactToggle.checked = !!on;
      },
      /** __npc.setRecall() 改了开关之后同步 checkbox */
      setRecallToggle(on) {
        if (el.memoryToggle) el.memoryToggle.checked = !!on;
      },
      /** __npc.setFusion() 改了开关之后同步 checkbox */
      setFusionToggle(on) {
        if (el.fusionToggle) el.fusionToggle.checked = !!on;
      },
      /** __npc.setHuman() 改了开关之后同步 checkbox */
      setHumanToggle(on) {
        if (el.humanToggle) el.humanToggle.checked = !!on;
      },
      readSettings,
    };
  }

  return {
    el,
    boot,
    bootDone,
    bootError,
    showSpeech,
    setAvatarInfo,
    setPlan,
    setChannels,
    setPerception,
    setRecordCount,
    setBrainStatus,
    bind,
    get settings() {
      return settings;
    },
  };
}
