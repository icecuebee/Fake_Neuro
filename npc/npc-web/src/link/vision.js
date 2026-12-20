// 外部事件只能提示采样。视觉事实必须来自当前可见的场景模型。
export function clearView(entry, rendered) {
  return !!rendered && entry?.seen === true && entry.visibility === 'clear';
}

export function sampleVision({ entry, rendered, recognize, expression }) {
  if (!clearView(entry, rendered)) return null;
  const result = recognize();
  const gesture = result?.reason === 'ok' && result.certainty === 'observed' &&
    result.sequence?.length ? result : null;
  // 只描述模型已经显示的表情，不根据表情猜测玩家动机。
  const faces = [['happy','露出笑容'], ['sad','呈现悲伤表情'], ['angry','皱眉'], ['surprised','露出惊讶表情']];
  const headVisible = entry.visibleBones?.includes('head');
  const face = headVisible && faces.find(([key]) => expression(key) >= 0.55)?.[1];
  return gesture || face ? {gesture, face} : null;
}

export function linkedInput(line, tracking, sample) {
  // 只将原话、允许的模型动作和轮次标记带入场景。实时骨骼优先。
  const {text, actions, ticket, visualTurn} = line;
  const vision = tracking ? sample() : null;
  if (!text.trim() && !vision && (tracking || !actions.length)) return null;
  return {text, actions:tracking ? [] : actions, ticket, vision, visualTurn:!!(visualTurn || ticket)};
}
