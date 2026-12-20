import {orderGuide} from './turn-order.mjs';
import {interactionGuide} from './interaction-plan.mjs';
// Small bounded language shared by the streamed and non-streamed dialogue paths.
export const guide = [
  '扩展 utterance：当你决定用自己的手做具体动作时，在 utterance 内添加 body 数组，最多四步，按顺序做。不需要则省略。不要念出动作代码。',
  '每步 {hand:"left"|"right"|"both",target:"eye"|"brow"|"temple"|"ear"|"cheek"|"nose"|"mouth"|"chin"|"forehead"|"head"|"shoulder"|"chest"|"waist"|"front"|"side"|"up"|"space",side:"left"|"right",shape:"point"|"open"|"fist"|"peace"|"thumb"|"五位01串",hold:秒数,offset:[右,上,前]}。',
  '自由空间动作选 target=space，用 position:[右,上,前] 指定腕部相对该侧肩膀的厘米数，长度约20到42。可选 direction:[右,上,前] 指定手指伸展方向的单位向量，例如右手伸往斜前方 position:[25,5,30],direction:[0.6,0,0.8]。',
  '左右以你自己为准，side 是目标所在侧，默认同手。offset 是相对目标的厘米微调，每轴最多8厘米。手指串按拇食中无小，1伸直。hold 0.35至2秒。以指示为主，脸部保持距离。可组合部位、方向、手型和先后顺序。无物体抓取、无真实接触。不要求就不强加。',
  '例如让你左手指右眼，utterance.body=[{"hand":"left","target":"eye","side":"right","shape":"point"}]。如果拒绝、否定动作、仅讨论动作或涉及递拿物品，则不要输出该字段。'
].join('\n');

export function makeDirector(T,vrm){
  const V=T.Vector3,Q=T.Quaternion;
  const bone=k=>vrm.humanoid.getNormalizedBoneNode(k);
  const pos=b=>b.getWorldPosition(new V()),rot=b=>b.getWorldQuaternion(new Q());
  const shapes={point:'01000',open:'11111',fist:'00000',peace:'01100',thumb:'10000'};
  const names={eye:'眼睛|眼部|眼',brow:'眉毛|眉',temple:'太阳穴',ear:'耳朵|耳',cheek:'脸颊|脸蛋|脸',nose:'鼻尖|鼻子|鼻',mouth:'嘴巴|嘴唇|嘴',chin:'下巴|下颌',forehead:'额头|脑门',head:'头顶|头',shoulder:'肩膀|肩',chest:'胸口|心口|胸前',waist:'腰',front:'前方|前面|正前',side:'旁边|侧面|边',up:'上方|天空|头上|上面'};
  const clamp=(x,a,b,d)=>Number.isFinite(x)?Math.min(b,Math.max(a,x)):d;
  const vector=v=>Array.isArray(v)&&v.length===3&&v.every(x=>Number.isFinite(x)&&Math.abs(x)<=100);
  function validate(data){
    if(!Array.isArray(data))return [];
    return data.slice(0,4).flatMap(x=>{
      if(!x || typeof x.target!=='string' || (x.target==='space'?!vector(x.position):!Object.hasOwn(names,x.target)))return [];
      const hand=x.hand??'right',shape=x.shape??'point';
      if(!['left','right','both'].includes(hand)||typeof shape!=='string'||!(Object.hasOwn(shapes,shape)||/^[01]{5}$/.test(shape)))return [];
      return [{hand,target:x.target,side:['left','right'].includes(x.side)?x.side:null,
        position:x.target==='space'?x.position.map(v=>v/100):null,
        direction:vector(x.direction)&&Math.hypot(...x.direction)>.01?x.direction:null,
        fingers:shapes[shape]??shape,hold:clamp(x.hold,.35,2,1),
        offset:[0,1,2].map(i=>clamp(x.offset?.[i],-8,8,0)/100)}];
    });
  }
  function local(text){
    if(/不要|别指|不用|不许|别做|不能|我的|杯子|为什么|怎么做/.test(text))return [];
    let hand,shape;
    const steps=[];
    const matchTarget=new RegExp('('+Object.values(names).join('|')+')','g');
    for(const part of text.split(/然后|接着|再|[，,。；;]/)){
      const h=part.match(/(左|右|双|两)(?:只)?手/);
      if(h)hand=h[1]==='左'?'left':h[1]==='右'?'right':'both';
      if(/食指/.test(part))shape='point';
      else if(/握拳|拳头/.test(part))shape='fist';
      else if(/张开|摊开|手掌|张手/.test(part))shape='open';
      else if(/剪刀手|比耶|比个?V/i.test(part))shape='peace';
      else if(/大拇指|点赞/.test(part))shape='thumb';
      else if(/指|点一下/.test(part))shape='point';
      if(!shape)continue;
      for(const m of part.matchAll(matchTarget)){
        const target=Object.keys(names).find(k=>names[k].split('|').includes(m[0]));
        const p=part.slice(0,m.index).match(/(左|右)(?:边的?|侧的?)?$/);
        const side=p?(p[1]==='左'?'left':'right'):null;
        steps.push({hand:hand??side??'right',target,side,shape});
      }
    }
    return validate(steps);
  }
  const saved=new Map();
  function restore(){for(const [b,q] of saved)b.quaternion.copy(q);saved.clear()}
  function write(b,q){if(!saved.has(b))saved.set(b,b.quaternion.clone());b.quaternion.copy(q)}
  function world(b,q){write(b,rot(b.parent).invert().multiply(q))}
  const point=(origin,x,y,z,r,u,f)=>origin.clone().addScaledVector(r,x).addScaledVector(u,y).addScaledVector(f,z);
  const cross=(a,b)=>new V().crossVectors(a,b).normalize();
  function basis(x,y){
    const z=cross(x,y);
    return new Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x,cross(z,x),z));
  }
  // Solve the swing leg relative to the planted frame. Save local rotations for the next rig pass.
  function leg(side,goal,front,alpha){
    const thigh=bone(side+'UpperLeg'),shin=bone(side+'LowerLeg'),foot=bone(side+'Foot');
    if(!thigh||!shin||!foot)return;
    const hip=pos(thigh),knee=pos(shin),ankle=pos(foot),footQ=rot(foot);
    const a=hip.distanceTo(knee),b=knee.distanceTo(ankle);
    const lift=Math.sin(Math.PI*alpha)*.16;
    const target=ankle.clone().lerp(goal,alpha);target.y+=lift;
    const v=target.sub(hip),d=clamp(v.length(),Math.abs(a-b)+.05,a+b-.002,a);
    v.normalize();
    const bend=front.clone().addScaledVector(v,-front.dot(v)).normalize();
    const x=(a*a-b*b+d*d)/(2*d);
    const joint=v.clone().multiplyScalar(x).addScaledVector(bend,Math.sqrt(Math.max(0,a*a-x*x)));
    const align=(node,from,to)=>world(node,new Q().setFromUnitVectors(from.normalize(),to.normalize()).multiply(rot(node)));
    align(thigh,knee.sub(hip),joint.clone());
    align(shin,pos(foot).sub(pos(shin)),v.multiplyScalar(d).sub(joint));
    world(foot,footQ);
  }
  function raise(side,alpha){
    const b=bone(side+'Shoulder');
    if(b)write(b,b.quaternion.clone().multiply(new Q().setFromAxisAngle(new V(0,0,1),(side==='right'?1:-1)*alpha*.56)));
  }
  function solve(step,side,alpha){
    const previous=new Set(saved.keys());
    const upper=bone(side+'UpperArm'),lower=bone(side+'LowerArm'),wrist=bone(side+'Hand');
    if(!upper||!lower||!wrist)return;
    const sign=side==='right'?1:-1, s=step.side?(step.side==='right'?1:-1):sign;
    const head=bone('head'),chest=bone('chest')||bone('spine');
    const right=pos(bone('rightUpperArm')).sub(pos(bone('leftUpperArm'))).normalize();
    const up=pos(head).sub(pos(chest)).normalize(),front=cross(right,up).negate();
    const hq=rot(head),r=new V(1,0,0).applyQuaternion(hq),u=new V(0,1,0).applyQuaternion(hq),f=cross(u,r);
    const scale=clamp(pos(head).distanceTo(pos(chest))/.31,.75,1.3,1);
    const face={eye:[.034,.065,.091],brow:[.036,.088,.093],temple:[.094,.075,.05],ear:[.111,.035,0],cheek:[.068,.024,.079],nose:[0,.04,.109],mouth:[0,.01,.102],chin:[0,-.018,.086],forehead:[0,.115,.09],head:[0,.185,0]};
    const body={shoulder:[.13,.17,.075],chest:[0,.07,.105],waist:[.15,-.12,.08],front:[.08,.16,.39],side:[.46,.17,.08],up:[.16,.59,.08]};
    const facial=!!face[step.target],xyz=face[step.target]||body[step.target]||[0,0,0];
    const [x,y,z]=xyz.map((v,i)=>v*scale*(i===0?s:1)+step.offset[i]);
    const target=facial?point(pos(head),x,y,z,r,u,f):point(pos(chest),x,y,z,right,up,front);
    const pointing=step.fingers==='01000';
    let dir=facial?point(new V(),-sign*.49,.68,-.56,r,u,f).normalize():
      point(new V(),step.target==='side'?s:step.target==='front'?0:-sign*.67,step.target==='up'?1:step.target==='waist'?-.6:.65,['side','front','up'].includes(step.target)?.42:-.28,right,up,front).normalize();
    if(step.target==='up')dir=up.clone();
    if(step.target==='shoulder')dir=point(new V(),-sign*.14,.75,.63,right,up,front).normalize();
    if(step.target==='chest')dir=point(new V(),-sign*.93,.21,-.08,right,up,front).normalize();
    if(!pointing)dir=up.clone().addScaledVector(right,sign*.24).normalize();
    if(step.direction)dir=point(new V(),...step.direction,right,up,front).normalize();
    if(step.worldDir)dir.copy(step.worldDir);
    const tip=target.clone().addScaledVector(dir,pointing?-.056:0);
    if(facial){
      const depth=tip.clone().sub(pos(head)).dot(f);
      if(depth<.128*scale)tip.addScaledVector(f,.128*scale-depth);
    }
    const palm=point(new V(),-sign*.85,0,pointing?-.3:1,right,up,front).normalize();
    if(step.worldPalm)palm.copy(step.worldPalm);
    if(Math.abs(palm.dot(dir))>.96)palm.copy(up);
    const handQ=basis(dir.clone().multiplyScalar(sign),palm.negate());
    const distal=bone(side+'IndexDistal');
    const offset=pointing&&distal?pos(distal).sub(pos(wrist)).applyQuaternion(rot(wrist).invert()).add(new V(sign*.016,0,0)):new V(sign*.07,0,0);
    const goal=tip.clone().sub(offset.applyQuaternion(handQ));
    if(step.position){
      const [dx,dy,dz]=step.position;
      goal.copy(point(pos(upper),clamp(dx,-.42,.42,0),clamp(dy,-.42,.42,0),clamp(dz,.08,.44,.1),right,up,front));
    }
    if(step.worldGoal)goal.copy(step.worldGoal);
    const a=pos(upper),l1=a.distanceTo(pos(lower)),l2=pos(lower).distanceTo(pos(wrist));
    const toward=goal.sub(a),d=clamp(toward.length(),Math.abs(l1-l2)+.04,l1+l2-.003,l1);
    toward.normalize();
    const pole=point(new V(),sign*.55,-1,.38,right,up,front);
    if(!facial) pole.addScaledVector(dir,-1.7);
    if(step.worldPole)pole.copy(step.worldPole);
    pole.addScaledVector(toward,-pole.dot(toward));
    if(pole.lengthSq()<1e-6)pole.copy(cross(toward,right));
    pole.normalize();
    const along=(l1*l1-l2*l2+d*d)/(2*d);
    const elbow=toward.clone().multiplyScalar(along).addScaledVector(pole,Math.sqrt(Math.max(0,l1*l1-along*along)));
    const fore=toward.clone().multiplyScalar(d).sub(elbow).normalize();
    const axis=cross(elbow,fore).multiplyScalar(sign);
    world(upper,basis(elbow.normalize().multiplyScalar(sign),axis));
    // Share pronation with the forearm so the wrist primarily flexes.
    const armQ=basis(fore.multiplyScalar(sign),axis);
    const aligned=armQ.clone().premultiply(new Q().setFromUnitVectors(fore,new V(1,0,0).applyQuaternion(handQ)));
    const twist=aligned.invert().multiply(handQ);
    if(twist.w<0)twist.set(-twist.x,-twist.y,-twist.z,-twist.w);
    armQ.multiply(new Q().setFromAxisAngle(new V(1,0,0),clamp(2*Math.atan2(twist.x,twist.w),-1.35,1.35,0)));
    world(lower,armQ);
    const wristQ=armQ.clone().invert().multiply(handQ);
    const angle=wristQ.angleTo(new Q());
    if(angle>1.39)wristQ.slerp(new Q(),1-1.39/angle);
    write(wrist,wristQ);
    for(const [i,name] of ['Thumb','Index','Middle','Ring','Little'].entries()){
      const joints=i?['Proximal','Intermediate','Distal']:['Metacarpal','Proximal','Distal'];
      joints.forEach((j,k)=>{
        const b=bone(side+name+j);if(!b)return;
        const bent=step.fingers[i]==='0';
        const q=i?new Q().setFromAxisAngle(new V(0,0,1),-sign*(bent?[1.12,1.45,.92][k]:.015)):
          new Q().setFromEuler(new T.Euler(0,-sign*(bent?.58:.1),-sign*(bent?.55:.12)));
        write(b,q);
      });
    }
    for(const [b,q] of saved)if(!previous.has(b)) b.quaternion.slerp(q,1-alpha);
    return {target,tip};
  }
  let plan=[],time=0,running=false,armed=false;
  function reset(){plan=[];running=false;time=0;armed=false}
  function prepare(text){reset();plan=local(text||'')}
  function accept(data){if(!armed){const next=validate(data);if(next.length)plan=next}}
  function start(){if(plan.length&&!armed){armed=true;running=true;time=0}}
  function frame(dt,locked){
    if(!running)return;
    if(locked){reset();return}
    time+=dt;
    const step=plan[0],total=.96+step.hold;
    const x=clamp(Math.min(time/.52,(total-time)/.44),0,1,0),alpha=x*x*(3-2*x);
    for(const side of step.hand==='both'?['left','right']:[step.hand])solve(step,side,alpha);
    if(time>=total){plan.shift();time=0;running=!!plan.length}
  }
  return {restore,prepare,accept,start,reset,frame,validate,local,solve,leg,raise,get active(){return running}};
}

// Keep all hooks in the local Vite overlay. Fail loudly on incompatible NPC revisions.
export function wireBody(code,id){
  const patch=(from,to)=>{
    if(!code.includes(from))throw Error('NPC body hook missing: '+from);
    code=code.replace(from,()=>to);
  };
  if(id.endsWith('/src/brain/index.js')){
    patch("role: 'system', content: system }","role: 'system', content: system + "+JSON.stringify('\n'+guide+'\n'+interactionGuide+'\n'+orderGuide)+" + (opts.bodyContext ? '\\n'+opts.bodyContext : '') }");
    patch('onPartial?.({ ...spoken,','onPartial?.({ ...spoken, body:reader.utterance?.body, execution:reader.utterance?.execution,');
    patch('plan: lockUtterance(v.plan, spoken), behavior,\n          raw: content,'.replaceAll('\n',code.includes('\r\n')?'\r\n':'\n'),
      'plan: lockUtterance(v.plan, spoken), behavior, body:parsed?.utterance?.body, execution:parsed?.utterance?.execution, raw: content,');
  }else if(id.endsWith('/src/play/rig.js')){
    patch('function apply(p) {','function apply(p) { vrm.bodyDirector?.restore();');
    patch('    vrm.update(dt);','    if(vrm.embrace?.posing)vrm.embrace.pose();else vrm.bodyDirector?.frame(dt,reach?.active || vrm.bodyLocked);\n    vrm.update(dt); vrm.embrace?.measure();');
  }else if(id.endsWith('/src/main.js')){
    patch('const rig = createRig(vrm,','const directorIK = vrm.bodyDirector = makeDirector(BodyMath,vrm);\n  const rig = createRig(vrm,');
    patch('const myTurn = turns.open();','const myTurn = turns.open(); directorIK.prepare(playerText);');
    patch('utteranceAtMs = p.atMs;','directorIK.accept(p.body); utteranceAtMs = p.atMs;');
    patch('const plan = result.plan;','const plan = result.plan; directorIK.accept(result.body);');
    patch('const speakLine = (text, prosody, early, mind, behavior) => {',
      'const speakLine = (text, prosody, early, mind, behavior) => { if(!tts.enabled || !text || !tts.supported)directorIK.start();');
    patch('lipsync.begin(text, at);','directorIK.start(); lipsync.begin(text, at);');
    patch('const act=acting.frame(dt,conversation,idleSample.bones,playback.expressions,locked);',
      'vrm.bodyLocked=locked; const act=acting.frame(dt,conversation,idleSample.bones,playback.expressions,locked || directorIK.active);');
    code="import * as BodyMath from 'three';\n"+makeDirector.toString()+'\n'+code;
  }
  return code;
}
