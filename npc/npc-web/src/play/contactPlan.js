import { MathUtils } from 'three';
import { wristOffset } from './grasp.js';

// 面对面站立时玩家绕 Y 轴转半周。所有尺寸来自双方各自的肩、腕与指根。
export function planContact(actors, contacts, mode, giver) {
  const names = ['npc','player'];
  const sides = names.map(who => {
    const arms = contacts[who].map(c => actors[who].arms[c.side]);
    return {who, height: Math.min(...arms.map(a=>a.shoulder.y)), arm: Math.min(...arms.map(a=>a.length))};
  });
  const low = Math.min(...sides.map(s=>s.height));
  const drop = {}, depth = {};
  const five = mode === 'five', shake = mode === 'shake';
  const height = low + (five ? 0.125 : shake ? -0.055 : -0.025);
  for (const s of sides) {
    const {who,arm} = s;
    const dir = who === 'npc' ? 1 : -1;
    // 给低位抓取与握手上下摆动留余量。相近身高不需要屈膝。
    drop[who] = MathUtils.clamp(s.height-low-0.30*arm,0,0.31*s.height);
    const shoulderY = s.height-drop[who];
    depth[who] = Math.min(0.465,...contacts[who].map(c=>{
      const a = actors[who].arms[c.side];
      const wrist = wristOffset(c,a.palm);
      const dx = wrist.x - dir*a.shoulder.x;
      const dy = Math.abs(height+wrist.y-shoulderY)+(shake?0.037:0);
      const along = dir*wrist.z-a.shoulder.z;
      return Math.sqrt(Math.max(0,(0.91*a.length)**2-dx*dx-dy*dy))-along;
    }));
  }
  // 让双手交汇点偏向短臂一侧，同时给物体的递出与收回保留行程。
  const factor = Math.min(1,0.81/(depth.npc+depth.player));
  for (const who of names) depth[who]*=factor;
  const distance = depth.npc+depth.player;
  if (Math.min(depth.npc,depth.player)<0.17 || distance<0.38) return null;
  const taker = giver==='npc'?'player':'npc';
  const inset = who=>{
    const box = contacts[who].length===2;
    // 盒子的抓点靠近身体一侧，长手掌不能把腕骨折回到肩关节附近。
    return box ? Math.min(depth[who]-0.038,0.36) : Math.min(0.305,depth[who]*0.76);
  };
  const ownZ = who=>who==='npc'?inset(who):distance-inset(who);
  const lift = Math.min(0.11,0.25*sides.find(s=>s.who===giver).arm);
  return {drop, distance, z:depth.npc, height, sourceY:height-lift, sourceZ:ownZ(giver), pullZ:ownZ(taker)};
}
