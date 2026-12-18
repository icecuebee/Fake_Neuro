import { Vector3 } from 'three';

// 对限速后的每段位移分摊加速、减速。对速度使用有限时间窗，改向时保留前段
// 尚未走完的位移。权重非负，静止目标无过冲，窗口结束后能精确回到落点。
export function createTravel(seconds) {
  const command = new Vector3(), segments = [];
  const delta = new Vector3();

  // 剩余比例 1-smoothstep(t) 的积分。按真实时长积分，兼容非等长的最后一步。
  function remaining(t) {
    const u = Math.min(1, Math.max(0, t / seconds));
    return seconds * u * (1 - u*u*(1 - 0.5*u));
  }

  function reset(position) {
    segments.length = 0;
    if (position) command.copy(position);
    else command.setScalar(0);
  }

  function advance(position, goal, dt, speed = Infinity) {
    if (!(dt > 0)) return false;
    delta.subVectors(goal, command);
    const distance = delta.length();
    if (distance > 0) {
      const span = speed === Infinity ? dt : Math.min(dt, distance / speed);
      const travel = Math.min(distance, speed * dt);
      delta.multiplyScalar(travel / distance);
      if (travel === distance) command.copy(goal);
      else command.add(delta);
      segments.push({ step:delta.clone(), span, age:0 });
    }
    position.copy(command);
    for (const s of segments) {
      s.age += dt;
      const pending = (remaining(s.age) - remaining(s.age-s.span)) / s.span;
      position.addScaledVector(s.step, -pending);
    }
    while (segments.length && segments[0].age-segments[0].span >= seconds) segments.shift();
    return !segments.length && command.equals(goal);
  }

  return { advance, reset };
}
