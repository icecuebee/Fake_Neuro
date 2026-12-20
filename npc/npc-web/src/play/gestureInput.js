// 指令只驱动玩家模型，NPC 读取执行后的关节。epoch 只用于分段，不代表动作类别。
import { createSustainedPose, plateau } from '../interaction/sustainedPose.js';
import { sampleCompiled } from '../compile/compile.js';
import { compilePlayerGesture } from '../compile/playerGesture.js';
export { PLAYER_ACTIONS } from '../compile/playerGesture.js';

/**
 * @param {{seed?: number}} [cfg] 固定 seed 便于复现（默认每次起播随机，模拟"人每次都不一样"）
 */
export function createGestureInput(cfg = {}) {
  /** @type {{token:string, t0:number, dur:number, compiled:object, epoch:number}|null} */
  let cur = null;
  const hold=createSustainedPose();

  /**
   * 第几次起播。每按一次键 +1。
   *
   * 存在的理由：管线有一个 1.8 s 的滚动窗口，它不知道"动作换了"。
   * 你按 1 挥手挥到一半又按 2 点头，窗口里会同时装着两个动作的帧，
   * 于是特征变成"半挥手半点头"，识别结果既不是 wave 也不是 nod
   * —— 表现为"连着按几下之后，第二个动作反而认不出来"。
   * 把这个计数交给 `pipeline.push(..., epoch)`，换动作就清窗。
   *
   * 真输入（MediaPipe / VMC）没有"起播"这件事，不传就行。
   */
  let epoch = 0;

  /**
   * 开始一个动作（打断上一个）。
   *
   * @param {string} token
   * @param {number} now 秒，和门控/管线同一个时钟
   * @returns {{token:string, dur:number, epoch:number}|null} 词表里没有就返回 null
   */
  function play(token, now, style) {
    const seed = cfg.seed ?? Math.floor(Math.random() * 9000) + 1;
    const compiled = compilePlayerGesture(token, seed, style);
    if (!compiled) return null;
    const dur = compiled.gestures[0].dur;
    epoch += 1;
    const sustain=token==='reach_out' && style?.sustain;
    if(!['nod','shake','look_up','look_down','wave_left'].includes(token))hold.clear();
    cur = { token, t0: now, dur, compiled, epoch, tick: 0, sustain, offer:!!style?.offer };
    return { token, dur, epoch };
  }

  /**
   * 取当前时刻的一帧骨骼。没有动作在播时返回 null。
   *
   * 动作结束后返回 null —— 但管线不会立刻当成"没动"：
   * 它自己有一个 `holdSec` 的余量，刚结束的帧还在窗口里。
   *
   * @param {number} now 秒
   */
  // 延续实际展示的伸手姿态，识别器也只采到这条轨迹。保持段不占用播放时钟。
  function poseAt(t){
    const tClip=cur.sustain?Math.min(t,cur.dur*plateau):t;
    const bones=sampleCompiled(cur.compiled,tClip*1000).bones;
    return hold.mix(bones);
  }
  function sample(now) {
    if (!cur) return null;
    const t = now - cur.t0;
    if (t < 0) return null;
    if (t > cur.dur) {
      if(cur.sustain)hold.set(poseAt(cur.dur),{epoch:cur.epoch,offer:cur.offer});
      cur = null;
      return null;
    }
    return {
      token: cur.token,
      bones: poseAt(t),
      t,
      p: cur.dur > 0 ? t / cur.dur : 0,
      /** 同一次起播内不变；换动作才变。管线拿它决定要不要清窗 */
      epoch: cur.epoch,
    };
  }

  // 游戏内动画有连续时间轴，识别按 30 Hz 取样，显示按渲染帧率取样。
  // 长时间卡顿、切到后台时跳过缺失区间，不能把没看到的动作整段补进来。
  function advance(now, emit) {
    if (!cur) return null;
    const elapsed = now - cur.t0;
    cur.tick = Math.max(cur.tick, Math.ceil((elapsed - 0.45) * 30));
    const end = Math.floor(Math.min(elapsed, cur.dur) * 30);
    for (; cur.tick <= end; cur.tick++) {
      const t = cur.tick / 30;
      emit(poseAt(t), cur.t0 + t, cur.epoch);
    }
    return sample(now);
  }

  function stop() {
    cur = null;hold.clear();
  }

  return {
    play,
    sample,
    advance,
    get held(){return hold.current;},
    release(){hold.clear();if(cur?.sustain)cur=null;},
    get epoch() { return epoch; },
    stop,
    get playing() {
      return cur ? { token: cur.token, dur: cur.dur, elapsed: null } : null;
    },
    get token() {
      return cur?.token ?? null;
    },
  };
}
