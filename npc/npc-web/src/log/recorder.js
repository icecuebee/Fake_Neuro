/**
 * 回合记录器
 *
 * 这是整个项目里最容易被低估的资产：每一轮都自动留下
 *   (玩家输入 → 感知状态 → 计划 → 校验结果 → 编译结果)
 * 四元组。等以后要把大模型蒸馏成「200ms 内能出结果」的小策略，
 * 这批数据就是训练集 —— 现在的「慢」，恰好是在为将来的「快」造数据。
 *
 * 导出成 JSONL，一行一回合，方便直接喂给训练脚本或 pandas。
 */

const MAX_ENTRIES = 500;

export function createRecorder() {
  /** @type {object[]} */
  const entries = [];
  const startedAt = new Date().toISOString();

  /**
   * @param {object} e
   * @param {number} e.turnId
   * @param {string} e.playerText
   * @param {object} e.plan        校验后的计划
   * @param {string} [e.raw]       模型原始输出（含错误，训练时有用）
   * @param {{ok:boolean, errors:string[], warnings:string[]}} e.validation
   * @param {'mock'|'llm'|'fallback'} [e.source]
   * @param {number} [e.latencyMs]
 * @param {object} [e.compiled]  编译结果摘要
 * @param {object} [e.memory]    S3：本回合时她的工作记忆快照。
 *        日志要能回答「她当时为什么那么做」—— 光有计划不够，还得有
 *        她当时记得什么、上次看见你是几秒前、把握多少。
 * @param {object} [e.fusion]    S3.5：本轮断句窗口 + 区间动作结论 + 候选集。
 *        即使结论没进 prompt 也存，才能回答「她为什么没提那个动作」。
 * @param {object} [e.presence]  S6：本回合她以为你站在哪、看不看得见你。
 *        日志要能回答「她当时知不知道自己背对着你」—— 少了它，
 *        「看不见」和「没回应」在数据里永远分不开。
 */
  /**
   * 补写最近一条记录。
   *
   * 有些量在回合**结束之后**才存在（最典型的是 TTS 的真实时长和边界条数 ——
   * 它们要等 onend）。重新 push 一条会把同一回合记两次，所以给一个补写口。
   * @param {object} fields
   */
  function patchLast(fields) {
    const rec = entries[entries.length - 1];
    if (!rec) return null;
    Object.assign(rec, fields);
    return rec;
  }

  function push(e) {
    const rec = {
      ts: new Date().toISOString(),
      turn_id: e.turnId,
      player_text: e.playerText,
      source: e.source ?? 'unknown',
      latency_ms: e.latencyMs ?? null,
      validation_ok: e.validation?.ok ?? false,
      validation_errors: e.validation?.errors ?? [],
      validation_warnings: e.validation?.warnings ?? [],
      // 训练只关心「干净的样本」，所以计划单独放
      plan: e.plan ?? null,
      // 保留同一个对象，排队的伸手可能在后续帧完成或被撤销。
      ...(e.initiative?{initiative:e.initiative}:{}),
      behavior: e.behavior ?? null,
      intents: e.plan?.self_check?.want_to_convey ?? [],
      // 原始输出保留下来，才能分析模型是怎么错的
      raw: e.raw ?? null,
      compiled: e.compiled ?? null,
      memory: e.memory ?? null,
      fusion: e.fusion ?? null,
      presence: e.presence ?? null,
      /* 现场控制：这一回合"说话 → 起手/出声"的延迟、反射延迟分布、让位次数。
       * ⚠ 这个对象必须显式列在这里 —— `push` 是**白名单**实现，没列出来的字段
       * 会被静默丢掉（`control` 就这样丢过一整版，面板上有、日志里没有）。 */
      control: e.control ?? null,
      /* 流式：首字节 / 台词闭合 / 整包，三个时刻。
       * 它们分开存才能回答「这一回合慢在生成尾巴上，还是没走流式」。 */
      timings: e.timings ?? null,
      utterance_locked: e.utteranceLocked ?? null,
      body_start_ms: e.bodyStartMs ?? null,
      /* 口型：估算时长 vs 实测时长、边界条数、首条边界滞后。
       * 回合结束时才拿得到（onend），所以走 patchLast 补写。 */
      speech: e.speech ?? null,
      /* 打断：这一回合是不是半路被掐的（谁掐的、掐的时候她还在干嘛）。
       * 训练集要能筛掉"没说完"的样本 —— 它们和完整回合不是一类。 */
      interrupted: e.interrupted ?? null,
      /* 上句被打断这件事**有没有进这一轮的 prompt**（说到第几字 / 共几字 / 多久前）。
       * 没有它，"她补完了没说完的话"和"她故意不提"在日志里分不开。 */
      cut_in_prompt: e.cutInPrompt ?? null,
    };
    entries.push(rec);
    if (entries.length > MAX_ENTRIES) entries.shift();
    return rec;
  }

  function toJSONL() {
    return entries.map((e) => JSON.stringify(e)).join('\n');
  }

  function download(filename) {
    const blob = new Blob([toJSONL()], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename ?? `npc-turns-${Date.now()}.jsonl`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return {
    push,
    patchLast,
    toJSONL,
    download,
    get entries() {
      return entries;
    },
    get count() {
      return entries.length;
    },
    get startedAt() {
      return startedAt;
    },
  };
}

/**
 * 统计一批记录的失败率 —— P0 的过关标准就是这个数
 * （H2：200 回合解析失败率 < 10%）
 */
export function summarize(entries) {
  if (!entries.length) return { total: 0, ok: 0, rate: 0 };
  const ok = entries.filter((e) => e.validation_ok && e.source !== 'fallback').length;
  return {
    total: entries.length,
    ok,
    rate: ok / entries.length,
    avgLatency:
      Math.round(
        entries.reduce((s, e) => s + (e.latency_ms ?? 0), 0) / Math.max(1, entries.length),
      ),
    bySource: entries.reduce((m, e) => {
      m[e.source] = (m[e.source] ?? 0) + 1;
      return m;
    }, {}),
  };
}
