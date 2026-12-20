/**
 * 增量 JSON 扫描器：从还在生长的 JSON 文本里，尽早取出**能用的那一部分**
 *
 * 为什么要它：
 *   `10-延迟拆解` 实测一次回合 2.02 s，其中 93% 是服务端在逐 token 生成。
 *   非流式时这 2 秒里我们手里什么都没有；流式之后，第一个字节 143 ms 就到了，
 *   **台词**（`utterance` 对象）在 1.38 s 左右闭合，剩下的 0.6 s 是在写
 *   timeline / gaze / expression。台词先出口，那 0.6 s 就不该白等。
 *
 * 为什么不是"增量 JSON 解析器"：
 *   写一个能容忍任意截断的通用解析器又长又容易错，而这里只需要知道
 *   **某一个对象什么时候闭合**。所以做法是：用字符级状态机只做括号配对
 *   （跳过字符串里的括号），一旦 `utterance` 的值对象闭合，就把那一小段
 *   切出来交给 `JSON.parse` —— 它此刻是**完整且合法**的 JSON，
 *   不需要我们自己写反序列化。
 *
 * 三条容易写错、这里明确处理的：
 *   1. 字符串里的 `{` `}` `"` 不算结构。转义 `\"` 也要跳过。
 *   2. `"utterance"` 只能作为**第一层**的键。它要是出现在某段台词里
 *      （"我记得你说过 utterance 这个词"），按文本匹配会误命中。
 *   3. delta 的边界可能**正好切在**字符串结束与冒号之间，所以"这是不是键"
 *      必须等下一个非空白字符才能定，不能当字符就判。
 */

/** 顶层对象里我们关心的那一个键 */
const TARGET_KEY = 'utterance';

/**
 * 把 JSON 字符串字面量的**内容**（不含引号、已转义）还原成真值。
 * 键名一般没有转义，但 `"utter\u0061nce"` 这种写法语法上是合法的，
 * 直接比原文字符串会漏掉。解析失败就退回原文 —— 反正只是个键名比较。
 */
function unquote(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
}

/**
 * @returns {{
 *   push: (delta: string) => ({text?:string, prosody?:object, mind?:object, poses?:object[], json?:object}|null),
 *   text: string,
 *   utterance: {text:string, prosody?:object}|null,
 *   json: object|null,
 *   error: string|null,
 *   stats: object,
 * }}
 */
export function createPlanStreamReader() {
  /** 累积的全文。切 span 要用它，所以不能只留尾巴 */
  let buf = '';
  /** 扫描指针：已经处理过的字符不再回看，push 是 O(delta) */
  let i = 0;

  let inStr = false;
  let esc = false;
  /** 当前字符串内容的起始下标（不含引号） */
  let strStart = -1;

  /** 深度：`{` 与 `[` 都算一层。顶层对象内部 depth === 1 */
  let depth = 0;
  let started = false;
  /** 顶层对象的起始下标 */
  let objStart = -1;

  /** 第一层上最近一个键名 */
  let keyAtTop = null;
  /** 刚闭合的字符串，等下一个非空白字符决定它是键还是值 */
  let pendingStr = null;
  /** 正在捕获的 `utterance` 值对象（`{` 的下标），-1 = 没在捕获 */
  let captureStart = -1;
  let inBody = false, poseStart = -1;
  const poses = [];

  let utterance = null;
  let parsed = null;
  let error = null;

  /** 时间戳只给调用方用，这里记的是**字符下标**，便于复现 */
  const stats = { chars: 0, utteranceAt: -1, completeAt: -1, pushes: 0 };

  function fail(msg) {
    if (!error) error = msg;
  }

  /**
   * @param {string} delta
   * @returns {{text?:string, prosody?:object, json?:object}|null}
   *   这一批字符里**新产生**的事件；没有就返回 null。
   *   `text` = 台词闭合（可能带 prosody）；`json` = 整个对象闭合。
   */
  function push(delta) {
    if (typeof delta !== 'string' || !delta) return null;
    buf += delta;
    stats.chars = buf.length;
    stats.pushes += 1;

    /** @type {{text?:string, prosody?:object, json?:object}|null} */
    let ev = null;

    for (; i < buf.length; i++) {
      const c = buf[i];

      /* ── 字符串内 ── */
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (c === '\\') { esc = true; continue; }
        if (c === '"') {
          inStr = false;
          pendingStr = { start: strStart, end: i };
        }
        continue;
      }

      /* ── 字符串开始 ── */
      if (c === '"') {
        inStr = true;
        strStart = i + 1;
        pendingStr = null;
        continue;
      }

      if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\uFEFF') continue;

      /* 上一个字符是字符串的结束 —— 看这一位是不是冒号，是就说明它是键 */
      if (pendingStr) {
        const wasKey = c === ':';
        if (wasKey && depth === 1) keyAtTop = unquote(buf.slice(pendingStr.start, pendingStr.end));
        pendingStr = null;
        if (wasKey) continue;
        // 不是冒号：它是值，落到下面按普通结构处理
      }

      if (c === '{' || c === '[') {
        if (depth === 0) {
          if (started) {
            // 顶层对象闭合之后又出现新的容器 —— 不是我们的协议了，但不必报错，
            // 保持已拿到的东西（调用方拿到 json 就够了）
            i += 1;
            continue;
          }
          objStart = i;
          started = true;
        }
        /* 只在「第一层的键是 utterance」且值是 `{` 时开始捕获。
         * 值是数组或字符串的写法不符合 schema，不要去捕 —— 捕了也 parse 不出对象。 */
        if (depth === 1 && c === '{' && !utterance && captureStart < 0 && keyAtTop === TARGET_KEY) {
          captureStart = i;
        }
        if (depth === 1 && c === '[' && keyAtTop === 'body') inBody = true;
        if (inBody && depth === 2 && c === '{' && poses.length < 6) poseStart = i;
        depth += 1;
        continue;
      }

      if (c === '}' || c === ']') {
        depth -= 1;
        if (inBody && depth === 2 && c === '}' && poseStart >= 0) {
          try {
            poses.push(JSON.parse(buf.slice(poseStart, i + 1)));
            ev ??= {};
            ev.poses = [...poses];
          } catch { /* 不完整的姿态留给最终校验器处理 */ }
          poseStart = -1;
        }
        if (depth === 1) inBody = false;
        if (depth < 0) {
          fail(`第 ${i} 个字符处括号不配对（多了一个 "${c}"）`);
          return ev;
        }
        if (captureStart >= 0 && depth === 1 && c === '}') {
          const span = buf.slice(captureStart, i + 1);
          try {
            const obj = JSON.parse(span);
            if (obj && typeof obj.text === 'string') {
              utterance = obj;
              stats.utteranceAt = i + 1;
              ev = ev ?? {};
              ev.text = obj.text;
              if (obj.prosody) ev.prosody = obj.prosody;
              if (obj.mind) ev.mind = obj.mind;
              if (Object.hasOwn(obj, 'behavior')) ev.behavior = obj.behavior;
              if (Object.hasOwn(obj, 'reading')) ev.reading = obj.reading;
              if (Object.hasOwn(obj, 'exchange')) ev.exchange = obj.exchange;
              if (Object.hasOwn(obj, 'waitAction')) ev.waitAction = obj.waitAction;
              if (Object.hasOwn(obj, 'motive')) ev.motive = obj.motive;
            }
          } catch (e) {
            fail(`utterance 段不是合法 JSON：${e.message}`);
          }
          captureStart = -1;
        }
        if (depth === 0 && started) {
          try {
            parsed = JSON.parse(buf.slice(objStart, i + 1));
            stats.completeAt = i + 1;
            ev = ev ?? {};
            ev.json = parsed;
          } catch (e) {
            fail(`整体不是合法 JSON：${e.message}`);
          }
        }
        continue;
      }

      /* 逗号之类：无结构意义 */
    }

    return ev;
  }

  return {
    push,
    get text() {
      return buf;
    },
    get utterance() {
      return utterance;
    },
    get json() {
      return parsed;
    },
    get error() {
      return error;
    },
    get stats() {
      return { ...stats };
    },
  };
}
