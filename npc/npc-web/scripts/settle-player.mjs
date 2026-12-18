// 仅用于感知模块的固定站位测试。真实玩家操作由 spatial-ui 从出生点验收。
export function settlePlayer(page, x, z, expectSeen, checkAvatar = false) {
  return page.evaluate(async ({ x, z, expectSeen, checkAvatar }) => {
    const n = window.__npc;
    n.body.teleport(x, z);
    const start = performance.now();
    let previous = n.perception;
    let key, stable = 0;
    // 感知为 12.5 Hz。画面刷新更快时，不能重复计算同一份旧观测。
    while (performance.now() - start < 14000) {
      await new Promise(requestAnimationFrame);
      if (previous === n.perception) continue;
      previous = n.perception;
      const e = previous?.entities?.find(q => q.id === 'player_1');
      if (!e) continue;
      const current = [e.visibility, e.seen].join('|');
      stable = key === current ? stable + 1 : 0;
      key = current;
      if (stable < 3 || (expectSeen != null && e.seen !== expectSeen)) continue;
      const result = {
        visibility: e.visibility, seen: e.seen, h: e.angle?.h ?? null,
        distance: e.distance ?? null, ms: Math.round(performance.now() - start),
      };
      if (checkAvatar) {
        const pos = n.playerAvatar.root.position;
        if (Math.abs(pos.x - x) >= 0.02 || Math.abs(pos.z - z) >= 0.02) continue;
        result.px = pos.x;
        result.pz = pos.z;
        result.yawDeg = +(n.playerAvatar.faceYaw * 180 / Math.PI).toFixed(1);
      }
      return result;
    }
    throw new Error('等待玩家站位与视野稳定超时 ' + [x, z, expectSeen].join(', '));
  }, { x, z, expectSeen, checkAvatar });
}
