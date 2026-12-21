import { Vector3 } from 'three';
import { angleOf, DEFAULTS } from './gate.js';
import { PROPS } from '../play/grasp.js';

const round = x => Math.round(x*100)/100;
const xyz = p => [round(p.x),round(p.y),round(p.z)];

// 只投影白名单中的感知属性。遮挡、背面和未识别物品不产生“空手”的反向证据。
export function readEnvironment({objects,eye,forward,occluded,palmSeen,shoulder,armLength,locateCup=false}) {
  const visible = [];
  for (const o of objects) {
    const {id,type,holder,point}=o;
    if((type==='chair'||type==='table'||type==='planter'||type==='dispenser')&&point){
      const {h,v}=angleOf({eye,forward},point);
      if(Math.abs(h)<=55 && v>=-DEFAULTS.fovHalfVDown && v<=DEFAULTS.fovHalfVUp &&
          point.distanceTo(eye)<=DEFAULTS.maxDist && !occluded(eye,point))
        visible.push(type==='planter'?{id,type,holder,position:xyz(point),possible:['water']}:type==='dispenser'?{id,type,holder,position:xyz(point),possible:['refill']}:type==='table'?{id,type,name:'桌子',holder,position:xyz(point),possible:['support']}:{id,type,name:'椅子',holder,position:xyz(point),occupied:o.occupied,
          possible:o.occupied?[]:['sit'],range:'outside_arm'});
      continue;
    }
    if (!Object.hasOwn(PROPS,type) || !point || !['player','npc','stand','free','peer'].includes(holder)) continue;
    if (holder !== 'npc') {
      const {h,v}=angleOf({eye,forward},point);
      // 听到杯子的位置提示时，可以在余光内定位台座，仍需通过距离、视野和遮挡检查。
      const halfH=(o.inspect||locateCup && type==='cup') && holder==='stand' ? DEFAULTS.fovHalfH : DEFAULTS.fovealHalfH;
      if ((holder==='player' && !palmSeen) || Math.abs(h)>halfH ||
          v < -DEFAULTS.fovHalfVDown || v > DEFAULTS.fovHalfVUp ||
          point.distanceTo(eye)>DEFAULTS.maxDist || occluded(eye,point)) continue;
    }
    const gap=shoulder ? shoulder.distanceTo(point) : null;
    const range=holder==='npc'?'held':gap==null || !armLength?'unknown':
      gap<=armLength?'within_arm':'outside_arm';
    const possible=holder==='peer'?[]:holder==='free'?['track']:holder==='stand'?['pick_up']:holder==='npc'?['give','put_down']:['receive'];
    visible.push({id,type,name:PROPS[type].name,holder,position:xyz(point),range,possible});
  }
  return {objects:visible};
}

// 用动作过程中的实测掌面，避免只看提交时已放下的手。序号只作分段，不编码动作。
export function createSceneReader({rig,playerAvatar,occluder,objects}){
  const eye=new Vector3(),forward=new Vector3(),upper=new Vector3(),shoulder=new Vector3();
  const player=playerAvatar.rig;
  const node=player.vrm.humanoid.getRawBoneNode('rightUpperArm');
  const npcNode=rig.vrm.humanoid.getRawBoneNode('rightUpperArm');
  const samples=new Map();
  const occluded=(a,b)=>occluder.query(a,b);
  function read(entry,measure=false,locateCup=false){
    rig.getHeadGaze(eye,forward);
    const allowed=playerAvatar.visible && entry?.visibility==='clear' && entry.seen &&
      entry.visibleBones?.includes('rightHand');
    const palm=allowed && player.readPalm('right',{span:true});
    const palmSeen=!!palm && palm.point.clone().sub(eye).dot(forward)>0 && !occluded(eye,palm.point);
    const env=readEnvironment({objects:objects(),eye,forward,occluded,palmSeen,locateCup,
      shoulder:npcNode?.getWorldPosition(shoulder),armLength:rig.arms.right?.length});
    if(!measure || !palmSeen || !node || !entry.visibleBones.includes('rightUpperArm')) return env;
    node.getWorldPosition(upper);
    if(occluded(eye,upper))return env;
    const arm=palm.point.clone().sub(upper);
    const toward=eye.clone().sub(upper).setY(0).normalize();
    const length=player.arms.right?.length;
    if(!length || arm.length()<0.01)return env;
    const reach=arm.dot(toward)/length;
    env.hand={point:xyz(palm.point),toward:round(reach),normal:xyz(palm.normal),
      orientation:palm.normal.y>0.55?'up':palm.normal.y< -0.55?'down':'side',
      source:palm.source};
    return env;
  }
  function observe(entry,epoch,t){
    if(!samples.has(epoch)){
      samples.set(epoch,{frames:0,seen:0,peak:null});
      if(samples.size>32)samples.delete(samples.keys().next().value);
    }
    const s=samples.get(epoch);
    s.frames++;
    const snap=read(entry,true);
    if (!snap.hand)return;
    s.seen++;
    if (!s.peak || snap.hand.toward>s.peak.hand.toward)s.peak={...snap,t};
  }
  function capture(gesture,entry,locateCup=false){
    const current=read(entry,false,locateCup);
    if(gesture?.certainty!=='observed' || gesture.sequence?.at(-1)!=='reach_out')return current;
    const segment=gesture.segments.findLast(s=>s.sem==='reach_out' && s.reason==='ok' && !s.ambiguous && !s.limited);
    const s=samples.get(segment?.epoch);
    if(!s?.peak || s.seen<3 || s.seen/s.frames<0.6 || !playerAvatar.visible ||
        !entry?.seen || entry.visibility!=='clear' || !entry.visibleBones?.includes('rightHand'))return current;
    const peak=s.peak;
    const stable=peak.objects.filter(a=>current.objects.some(b=>b.id===a.id && a.holder===b.holder));
    return {objects:stable,hand:{...peak.hand,seen:s.seen,frames:s.frames},at:peak.t};
  }
  // 跨句保留的是看清过的姿态。只要掌面离开、杯子换主或视线中断，就不能沿用旧证据。
  let sustained=null;
  function rememberReach(gesture,world){
    sustained=null;
    const id=world.objects.find(o=>o.type==='cup' && o.holder==='player')?.id;
    if(id && gesture?.sequence?.at(-1)==='reach_out' && gesture.certainty==='observed' &&
        world.hand?.toward>=0.45){
      // 刚刚确认的同一次伸手已经通过可见帧数检查。紧接的对白只需复核当前手掌和持有人。
      sustained={id,gesture,frames:world.hand.seen??0};
    }
  }
  function continuing(entry){
    if(!sustained)return null;
    const live=read(entry,true);
    if(!live.hand || live.hand.toward<0.45 ||
       !live.objects.some(o=>o.id===sustained.id && o.holder==='player')){
      sustained=null;
      return null;
    }
    const {gesture}=sustained;
    const frames=++sustained.frames;
    if(frames<3)return null;
    const segment=gesture.segments.findLast(s=>s.sem==='reach_out');
    return {gesture:{...gesture,sem:'reach_out',sequence:['reach_out'],segments:[segment],
      conf:segment.conf,offsets:[],continuing:true},world:{...live,hand:{...live.hand,seen:frames,frames}}};
  }
  return {observe,capture,rememberReach,continuing,reset(){samples.clear();sustained=null;}};
}
