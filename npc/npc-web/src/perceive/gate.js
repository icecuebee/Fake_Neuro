/**
 * 几何门控（L1 感知的第一道闸）
 *
 * 它要回答的唯一问题：**她此刻能不能看见这个人，看清了多少。**
 *
 * 为什么单独成一个纯函数模块，不写在渲染循环里：
 *   1. 可测。五个坑（边缘抖动、射线打自己、坐标混淆、频率失配、遮挡比）
 *      全部能在 node 里钉死，不需要开浏览器、不需要眼睛看
 *   2. 可换。将来接真人摄像头 / 第二个角色 / UE，只换"谁提供位置和朝向"，
 *      这里一行不改。这是抽象存在的全部理由
 *   3. 可复用。不依赖 three，只吃 {x,y,z}，所以也能喂给别的运行时
 *
 * 坐标系约定（与 src/avatar/frame.js 一致）：
 *   forward 是角色面朝方向；right = forward × up（竖直向上）。
 *   角度 h 为正表示目标在**她的左手边** —— 因为 right 算出来是 −X。
 *   这个符号不要靠猜，check-gate.js 里有断言锁住。
 *
 * 输出四档可见性，不是一个布尔值：
 *   clear       在精看锥内、无遮挡 → 能看清动作，可以送识别器
 *   partial     在锥内，但有一半被挡住（只看见手/只看见头）
 *   peripheral  在检测锥内但不在精看锥（余光扫到，别转头）
 *   occluded    位置在锥内，但被完全挡住
 *   out_of_fov  不在检测锥（背后、太偏）
 *   too_far / too_close  距离越界
 *
 * 「看见」和「注意」是两件事：
 *   seen     视觉上真的存在（含 peripheral 与 partial）
 *   attended 进了注意瓶颈（会被转头看），只有精看锥内、看得见的人能进
 * 少了这一层区分，行为就只剩"盯住"和"完全不知道"两档，
 * "有人从旁边走过去、她眼角扫到但没转头"这个最像人的中间态就没了。
 */

/* ══════════════════════════════════════════════════════════════
 * 配置
 * ══════════════════════════════════════════════════════════════ */

/**
 * 默认参数。数字来自人眼的粗略量级，不是标定值 ——
 * 它们决定"像人"还是"像监控"，M2 之后按观感调，但语义别改。
 */
export const DEFAULTS = {
  minDist: 0.35, // 近了看不清（也是社交压迫）
  maxDist: 8.0, // 远了不计（超过这个不可能是社交对象）

  defaultHeight: 1.7, // 没给 height 时按这个算探针与人脸高度
  focusRatio: 0.85, // 看的是对方的脸（占身高比例），不是鞋

  fovHalfH: 90, // 检测锥水平半角 —— 人眼余光约 ±90
  fovHalfVUp: 30, // 抬头方向 30
  fovHalfVDown: 40, // 低头方向 40（站立时看得见自己的脚）

  fovealHalfH: 30, // 精看锥，约等于"能看清手势"的范围
  fovealHalfVUp: 20,
  fovealHalfVDown: 25,

  exitMarginH: 10, // 施密特触发器：出去要比进来多 10°，防边缘抖动
  exitMarginV: 8,

  hearRange: 12, // 听觉范围（全向，不受锥体限制）
  approachDist: 1.5, // 进入这个距离算"靠近了"
  leaveDist: 2.0, // 退到这么远才算"走开"（滞回）

  ttl: 8.0, // 记忆存活时间（秒）
  tau: 4.0, // 记忆衰减时间常数（秒）

  fovealK: 1, // 精看瓶颈：同时只能看清一个人
  peripheralK: 3, // 余光里最多同时报几个人

  noveltyMs: 300, // 新出现的注意脉冲时长
  staticSpeed: 0.05, // 低于这个速度视为静止（人形目标的抖动噪声余量）

  // salience 权重，和必须为 1
  w: { centrality: 0.35, proximity: 0.2, motion: 0.25, speaking: 0.15, novelty: 0.05 },
};

/**
 * 探针高度（占身高比例）。
 *
 * ⚠ 这里有个必须提前解决的坑：如果实体位置给的是**脚底**、眼睛在 1.55 m，
 * 那么 1.5 m 外的人会落在 −46°，直接掉出垂直视野（−40°）。
 * 真人不会这样，因为视线对着的是对方的脸，不是对方的鞋。
 * 所以：位置仍是脚底（移动系统最自然的锚点），但测角度和距离时
 * 统一算到 `focusRatio` 高度（≈脸），探针也按比例缩放，
 * 这样 1.6 m 和 1.9 m 的人都不会因为身高级差被误判出视野。
 */
/**
 * 遮挡探针。
 *
 * `bones` 用的是 **VRM humanoid 的规范骨名**（`leftShoulder` / `rightShoulder`），
 * 不是"肩膀"这种抽象说法。
 *
 * 为什么必须写规范名：`visibleBones` 是要交给下游的 ——
 * `pipeline.js` 拿它算"哪些通道是幻觉"，用 `dropBones(features, hidden)`
 * 按**字符串前缀**匹配特征 key。写成 `'shoulders'` 时，它和真实的
 * `rightShoulder` 一个都匹配不上，于是耸肩这类只动肩的动作会被整段丢掉，
 * 表现为"她明明看得见却在耸肩时判成没看懂"（实测 d 从 0.001 涨到 0.108）。
 *
 * 覆盖范围必须等于 `gestures.js` 词表里出现的全部骨 ——
 * `check-gate` 的 F 节会拿词表做交叉核对，加了新骨忘了加探针就会挂。
 */
const PROBES = [
  // 头：`neck` 归到这里，它单独被挡住时头也看不清了
  { name: 'head', ratio: 0.93, bones: ['head', 'neck'] },
  // 躯干 + 双肩
  { name: 'chest', ratio: 0.68, bones: ['spine', 'chest', 'leftShoulder', 'rightShoulder', 'hips'] },
  // 双手（左右各探一次，所以 dx 让探针点偏到两侧）
  {
    name: 'hands',
    ratio: 0.55,
    dx: 0.14,
    bones: [
      'leftUpperArm', 'leftLowerArm', 'leftHand',
      'rightUpperArm', 'rightLowerArm', 'rightHand',
    ],
  },
];

/** 取某个高度比例上的点（pos = 脚底） */
function pointAt(pos, height, ratio, dx = 0) {
  return { x: pos.x + dx, y: pos.y + height * ratio, z: pos.z };
}

export const VISIBILITY = Object.freeze({
  CLEAR: 'clear',
  PARTIAL: 'partial',
  PERIPHERAL: 'peripheral',
  OCCLUDED: 'occluded',
  OUT: 'out_of_fov',
  FAR: 'too_far',
  CLOSE: 'too_close',
});

/* ══════════════════════════════════════════════════════════════
 * 向量小工具（不依赖 three，只吃 {x,y,z}）
 * ══════════════════════════════════════════════════════════════ */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => clamp(v, 0, 1);
const DEG = 180 / Math.PI;

function sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function len(a) {
  return Math.hypot(a.x, a.y, a.z);
}
function norm(a) {
  const l = len(a);
  return l > 1e-9 ? { x: a.x / l, y: a.y / l, z: a.z / l } : { x: 0, y: 0, z: 1 };
}
function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
/** a×b 的 y 分量，用来给水平角定符号 */
function crossY(a, b) {
  return a.z * b.x - a.x * b.z;
}

/**
 * 目标相对 self 的水平/垂直角（度）。
 *
 * 水平：先各自压到 XZ 平面再算有符号夹角。**不能**用三维点积直接 acos，
 * 那样既丢符号，又会被身高差污染 —— 一个蹲在地上的人会显示成"偏了很多度"。
 * 垂直：用 atan2(dy, 水平距离)，抬头为正。
 *
 * @returns {{h: number, v: number}} h 正 = 她的左手边
 */
export function angleOf(self, pos) {
  const d = sub(pos, self.eye);
  const f = norm(self.forward);
  const fH = Math.hypot(f.x, f.z) > 1e-6 ? norm({ x: f.x, y: 0, z: f.z }) : { x: 0, y: 0, z: 1 };
  const dH = Math.hypot(d.x, d.z);
  const h = dH < 1e-6 ? 0 : Math.atan2(crossY(fH, norm({ x: d.x, y: 0, z: d.z })), dot(fH, norm({ x: d.x, y: 0, z: d.z }))) * DEG;
  const v = Math.atan2(d.y, Math.max(dH, 1e-6)) * DEG;
  return { h, v };
}

/* ══════════════════════════════════════════════════════════════
 * 门控
 * ══════════════════════════════════════════════════════════════ */

/**
 * @param {object} [opts] 覆盖 DEFAULTS 里的任意字段
 * @param {(from:{x,y,z}, to:{x,y,z}) => boolean} [opts.occluder]
 *        遮挡查询：返回 true 表示 from→to 被挡住。
 *        没有就视为全通透（M1 只验几何；M2 接 three 的 Raycaster）。
 */
export function createGate(opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const occluder = opts.occluder ?? null;

  /** 每个实体的滞回/记忆状态 */
  const state = new Map();
  let tick = 0;
  let lastAttended = null;
  let lastFrame = null;

  function fresh() {
    return {
      inDet: false, // 当前是否被判在检测锥内（带滞回）
      inFov: false, // 当前是否被判在精看锥内（带滞回）
      prevSeen: false,
      prevSpeaking: false,
      prevNear: false,
      firstSeenT: null,
      lastSeenT: null,
      lastSeenPos: null,
      lastVisibility: null,
    };
  }

  /** 带滞回的阈值：已经在里面了就用放宽的阈值，避免边界抖动 */
  function limit(base, was, margin) {
    return was ? base + margin : base;
  }

  /**
   * 跑一次门控。
   *
   * @param {{eye:{x,y,z}, forward:{x,y,z}}} self 她自己（眼睛位置 + 面朝方向）
   * @param {Array<{id:string, kind?:string, pos:{x,y,z}, vel?:{x,y,z}, speaking?:boolean}>} entities
   * @param {number} t 秒（必须和播放器同一个时钟，别另起 performance.now）
   */
  function update(self, entities = [], t = 0) {
    tick += 1;
    const eye = self.eye;
    const forward = norm(self.forward);
    const selfRef = { eye, forward };
    const out = [];
    const memory = [];
    const events = [];

    for (const ent of entities) {
      const st = state.get(ent.id) ?? fresh();
      state.set(ent.id, st);

      const height = ent.height ?? cfg.defaultHeight;
      const focus = pointAt(ent.pos, height, cfg.focusRatio);
      const dist = len(sub(focus, eye));
      const ang = angleOf(selfRef, focus);

      const speed = ent.vel ? len(ent.vel) : 0;
      const speaking = !!ent.speaking;
      const heard = speaking && dist <= cfg.hearRange;

      // 听觉先于视觉判断 —— 顺序不能反。
      // 10 m 外喊她，视觉上已经 too_far（>8 m），但耳朵听得见；
      // 如果把 heard 写在 G1 后面，远距离说话会被距离闸短路掉，
      // 「背后有人喊她」这条就永远不触发（自检里 H 节抓的就是这个）。
      if (heard && !st.prevSpeaking) {
        events.push({ type: 'heard', id: ent.id, t, angle: ang, distance: dist });
      }
      st.prevSpeaking = speaking;

      // ── G1 距离 ──
      if (dist > cfg.maxDist || dist < cfg.minDist) {
        const vis = dist > cfg.maxDist ? VISIBILITY.FAR : VISIBILITY.CLOSE;
        out.push(entry(ent, st, vis, false, false, dist, ang, 0, [], 0, heard));
        if (st.prevSeen) events.push({ type: 'left_fov', id: ent.id, t, visibility: vis });
        st.prevSeen = false; // 别忘了改，否则 left_fov 会每帧重发
        const m = memoryOf(st, t, cfg);
        if (m) memory.push({ id: ent.id, ...m });
        continue;
      }

      // ── G2 视野锥（带滞回）──
      const hLim = limit(cfg.fovHalfH, st.inDet, cfg.exitMarginH);
      const inDet = Math.abs(ang.h) <= hLim &&
        ang.v <= limit(cfg.fovHalfVUp, st.inDet, cfg.exitMarginV) &&
        ang.v >= -limit(cfg.fovHalfVDown, st.inDet, cfg.exitMarginV);
      st.inDet = inDet;

      const fhLim = limit(cfg.fovealHalfH, st.inFov, cfg.exitMarginH);
      const inFov = inDet && Math.abs(ang.h) <= fhLim &&
        ang.v <= limit(cfg.fovealHalfVUp, st.inFov, cfg.exitMarginV) &&
        ang.v >= -limit(cfg.fovealHalfVDown, st.inFov, cfg.exitMarginV);
      st.inFov = inFov;

      // ── G3 遮挡 ──
      let blocked = 0;
      let probes = 0;
      const visibleBones = [];
      if (inDet && occluder) {
        for (const p of PROBES) {
          const targets = p.dx === undefined
            ? [pointAt(ent.pos, height, p.ratio)]
            : [
                pointAt(ent.pos, height, p.ratio, -p.dx),
                pointAt(ent.pos, height, p.ratio, p.dx),
              ];
          let anyClear = false;
          for (const to of targets) {
            probes += 1;
            if (occluder(eye, to)) blocked += 1;
            else anyClear = true;
          }
          if (anyClear) visibleBones.push(...p.bones);
        }
      } else if (inDet) {
        // 没有遮挡查询 = 全通透
        for (const p of PROBES) visibleBones.push(...p.bones);
        probes = PROBES.length;
      }
      const occRatio = probes > 0 ? blocked / probes : 0;

      // ── 定档 ──
      let vis;
      if (!inDet) vis = VISIBILITY.OUT;
      else if (occRatio >= 1) vis = VISIBILITY.OCCLUDED;
      else if (occRatio > 0) vis = VISIBILITY.PARTIAL;
      else if (inFov) vis = VISIBILITY.CLEAR;
      else vis = VISIBILITY.PERIPHERAL;

      const seen = vis === VISIBILITY.CLEAR || vis === VISIBILITY.PARTIAL || vis === VISIBILITY.PERIPHERAL;

      // ── G4 显著性 ──
      const salience = scoreSalience({ ang, dist, speed, speaking, st, t, cfg });

      out.push(entry(ent, st, vis, seen, false, dist, ang, occRatio, visibleBones, salience, heard));

      // ── 事件（边沿触发，不是每帧重复） ──
      if (seen && !st.prevSeen) {
        events.push({ type: 'entered_fov', id: ent.id, t, visibility: vis });
        st.firstSeenT = t;
      }
      if (!seen && st.prevSeen) {
        events.push({ type: 'left_fov', id: ent.id, t, visibility: vis });
      }
      const near = dist <= (st.prevNear ? cfg.leaveDist : cfg.approachDist);
      if (near && !st.prevNear) {
        events.push({ type: 'approached', id: ent.id, t, distance: dist });
      }
      st.prevNear = near;
      st.prevSeen = seen;

      if (seen) remember(st, t, ent.pos, vis);
      else {
        // 这一帧没看见，但记忆还在 → 单独进 memory 栏，不混进 entities
        const m = memoryOf(st, t, cfg);
        if (m) memory.push({ id: ent.id, ...m });
      }
    }

    // ── G4 注意瓶颈：只给精看锥内、看得见的人分注意力 ──
    const foveal = out
      .filter((e) => (e.visibility === VISIBILITY.CLEAR || e.visibility === VISIBILITY.PARTIAL) && e.seen)
      .sort((a, b) => b.salience - a.salience);
    for (let i = 0; i < foveal.length; i++) {
      foveal[i].attended = i < cfg.fovealK;
    }
    const attended = foveal.find((e) => e.attended)?.id ?? null;

    // 余光里最多报 peripheralK 个，其余标 reported=false（知道有人，但不再细分）
    const periph = out
      .filter((e) => e.visibility === VISIBILITY.PERIPHERAL)
      .sort((a, b) => b.salience - a.salience);
    for (let i = 0; i < periph.length; i++) periph[i].reported = i < cfg.peripheralK;

    // 注意转移本身是个事件 —— 转头要由它驱动，不能每帧重新决定
    if (attended !== lastAttended) {
      events.push({ type: 'attention_shift', t, from: lastAttended, to: attended });
      lastAttended = attended;
    }

    out.sort((a, b) => b.salience - a.salience);

    const frame = {
      t,
      tick,
      self: { eye, forward },
      entities: out,
      attended,
      peripheral: periph.filter((e) => e.reported).map((e) => e.id),
      memory,
      events,
      stats: {
        considered: entities.length,
        seen: out.filter((e) => e.seen).length,
      },
    };
    lastFrame = frame;
    return frame;
  }

  function entry(ent, st, visibility, seen, attended, distance, ang, occRatio, visibleBones, salience, heard) {
    return {
      id: ent.id,
      kind: ent.kind ?? 'unknown',
      visibility,
      seen,
      attended,
      reported: seen,
      distance: +distance.toFixed(3),
      angle: { h: +ang.h.toFixed(2), v: +ang.v.toFixed(2) },
      occludedRatio: +occRatio.toFixed(3),
      visibleBones,
      salience: +salience.toFixed(3),
      confidence: +confidenceOf(distance, ang, occRatio, visibility, cfg).toFixed(3),
      heard,
    };
  }

  function remember(st, t, pos, vis) {
    st.lastSeenT = t;
    st.lastSeenPos = { x: pos.x, y: pos.y, z: pos.z };
    st.lastVisibility = vis;
  }

  return {
    update,
    cfg,
    /** 清空所有实体的滞回与记忆（换场景时用） */
    reset() {
      state.clear();
      tick = 0;
      lastAttended = null;
      lastFrame = null;
    },
    get last() {
      return lastFrame;
    },
    /** 调试用：某个实体的内部状态 */
    stateOf(id) {
      return state.get(id) ?? null;
    },
  };
}

/* ══════════════════════════════════════════════════════════════
 * 打分与置信度
 * ══════════════════════════════════════════════════════════════ */

/**
 * salience = 中心度 + 接近度 + 运动 + 说话 + 新出现
 *
 * 五项里真正让观感像人的是「运动」和「新出现」：
 * 只做中心度和接近度，她会像监控摄像头一样永远盯着最近的人；
 * 而静止的人从注意里掉出去，是真实存在的现象（也是"她发呆"能成立的原因）。
 */
function scoreSalience({ ang, dist, speed, speaking, st, t, cfg }) {
  const centrality = Math.pow(clamp01(1 - Math.abs(ang.h) / cfg.fovHalfH), 2);
  const proximity = clamp01(1 - dist / cfg.maxDist);
  const motion = clamp01((speed - cfg.staticSpeed) / 1.0);
  const spk = speaking ? 1 : 0;
  const fresh = st.firstSeenT !== null && (t - st.firstSeenT) * 1000 <= cfg.noveltyMs ? 1 : 0;
  const w = cfg.w;
  return clamp01(
    w.centrality * centrality +
      w.proximity * proximity +
      w.motion * motion +
      w.speaking * spk +
      w.novelty * fresh,
  );
}

/**
 * 置信度：距离 × 中心度 × 可见比例。
 * 注意它和 salience 不是一回事 —— salience 回答"该不该看她"，
 * confidence 回答"看得到多清楚"。一个动得很厉害但背对着你的人，
 * salience 高、confidence 低，这正是"眼角瞄到一团在动"。
 */
function confidenceOf(dist, ang, occRatio, visibility, cfg) {
  if (visibility === VISIBILITY.OUT || visibility === VISIBILITY.FAR || visibility === VISIBILITY.CLOSE) return 0;
  const prox = clamp01(1 - dist / cfg.maxDist);
  const hHalf = visibility === VISIBILITY.CLEAR || visibility === VISIBILITY.PARTIAL ? cfg.fovealHalfH : cfg.fovHalfH;
  const cen = clamp01(1 - Math.abs(ang.h) / hHalf);
  const clear = 1 - occRatio * 0.7;
  return clamp01(prox * (0.4 + 0.6 * cen) * clear);
}

/** 记忆条目：TTL 内才输出，置信度按 τ 指数衰减 */
function memoryOf(st, t, cfg) {
  if (st.lastSeenT === null) return null;
  const age = t - st.lastSeenT;
  if (age > cfg.ttl) return null;
  return {
    lastSeenT: +st.lastSeenT.toFixed(3),
    age: +age.toFixed(3),
    lastSeenPos: st.lastSeenPos,
    lastVisibility: st.lastVisibility,
    confidence: +clamp01(Math.exp(-age / cfg.tau)).toFixed(3),
  };
}
