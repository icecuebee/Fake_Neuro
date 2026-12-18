/**
 * 把「你此刻站在我哪、我看不看得见你」翻成给大脑的一段中文观测
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要它（S3 / S3.5 之后剩下的那道口子）
 * ══════════════════════════════════════════════════════════════
 * 到 2026-12-03 为止，门控算出来的东西有三个去向：面板上的数字、转头、
 * 识别器的 veto。唯独**不进 prompt** —— 所以"你在她背后说话"和"你贴着她
 * 脸说话"这两件事，她的回答除了"动作认没认出来"以外没有区别。她知道
 * 你刚才走开了（记忆里有），但不知道自己此刻正背对着你。
 *
 * MVP 第 2 条标准是「她的反应依赖她看见了什么」。记忆管**过去**，
 * 这个模块管**当下**。
 *
 * ══════════════════════════════════════════════════════════════
 * 记忆不许比感知更确定（这条契约在这里最容易被破）
 * ══════════════════════════════════════════════════════════════
 * 最容易写错的一版是：不管看不看得见，都报一句「你在我右后方 2.4 m」。
 * 那是作弊 —— `out_of_fov` 的意思是**她没看见**，她凭什么知道 2.4 m。
 *
 * 所以每一档能说到什么程度，是分开定的：
 *
 *   clear / partial   看得见 → 方位 + 距离都可以说（人估距离是准的）
 *   peripheral        只在余光里 → 方位粗档 + 距离粗档，不许说"看得清"
 *   occluded          视线被挡 → 只说"被挡住"，方位带「大概」
 *   out_of_fov + 听见 听觉是全向的，能定位 → 方位粗档 + 「大概」+ 距离粗档
 *   out_of_fov 没听见 只剩"看不见"这一件事 → **不报方位、不报距离**
 *   too_far           「太远了，看不清」，不报数字
 *
 * ══════════════════════════════════════════════════════════════
 * 方位是她的左右，不是屏幕的左右
 * ══════════════════════════════════════════════════════════════
 * `gate.angleOf()` 的 h **正 = 她的左手边**（因为 right = forward × up
 * 算出的是 −X）。所以 h > 0 必须说"我左边"，说反了在画面上看不出来，
 * 只有被试会觉得"她怎么连我在哪边都搞错"。`presence:check` 里有断言钉住。
 */

/** 方位分档（度）。粗档用于看不见 / 余光 / 靠听的时候 */
export const PRESENCE = Object.freeze({
  frontDeg: 20, // |h| ≤ 20  → 正前方
  frontSideDeg: 55, // ≤ 55      → 左前方 / 右前方
  sideDeg: 100, // ≤ 100     → 左手边 / 右手边
  behindDeg: 145, // ≤ 145     → 左后方 / 右后方，再往外是正后方

  /** 垂直：低于这个角度说明对方矮很多（蹲着 / 坐着），得低头 */
  lowDeg: -22,

  /** 距离粗档的切点（米） */
  armDist: 1.0, // 不到一步
  stepDist: 2.0, // 一两步
  fewStepDist: 4.0, // 三四步
});

/**
 * 注入 system prompt 的规矩。只在**本轮真有一份当下的观测**时才出现，
 * 没有 presence 的回合（含全部旧脚本、llm:soak）system prompt 逐字不变。
 */
export const PRESENCE_RULES = Object.freeze([
  '方位是**你的处境**，不是要念出来的台词：只有它影响你怎么回应时才体现出来。',
  '看不见 / 被挡住 / 只在余光里时，不许说你看见了对方的动作、表情或穿着。',
  '带「大概 / 好像」的方位和距离只能当估计，不要当成量出来的数字说出口。',
  '听得见不等于看得见：你可以回应声音，但不能描述在声音里"看见"了什么。',
  '别主动播报"你站在我左边一米五"这种话 —— 人不会这么说话。',
]);

/** 方位粗档 → 中文。h 正 = 她的左手边 */
export function bearingOf(h) {
  const a = Math.abs(h);
  const left = h > 0;
  if (a <= PRESENCE.frontDeg) return { key: 'front', cn: '正前方' };
  if (a <= PRESENCE.frontSideDeg) return { key: left ? 'front_left' : 'front_right', cn: left ? '左前方' : '右前方' };
  if (a <= PRESENCE.sideDeg) return { key: left ? 'left' : 'right', cn: left ? '左手边' : '右手边' };
  if (a <= PRESENCE.behindDeg) return { key: left ? 'back_left' : 'back_right', cn: left ? '左后方' : '右后方' };
  return { key: 'behind', cn: '正后方' };
}

/**
 * 距离粗档 → 中文短句。只给看不见 / 余光 / 靠听的时候用。
 * 返回的是**能直接接在方位后面**的片段：「你在我左手边、三四步远」。
 * 最后一档不写"××步"，因为超过四五步再数步数就不像人说话了。
 */
export function distancePhrase(d) {
  if (!Number.isFinite(d)) return '';
  if (d < PRESENCE.armDist) return '一步以内';
  if (d < PRESENCE.stepDist) return '一两步远';
  if (d < PRESENCE.fewStepDist) return '三四步远';
  return '离得挺远';
}

const r1 = (n) => (Math.round(n * 10) / 10).toFixed(1);

/**
 * 读一帧门控，得出「当下的处境」。**纯函数**，不读全局、不碰 three。
 *
 * @param {object|null} frame gate.update() 的返回
 * @param {{entityId?: string}} [opts]
 * @returns {{
 *   tier: 'clear'|'partial'|'peripheral'|'occluded'|'absent'|'far'|'close',
 *   certainty: 'observed'|'glimpsed'|'heard_only'|'absent',
 *   bearing: {key:string, cn:string}|null,
 *   angleH: number|null, distance: number|null,
 *   heard: boolean, seen: boolean, attended: boolean,
 *   line: string,
 * }|null}  null = 这一回合没有可用的当下观测（零回归的关键）
 */
export function presenceOf(frame, opts = {}) {
  const id = opts.entityId ?? 'player_1';
  const e = frame?.entities?.find?.((q) => q.id === id);
  if (!e) return null;

  const vis = e.visibility;
  const heard = !!e.heard;
  const dist = Number.isFinite(e.distance) ? e.distance : null;
  const h = Number.isFinite(e.angle?.h) ? e.angle.h : null;
  const v = Number.isFinite(e.angle?.v) ? e.angle.v : null;
  const bearing = h == null ? null : bearingOf(h);
  const low = v != null && v < PRESENCE.lowDeg;

  /* ── 看得见的三档：能说方位，也能说距离 ── */
  if (vis === 'clear') {
    return pack('clear', 'observed', `此刻：你在我${bearing?.cn ?? '视野里'}约 ${r1(dist)} m，`
      + `我看得很清楚${low ? '（我得稍微低头看你）' : ''}。`, { e, bearing, h, dist, heard });
  }

  if (vis === 'partial') {
    return pack('partial', 'glimpsed', `此刻：你在我${bearing?.cn ?? '视野里'}约 ${r1(dist)} m，`
      + '但身子有一半被挡住了，只看得见一部分。', { e, bearing, h, dist, heard });
  }

  if (vis === 'peripheral') {
    return pack('peripheral', 'glimpsed',
      `此刻：你在我${bearing?.cn ?? '侧面'}、${distancePhrase(dist)}，只在余光里 —— `
      + '我知道那边有人，看不清在做什么。', { e, bearing, h, dist, heard });
  }

  /* ── 看不见的三档：能说到什么程度，取决于还有没有别的线索 ── */
  if (vis === 'occluded') {
    return pack('occluded', 'glimpsed',
      `此刻：你那边的视线被挡住了，我看不见你（大概在我${bearing?.cn ?? '附近'}）。`,
      { e, bearing, h, dist, heard });
  }

  if (vis === 'too_far') {
    return pack('far', heard ? 'heard_only' : 'absent',
      `此刻：你那边太远了，我看不清${heard ? '，但听得见你说话。' : '。'}`,
      { e, bearing, h, dist, heard });
  }

  if (vis === 'too_close') {
    return pack('close', 'observed', '此刻：你离我太近了，我得仰起头才看得见你的脸。',
      { e, bearing, h, dist, heard });
  }

  // out_of_fov 以及任何未知档：**看不见**是唯一确定的事。
  // 听见了才能说方位（听觉全向，但只能给粗档），没听见就一个字都不许多说。
  const tail = heard
    ? `，但听得见你在我${bearing?.cn ?? '附近'}说话（${distancePhrase(dist)}）。`
    : '，也没听见你那边有动静。';
  return pack('absent', heard ? 'heard_only' : 'absent', `此刻：我看不见你${tail}`,
    { e, bearing, h, dist, heard });
}

function pack(tier, certainty, line, { e, bearing, h, dist, heard }) {
  return {
    tier,
    certainty,
    bearing,
    angleH: h,
    distance: dist,
    heard,
    seen: !!e.seen,
    attended: !!e.attended,
    line,
  };
}

/**
 * 便利函数：只要那一行字。
 *
 * 两种入参都收：门控帧（自己再算一遍）或 presenceOf() 的结果（直接用）。
 * 之所以允许后者，是因为提示词那层拿到的是**已经算好的结论** ——
 * 再传一帧进去会算第二遍，一旦两次结果不同，就是"面板说一套、prompt 说一套"。
 *
 * @returns {string|null} null = 不注入（prompt 与没有这个功能时逐字相同）
 */
export function presenceLine(src, opts = {}) {
  if (src && typeof src.line === 'string' && typeof src.tier === 'string') return src.line;
  return presenceOf(src, opts)?.line ?? null;
}

/** 面板 / 事件栏的一句话标签 */
export function describePresence(p) {
  if (!p) return '—';
  const bits = [p.tier];
  if (p.bearing) bits.push(p.bearing.cn);
  if (p.distance != null) bits.push(`${r1(p.distance)}m`);
  if (p.heard) bits.push('听得见');
  return bits.join(' · ');
}

/** 自检用：枚举所有可能生成的措辞，检查有没有漏出内部 token */
export function allPresenceLines() {
  const out = [];
  const visses = ['clear', 'partial', 'peripheral', 'occluded', 'too_far', 'too_close', 'out_of_fov', null];
  const hs = [0, 12, 21, 40, 54, 56, 80, 99, 101, 130, 144, 146, -12, -21, -40, -56, -80, -101, -130, -146];
  const vs = [0, -30];
  for (const visibility of visses) {
    for (const h of hs) {
      for (const v of vs) {
        for (const heard of [false, true]) {
          for (const distance of [0.4, 0.9, 1.6, 3.2, 7.9, 9.5]) {
            const p = presenceOf({
              entities: [{
                id: 'player_1', visibility, seen: visibility === 'clear',
                attended: false, distance, angle: { h, v }, heard,
              }],
            });
            if (p) out.push(p.line);
          }
        }
      }
    }
  }
  return [...new Set(out)];
}

/**
 * 台词里不许出现内部 token / 英文档位名。返回问题数组，空 = 通过
 */
export function presenceVocabIssues(lines = allPresenceLines()) {
  const banned = [
    'out_of_fov', 'occluded', 'peripheral', 'partial', 'too_far', 'too_close',
    'clear', 'player_1', 'entityId', 'presenceOf', 'presenceLine',
    'null', 'undefined', 'NaN',
  ];
  const re = new RegExp(`\\b(${banned.join('|')})\\b`, 'i');
  return lines.filter((l) => re.test(l));
}
