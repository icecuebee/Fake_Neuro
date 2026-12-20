import { live, liveEpoch, takeSample } from '../link/live.js';
import {playerLegs} from './playerLegs.js';
import { Vector3 } from 'three';
import { createBody } from './body.js';
import { createPlayerAvatar } from './playerAvatar.js';
import { createGestureInput } from './gestureInput.js';
import { createJointReader } from '../perceive/jointReader.js';
import { createPipeline } from '../perceive/pipeline.js';
import { PERCEPTION } from '../perceive/config.js';
import { sampleCompiled } from '../compile/compile.js';
import { compilePlayerGesture, OBSERVED_GESTURES } from '../compile/playerGesture.js';
import { featuresOfBones, prune, PHASES } from '../perceive/pose.js';

export function createPlayerMotion({vrm, scene, npc, tintAmount}) {
  const playerAvatar = createPlayerAvatar(vrm, {scene,lookAtRig:npc,tintAmount});
  const head = new Vector3();
  const currentHeight = () => playerAvatar.rig.getHeadWorld(head).y / PERCEPTION.focusRatio;
  const body = createBody({scene,height:currentHeight(),currentHeight});
  const legs=playerLegs(vrm,body);
  playerAvatar.rig.legs=legs;
  const playerGesture = createGestureInput();
  const observation = calibratePlayer(playerAvatar);
  const pipeline = createPipeline({templates:observation.templates});
  let lastEpoch = null;

  // 显示和发送对白共用 30Hz 采样进度。仅显示帧推进发丝等物理时钟。
  function advance(now, visible, dt, onMeasured) {
    const transform = {pos:body.pos,yaw:body.yaw};
    if (live()) {
      const epoch = liveEpoch();
      playerAvatar.frame({...transform,now,dt:dt ?? 0,gestureBones:{},gestureEpoch:epoch});
      if (takeSample()) {
        playerAvatar.root.updateMatrixWorld(true);
        const measured=playerAvatar.visible ? observation.read() : {};
        pipeline.push(measured,now,epoch,visible);
        onMeasured?.(visible,epoch,now,measured);
      }
      lastEpoch = epoch;
      return {epoch,active:true};
    }
    const frame = playerGesture.advance(now,(bones,time,epoch)=>{
      const measured=observePlayerFrame(playerAvatar,observation,pipeline,{
        ...transform,now:time,dt:0,gestureBones:bones,gestureEpoch:epoch,
      },visible);
      onMeasured?.(visible,epoch,time,measured);
    });
    if (frame) lastEpoch = frame.epoch;
    if (dt !== undefined) {
      const pose=frame??playerGesture.held;
      playerAvatar.frame({...transform,now,dt,gestureBones:pose?.bones ?? {},gestureEpoch:pose?.epoch ?? null});
    }
    // 结束后保留同一序号，让反应状态机可以结算没认出的动作。
    return lastEpoch == null ? null : {epoch:lastEpoch,active:!!frame};
  }
  return {body, playerAvatar, playerGesture, observation, pipeline, advance,
    clearGesture() { lastEpoch=null; }};
}

export function calibratePlayer(avatar) {
  const pos = {x:0,z:0};
  const apply = (bones, now) => avatar.frame({
    now, dt:0, pos, yaw:0, gestureBones:bones, gestureEpoch:1,
  });
  const templates = new Map();
  avatar.reset();
  apply({}, 0);
  const read = createJointReader(avatar.rig);
  try {
    for (const token of OBSERVED_GESTURES) {
      if (token === 'none') continue;
      const action = compilePlayerGesture(token, 101);
      const frames = [];
      avatar.reset();
      for (let i = 0; i < PHASES; i++) {
        const t = action.gestures[0].dur * i / (PHASES - 1);
        apply(sampleCompiled(action, t*1000).bones, t);
        frames.push(read());
      }
      const template = prune(featuresOfBones(frames));
      if (template.size) templates.set(token, template);
    }
  } finally {
    avatar.reset();
    apply({}, 0);
    avatar.vrm.springBoneManager?.reset();
  }
  return { read, templates };
}

// 固定步长采样和显示共用同一具模型。子帧不推进发丝等物理时钟。
// 即使关节没有移动也保留时刻，避免截断动作中回到中立位的片段。
export function observePlayerFrame(avatar, observation, pipeline, pose, visibility) {
  avatar.frame(pose);
  const measured = avatar.visible ? observation.read() : {};
  pipeline.push(measured, pose.now, pose.gestureEpoch, visibility);
  return measured;
}
