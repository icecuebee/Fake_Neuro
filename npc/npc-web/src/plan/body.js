// 只接收语义强度。模型不能指定 VRM 节点、角度或表达式。
export const BODY_PARTS = {
  head: ['tilt', 'turn', 'nod'],
  torso: ['lean', 'shift', 'turn'],
  shoulders: ['left', 'right'],
  left: ['lift', 'open', 'fold'],
  right: ['lift', 'open', 'fold'],
};
export const BODY_NAMES = {
  head: '头部姿态', torso: '躯干重心', shoulders: '双肩起落',
  left: '左臂动作', right: '右臂动作',
};
const limit = 6;
const lower = k => k === 'left' || k === 'right' ? 0 : -1;
export const BODY_SCHEMA = {
  type: 'array', maxItems: limit, items: {
    type: 'object', additionalProperties: false, required: ['at'],
    anyOf: Object.keys(BODY_PARTS).map(k => ({ required: [k] })),
    properties: {
      at: { type: 'number', minimum: 0, maximum: 30 },
      accent: { type: 'string', minLength: 1, maxLength: 12 },
      ...Object.fromEntries(Object.entries(BODY_PARTS).map(([k, fields]) => [k, {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: Object.fromEntries(fields.map(f => [f, { type: 'number', minimum: lower(k), maximum: 1 }])),
      }])),
    },
  },
};

const object = x => x && typeof x === 'object' && !Array.isArray(x);
export function validateBody(raw, text, warnings) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    warnings.push('body 只接受姿态数组，已忽略');
    return [];
  }
  if (raw.length > limit) warnings.push('body 仅保留前 ' + limit + ' 个重拍');
  const poses = [];
  raw.slice(0, limit).forEach((row, i) => {
    const path = 'body[' + i + ']';
    if (!object(row) || !Number.isFinite(row.at)) {
      warnings.push(path + ' 缺少有效的 at，已跳过');
      return;
    }
    const pose = { at: Math.min(30, Math.max(0, row.at)) };
    if (pose.at !== row.at) warnings.push(path + '.at 已限制在 0~30 秒');
    if (row.accent != null) {
      const a = typeof row.accent === 'string' ? row.accent.trim() : '';
      if (a && a.length <= 12 && /[\p{L}\p{N}]/u.test(a) && text.includes(a)) pose.accent = a;
      else warnings.push(path + ' 重音不在台词中，使用 at');
    }
    let valid = false;
    for (const [part, data] of Object.entries(row)) {
      if (part === 'at' || part === 'accent') continue;
      if (!Object.hasOwn(BODY_PARTS, part) || !object(data)) {
        warnings.push(path + ' 忽略未知部位或非法姿态');
        continue;
      }
      const clean = {};
      for (const [key, v] of Object.entries(data)) {
        if (!BODY_PARTS[part].includes(key) || !Number.isFinite(v)) {
          warnings.push(path + '.' + part + ' 忽略无效控制量');
          continue;
        }
        clean[key] = Math.max(lower(part), Math.min(1, v));
        if (clean[key] !== v) warnings.push(path + '.' + part + '.' + key + ' 已限幅');
      }
      if (Object.keys(clean).length) {
        pose[part] = clean;
        valid = true;
      }
    }
    if (valid) poses.push(pose);
    else warnings.push(path + ' 没有有效身体部位，已跳过');
  });
  return poses;
}
