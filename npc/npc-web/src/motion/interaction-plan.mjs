export const interactionGuide=[
  '玩家和你各有一具能移动的骨骼。对玩家的新动作请求，用同一 utterance.body 编排，不要只答应。以下对人动作规则优先于上面的自身规则。玩家说“我的”指 player，“你自己的”指 self。没有请求人际动作时不要擅自接触。',
  '对人步骤示例 {"who":"player","target":"shoulder","side":"right","hand":"left","shape":"open","path":[[0,5,0],[0,0,0],[0,5,0]],"repeat":2,"hold":1.1}。path 是相对实时目标的轨迹控制点，单位厘米，按你的右、上、前方向，2至6点，repeat 1至4，hold 是总秒数0.45至3。可以自由设计弧线、停留和往返，不要只复用示例。side 是玩家自身的左右，hand 是你自身的左右，both 两手。可用 shape 和五指编码。',
  '玩家锚点 target 可选 head头顶、forehead、cheek、ear、chin、nose、shoulder、arm、elbow、hand、chest、back、waist、knee、shin、foot。手型 point 指示，open 掌心，fist 拳。脚步动作设置 foot:"left"或"right" 代替 hand，选下肢锚点，脚尖在目标之前停下。双臂环绕用 wrap:true。只走位用 move:true。可选 approach:"front"|"left"|"right"|"back" 表示相对玩家的站位，distance 为站位距离厘米；默认自动算。走位自动完成。先后动作拆成多步，可混合 who:"self" 的自身动作，最多4步。拒绝时给空数组。物品交接用原有机制。'
].join('\n');

// Anchor positions are sampled from the live player, never supplied by the language model.
export function taskSpace(T,{rig,playerAvatar,director}){
  const V=T.Vector3,Q=T.Quaternion,up=new V(0,1,0);
  const clamp=(v,a,b,d)=>Number.isFinite(v)?Math.min(b,Math.max(a,v)):d;
  const aliases={head:'头顶|脑袋|头发|头',forehead:'额头|脑门',cheek:'脸颊|脸蛋|脸',ear:'耳朵|耳',chin:'下巴',nose:'鼻子|鼻',shoulder:'肩膀|肩',arm:'胳膊|手臂',elbow:'手肘|肘',hand:'手掌|手心|手背|手',chest:'胸口|胸前',back:'后背|背部|背',waist:'腰',knee:'膝盖|膝',shin:'小腿|腿',foot:'脚尖|脚'};
  const limbs={shoulder:'UpperArm',arm:'UpperArm',elbow:'LowerArm',hand:'Hand',knee:'LowerLeg',shin:'LowerLeg',foot:'Foot'};
  const side=v=>v==='left'||v==='right'?v:null;
  const pose={open:'11111',point:'01000',fist:'00000',thumb:'10000',peace:'01100'};
  const height={head:.175,forehead:.112,cheek:.029,ear:.053,chin:-.014,nose:.056};
  function parse(data){
    if(!Array.isArray(data))return [];
    const result=[];
    for(const d of data.slice(0,4)){
      if(!d || typeof d!=='object')return [];
      if(d.who!=='player'){
        const self=director.validate([d])[0];
        if(!self||d.who&&d.who!=='self')return [];
        result.push({...self,self:true});continue;
      }
      const foot=side(d.foot),wrap=d.wrap===true,move=d.move===true;
      const target=d.target??(wrap?'back':move?'chest':foot?'shin':null);
      if(typeof target!=='string'||!Object.hasOwn(aliases,target)||d.foot&&!foot)return [];
      if(foot&&(wrap||!['shin','foot','knee'].includes(target)))return [];
      const path=Array.isArray(d.path)?d.path.slice(0,6):[];
      if(path.some(p=>!Array.isArray(p)||p.length!==3||!p.every(Number.isFinite)))return [];
      const shape=typeof d.shape==='string'?d.shape:'open';
      const approach=['left','right','back','front'].includes(d.approach)?d.approach:target==='back'&&!wrap?'back':'front';
      result.push({target,foot,wrap,move,approach,side:side(d.side),hand:wrap||d.hand==='both'?'both':side(d.hand)??(d.side==='right'?'left':'right'),
        fingers:Object.hasOwn(pose,shape)?pose[shape]:/^[01]{5}$/.test(shape)?shape:pose.open,
        gap:wrap?.275:!move&&!foot&&target==='head'?.25:clamp(d.distance,move?30:25,move?150:foot?82:52,move?68:foot?53:target==='head'?25:38)/100,
        hold:clamp(d.hold,.45,3,wrap?2.1:foot?.85:1.16),repeat:Math.round(clamp(d.repeat,1,4,1)),
        path:path.map(p=>new V(...p.map(n=>clamp(n,-18,18,0)/100)))});
    }
    return result;
  }
  function fallback(text){
    const line=String(text||'').replace(/\s/g,'');
    if(/别|不用|不要|不想|不能|停止|放开|松开|不许|没让|刚才|之前|为什么|怎么|假如|如果|说过|杯子/.test(line))return [];
    const out=[];
    for(const part of line.split(/然后|接着|再|[，,；;]/)){
      if(!part)continue;
      const walk=part.match(/(?:走|站|绕|移|跑|去|到|来).{0,6}我(?:的)?(?:身|面)?(后|前|左|右|背后)/);
      if(walk){
        const approach=({前:'front',后:'back',背后:'back',左:'left',右:'right'})[walk[1]];
        out.push({who:'player',move:true,approach});continue;
      }
      if(/抱(?:一抱|抱|一下|下|住)?我|给我(?:个|一个)?(?:拥抱|抱抱)|来(?:个|一个)?拥抱|咱们抱抱|我们抱(?:一下|抱)|^(?:我想要?|我需要|可以|过来)?抱抱[吧嘛呀啊。！!？?]*$/.test(part)){
        out.push({who:'player',wrap:true});continue;
      }
      const own=part.match(/(?:用|伸出)?(左|右|双|两)(?:只)?(手|脚)(?!指头)/);
      const eff=own?.[1]==='左'?'left':own?.[1]==='右'?'right':own?'both':undefined;
      const verb=part.match(/踢|碰|拍|摸|抚|揉|敲|戳|点|指|按|击|搭|伸向|放在|扶|举到/);
      if(!verb||!part.includes('我')||/自己|你的/.test(part)){
        for(const s of director.local(part))out.push({...s,shape:s.fingers,offset:s.offset.map(v=>v*100)});
        continue;
      }
      const object=part.slice(part.lastIndexOf('我')+1);
      const foot=/踢/.test(part)||own?.[2]==='脚';
      const target=foot&&/^(一|两|几|1)?脚[呀啊吧。！!？?]*$/.test(object)?'shin':Object.keys(aliases).find(k=>new RegExp(aliases[k]).test(object))??(foot?'shin':null);
      if(!target)continue;
      const repeat=/两下|二下|2下/.test(part)?2:/三下|3下/.test(part)?3:1;
      const path=/摸|抚|揉/.test(part)?[[-3,0,0],[3,0,0],[-3,0,0]]:
        /拍|敲|点|戳/.test(part)?[[0,5,-3],[0,0,0],[0,5,-3]]:[];
      out.push({who:'player',target,hand:eff,foot:foot?eff??'right':null,repeat,path,hold:foot?.88:.95*repeat,
        side:/左/.test(object)?'left':/右/.test(object)?'right':null,shape:/指|戳/.test(verb[0])?'point':/拳|敲/.test(part)?'fist':'open'});
    }
    return parse(out);
  }
  const player=k=>playerAvatar.vrm.humanoid.getNormalizedBoneNode(k);
  const npc=k=>rig.vrm.humanoid.getNormalizedBoneNode(k);
  const pos=b=>b.getWorldPosition(new V());
  const xyz=(p,r,u,f)=>r.clone().multiplyScalar(p.x).addScaledVector(u,p.y).addScaledVector(f,p.z);
  function trajectory(step,t,r,f){
    if(!step.path.length)return new V();
    if(step.path.length===1)return xyz(step.path[0],r,up,f);
    const d=(t>=1?1:t*step.repeat%1)*(step.path.length-1),i=Math.min(step.path.length-2,Math.floor(d));
    return xyz(step.path[i].clone().lerp(step.path[i+1],T.MathUtils.smoothstep(d-i,0,1)),r,up,f);
  }
  function anchor(step,eff,f){
    const k=step.target,h=step.side??(eff==='left'?'right':'left');
    if(Object.hasOwn(height,k)){
      const head=player('head'),q=head.getWorldQuaternion(new Q());
      const lateral=k==='ear'?.096:k==='cheek'?.069:0;
      return pos(head).add(new V((h==='left'?-1:1)*lateral,height[k],k==='head'?0:-.089).applyQuaternion(q));
    }
    if(limbs[k]){
      const p=pos(player(h+limbs[k]));
      if(k==='arm')p.lerp(pos(player(h+'LowerArm')),.5);
      if(k==='shin')p.lerp(pos(player(h+'Foot')),.46);
      if(k==='shoulder')p.y+=.043;
      return p;
    }
    return pos(player(k==='waist'?'hips':'chest')||player('spine')).addScaledVector(f,-.12);
  }
  // Compare actual skin bones after the VRM update, not the requested IK positions.
  let probes=[],last=null;
  function measure(){
    if(!probes.length)return;
    const errors=probes.map(({key,goal})=>{
      const b=rig.vrm.humanoid.getRawBoneNode(key);
      return b?Math.round(pos(b).distanceTo(goal)*1000):null;
    });
    last={bones:probes.map(x=>x.key),targetErrorMm:errors};
    probes=[];
  }
  function perform(step,t,alpha,front){
    const right=new V(-front.z,0,front.x);
    if(step.move)return;
    if(step.self){
      for(const hand of step.hand==='both'?['left','right']:[step.hand])director.solve(step,hand,alpha);
      return;
    }
    const offset=trajectory(step,t,right,front);
    // A model-specified flourish must leave the hand within the raised arm's workspace.
    if(step.target==='head'){
      offset.x=clamp(offset.x,-.045,.045,0);
      offset.y=clamp(offset.y,0,.025,0);
      offset.z=clamp(offset.z,-.04,.015,0);
    }
    if(step.foot){
      const p=anchor(step,step.foot,front).add(offset).addScaledVector(front,-.21);
      p.y=Math.max(.105,p.y);
      const cycle=(t*step.repeat)%1;
      const swing=T.MathUtils.smoothstep(Math.min(cycle/.45,(1-cycle)/.45),0,1);
      const k=Math.min(alpha*step.repeat*step.repeat,swing);
      director.leg(step.foot,p,front,k);
      if(k>.98)probes.push({key:step.foot+'Foot',goal:p});
      return;
    }
    for(const hand of step.hand==='both'?['left','right']:[step.hand]){
      const sign=hand==='left'?-1:1;
      const p=anchor(step,hand,front).add(offset);
      const top=['head','shoulder'].includes(step.target),point=step.fingers==='01000';
      const high=T.MathUtils.smoothstep(p.y-pos(npc(hand+'UpperArm')).y,.18,.4);
      if(high)director.raise(hand,alpha*high);
      const dir=front.clone().addScaledVector(up,top?-.11+high*.55:.14).normalize();
      const palm=top?up.clone().negate():right.clone().multiplyScalar(-sign);
      p.addScaledVector(dir,point?-.185:-.089);
      if(top)p.y+=.012;
      else p.addScaledVector(front,-.045);
      const shoulder=pos(npc(hand+'UpperArm'));
      if(step.target==='head'){
        const reach=shoulder.distanceTo(pos(npc(hand+'LowerArm')))+pos(npc(hand+'LowerArm')).distanceTo(pos(npc(hand+'Hand')));
        const delta=p.clone().sub(shoulder);
        if(delta.length()>reach+.09)return false;
        p.copy(shoulder).add(delta.clampLength(0,reach-.004));
      }else if(p.distanceTo(shoulder)>.49)return false;
      if(alpha>.98)probes.push({key:hand+'Hand',goal:p});
      director.solve({...step,target:'front',offset:[0,0,0],worldGoal:p,worldDir:dir,worldPalm:palm,worldPole:right.clone().multiplyScalar(sign*.6).sub(up)},hand,alpha);
    }
    return true;
  }
  return {parse,fallback,perform,measure,get last(){return last}};
}
