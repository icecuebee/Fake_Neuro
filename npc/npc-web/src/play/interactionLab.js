import { createMotionPort } from './motionPort.js';
import { Vector3 } from 'three';
import { bindReachLab } from './reachLab.js';
import { createTrackingLab } from './trackingLab.js';
import { createExchangeLab } from './exchangeLab.js';

// 伸手、追踪、交接共享同一具 NPC。只有正在执行的试演能推进手臂和站姿。
export function createInteractionLab({ stage, rig, body, playerAvatar, occluder, occupied, playerBusy }) {
  const stance = rig.stance;
  const playerStance = playerAvatar.rig.stance;
  const eye = new Vector3(), from = new Vector3(), to = new Vector3();
  function visiblePalm(entry, side, options) {
    if (!playerAvatar.visible || !entry?.seen || !entry.visibleBones?.includes(side+'Hand')) return null;
    const hand = playerAvatar.rig.readPalm(side, options);
    if (!hand) return null;
    rig.getHeadWorld(eye);
    if (hand.point.clone().sub(eye).dot(rig.frame.forward)<=0 || occluder.query(eye,hand.point)) return null;
    return hand.point;
  }

  // 可以从过近的位置退开，不能继续靠近玩家或补步穿墙。
  function blockedAt(height) {
    const distance = p => Math.hypot(p.x-body.pos.x,p.z-body.pos.z);
    return (p,old) => (distance(p)<0.49 && distance(p)<distance(old)) ||
      occluder.query(from.set(0,height,0),to.set(p.x,height,p.z));
  }

  const shared = {stage,rig,stance,visiblePalm};
  const exchange = createExchangeLab({
    ...shared, playerAvatar, playerStance, body, blocked:blockedAt(0.72),
    occupied: () => occupied() || tracking.active || playerBusy(),
  });
  const tracking = createTrackingLab({
    ...shared, blocked:blockedAt(0.65), occupied: () => occupied() || exchange.active,
  });
  const port=createMotionPort({rig,exchange,tracking,occupied});
  const current = () => exchange.active ? exchange : tracking.active ? tracking : null;
  const drawReach = bindReachLab({scene:stage.scene,reach:rig.reach,occupied:()=>occupied() || port.motion.active || !!current()});

  return {
    exchange, tracking, motion:port.motion,
    seesPalm: entry => !!visiblePalm(entry,'right',{span:true}),
    get active() { return !!current() || rig.reach.active; },
    stop() { port.interrupt();current()?.stop(true); },
    draw() { drawReach(stage.camera); },
    // 一次更新只允许一次骨骼回写，随后才检查实际接触和物品归属。
    apply(pose, entry) {
      if(port.motion.active && occupied())port.interrupt();
      const task = current();
      const free=!task && rig.reach.active ? rig.reach.state : null;
      const target = free && !free.tracking && free.phase!=='return' && free.style!=='fixed'
        ? free.target : task?.before(pose.dt,entry);
      if (target) {
        pose.gaze = 'player';
        pose.gazeTarget = target;
        pose.headWant = 1;
      }
      rig.apply(pose);
      task?.after(pose.dt);
      port.update(pose.dt);
    },
  };
}
