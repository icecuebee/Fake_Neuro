import { sampleCompiled } from '../compile/compile.js';
import { compilePlayerGesture } from '../compile/playerGesture.js';

// 双方共用同一条伸手曲线。到达稳定段后保留上肢，腾出时间轴给后续对白。
export const plateau=0.54;
export function createSustainedPose(){
  let pose=null;
  function set(bones,meta={}){
    pose={...meta,bones};
  }
  function extend(){
    const clip=compilePlayerGesture('reach_out',101);
    const bones=sampleCompiled(clip,clip.gestures[0].dur*plateau*1000).bones;
    // 躯干仍可呼吸与跟随语气，右臂优先于同侧对白手势。
    set(Object.fromEntries(Object.entries(bones).filter(([key])=>key.startsWith('right'))));
  }
  function mix(bones,amount=1){
    if(!pose || amount<=0)return bones;
    if(amount>=1)return {...bones,...pose.bones};
    const result={...bones};
    for(const [bone,curves] of Object.entries(pose.bones)){
      result[bone]=[...(bones[bone]??[]).map(c=>({...c,w:(c.w??1)*(1-amount)})),
        ...curves.map(c=>({...c,w:(c.w??1)*amount}))];
    }
    return result;
  }
  return {set,extend,mix,clear(){pose=null;},get current(){return pose;}};
}
