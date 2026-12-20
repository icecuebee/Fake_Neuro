// 心态属于说话的角色。只接收可观察的表演意图，不接受任意骨骼命令。
export const MIND_NAMES = Object.freeze({
  calm: '平静', eager: '期待', hesitant: '犹豫', guarded: '戒备',
  caring: '关切', shy: '害羞', firm: '坚定',
  nervous: '紧张', excited: '兴奋', tired: '疲惫',
});
const state = { type: 'string', enum: Object.keys(MIND_NAMES) };
export const MIND_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['state'],
  properties: {
    state, intensity: { type: 'number', minimum: 0, maximum: 1 },
    to: state, pivot: { type: 'string', minLength: 1, maxLength: 12 },
  },
  dependencies: { to: ['pivot'], pivot: ['to'] },
};

const known = key => typeof key === 'string' && Object.hasOwn(MIND_NAMES, key);
export function validateMind(raw, text, warnings = []) {
  if (raw == null || !text) return null;
  if (!known(raw.state)) {
    warnings.push('utterance.mind 心态无效，沿用原动作');
    return null;
  }
  const n = raw.intensity ?? 0.75;
  const intensity = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.75;
  if (n !== intensity) warnings.push('mind.intensity 已归入 0~1');
  const mind = { state: raw.state, intensity };
  if (raw.to != null || raw.pivot != null) {
    const pivot = typeof raw.pivot === 'string' ? raw.pivot.trim() : '';
    if (known(raw.to) && raw.to !== raw.state && pivot.length <= 12 &&
        /[\p{L}\p{N}]/u.test(pivot) && text.includes(pivot)) {
      Object.assign(mind, { to: raw.to, pivot });
    } else warnings.push('心态转折无效或词不在台词中，保留起始心态');
  }
  return mind;
}

// 离线对话没有模型负责心理决策。用已有的表达意图和情绪做保守映射。
export function offlineMind(emotion, intensity, intent) {
  const mood = { happy: 'eager', amused: 'excited', surprised: 'eager', shy: 'shy',
    thinking: 'hesitant', confused: 'hesitant', worried: 'caring', sad: 'caring',
    skeptical: 'guarded', angry: 'firm', tired: 'tired' };
  const state = /接话|顾虑|缓一缓|空间|安慰|确认/.test(intent) ? 'caring'
    : /拒绝|婉拒|不同意/.test(intent) ? 'firm' : mood[emotion] ?? 'calm';
  return { state, intensity };
}
