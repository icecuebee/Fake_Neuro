import { roomMotion } from './motion/room-motion.mjs';
import { makeEmbrace } from './motion/npc-embrace.mjs';
import { playerClosing, runSequence } from './motion/turn-order.mjs';
import { makeDirector } from './motion/body-director.mjs';
import { performanceLayer } from './motion/npc-performance.mjs';
import { connectPose, live, liveEpoch } from './link/live.js';
import { clearView, sampleVision } from './link/vision.js';
import * as BodyMath from 'three';
import {compilePlayerGesture as compileAct} from './compile/playerGesture.js';
import {sampleCompiled as sampleAct} from './compile/compile.js';
import {createRoom} from './interaction/room.js';
import { neuralVoice } from './play/neuralVoice.js';
/**
 * 主入口：把舞台 / 角色 / 编译器 / 播放器 / 大脑 / 语音 串成一条回路
 *
 * 数据流（这就是那个「六层架构」的最小可运行版本）：
 *
 *   玩家输入
 *     → 大脑（mock 或 LLM）           产出「计划 JSON」
 *     → 校验器                         归一化 + 报错（不合法就修复重试）
 *     → 编译器                         语义 token → 骨骼角度 / 表情 / 口型
 *     → 播放器                         按时间轴取样
 *     → 控制层（rig）                  三层叠加 + 写骨骼 + 写表情 + 看人
 *     → three-vrm 渲染
 *
 * 感知层（L1）现在是**真的进入行为了**：
 *   gate 每 12.5 Hz 算一遍"她看见谁"，
 *   → 可视化（小地图 + 面板）
 *   → **S1b**：门控给出的方位拆成 颈 25° + 头 20°，她会转头
 *   → **S1c**：看得见才转（`play/attention.js`）。看不见就把头放回正前方
 *   → **S2**：看得见才把骨骼帧交给识别器（`perceive/pipeline.js`）
 *   → **S2.5**：看清动作后无声回应（`brain/reflex.js` + `play/reaction.js`）
 *   → **S3**：最近 3 轮 + last_seen 进工作记忆（`brain/memory.js`），
 *      重新看见时用回想说出来（`brain/recall.js` + `play/recallTrigger.js`）
 * 还没做的：世界模型（L2）、测试协议（S4）。
 * 现在这一版要回答的问题多了一个：
 *   ③ 她的反应是否**依赖她看见了什么**（而不是无条件回应）
 *   ④ 她是否**记得**刚才看见了什么，以及记不清时会不会老实说不确定
 *
 * 细节见 `WorkBuddyVersion/07-MVP剩余步骤.md`。
 */

import './style.css';
import * as THREE from 'three';
import persona from '../prompts/persona.json';
import { FEW_SHOT } from './brain/prompt.js';

import { createStage, createPartition } from './stage.js';
import { createUI, localProfile } from './ui.js';
import { loadVRM, readMeta, inspect } from './avatar/load.js';
import { createRig } from './play/rig.js';
import {createConversationMotion} from './play/conversationMotion.js';
import { createIdle } from './play/idle.js';
import { createPlayer } from './play/player.js';
import { connectPlayer } from './link/panel.js';
import { createRoleplayPlayer, parseRoleplay } from './play/roleplay.js';
import { assessHand, resolveHand } from './brain/handIntent.js';
import { createSceneReader } from './perceive/environment.js';
import { RELATIONS, MOTIVES, describeBoundary } from './brain/cupAgency.js';
import { createNpcApproach } from './interaction/npcApproach.js';
import { createNpcWait } from './interaction/npcWait.js';
import { waitSignal } from './brain/waiting.js';
import { reliableGesture } from './brain/interpret.js';
import { createPlayerCup } from './interaction/playerCup.js';
import { createCupControl } from './interaction/cupControl.js';
import { createInitiative } from './interaction/initiative.js';
import { initiativePlan } from './brain/initiative.js';
import { createIntentScene } from './interaction/intentScene.js';
import { createPlayerMotion } from './play/playerMotion.js';
import { createAttention } from './play/attention.js';
import { PLAYER_ACTIONS } from './play/gestureInput.js';
import { createReaction } from './play/reaction.js';
import { createProximity } from './play/proximity.js';
import { reactionPlan, describeReflex } from './brain/reflex.js';
import { createRecallTrigger } from './play/recallTrigger.js';
import { recallPlan } from './brain/recall.js';
import { createMemory } from './brain/memory.js';
import { createTTS } from './play/tts.js';
import { createLipsync } from './play/lipsync.js';
import { createFillerChain } from './play/filler.js';
import { cutLine } from './brain/selfState.js';
import { createInterrupt } from './play/interrupt.js';
import { createTurns } from './play/turns.js';
import { createArbiter } from './play/arbiter.js';
import { createControlLatency } from './play/controlLatency.js';
import { createBrain } from './brain/index.js';
import { validatePlan } from './plan/validate.js';
import { createBehaviorPlayer } from './interaction/behaviorPlayer.js';
import { createLeadIn } from './play/leadIn.js';
import { createDirector, silentResponse } from './play/director.js';
import { createInteractionLab } from './play/interactionLab.js';
import { bindRehearsal } from './play/rehearsal.js';
import { compilePlan, describeCompiled } from './compile/compile.js';
import { extStatus as visemeExtStatus } from './compile/visemeExt.js';
import { createRecorder } from './log/recorder.js';

import { createGate } from './perceive/gate.js';
import { PERCEPTION, GATE_PERIOD } from './perceive/config.js';
import { presenceOf, describePresence } from './perceive/presence.js';
import { createMinimap } from './perceive/minimap.js';
import { createFovFan } from './perceive/fovFan.js';
import { createTurnWindow, TURN_WINDOW } from './perceive/turnWindow.js';
import { OBSERVED_GESTURES } from './compile/playerGesture.js';
import { createOccluder } from './perceive/occluder.js';

// 开发预览用 ?pair=GR，首位是 NPC，次位是玩家。生产构建仍用默认角色。
const pair = import.meta.env.DEV && new URLSearchParams(location.search).get('pair');
const samples = pair && /^[AGHER]{2}$/.test(pair) ? pair : null;
const AVATAR_URL = samples ? '/__sample/'+samples[0]+'.vrm' : '/avatar.vrm';

async function main() {
  const demo = import.meta.env.MODE === 'npc-demo';
  const joint = import.meta.env.DEV && import.meta.env.MODE === 'npc-joint';
  const linked = import.meta.env.DEV && (joint || demo || import.meta.env.MODE === 'npc-link');
  if (joint) connectPose();
  const ui = createUI(linked ? null : await localProfile(), linked, joint);
  const stage = createStage(document.getElementById('view'));

  ui.boot('正在加载 VRM', samples ? `NPC ${samples[0]} · 玩家 ${samples[1]}` : '正在加载两具角色…');

  let vrm;
  let playerVrm;
  try {
    // 两具独立实例，分别解析，即使两人使用同一模型。
    // 不能 clone(vrm.scene)：three-vrm 的 VRM 持有归一化骨骼节点的引用，
    // clone 出来的树仍指回原模型的骨头，给"玩家"写手臂会动到"她"身上。
    // 详见 play/playerAvatar.js 顶部。
    [vrm, playerVrm] = await Promise.all([
      loadVRM(joint && !samples ? '/npc-preview.vrm' : AVATAR_URL, (msg) => ui.boot('正在加载 VRM', msg)),
      samples ? loadVRM('/__sample/'+samples[1]+'.vrm') : loadVRM(joint ? '/player-preview.vrm' : AVATAR_URL),
    ]);
  } catch (e) {
    console.error(e);
    ui.bootError(
      '模型加载失败',
      `${e.message}\n\n排查顺序：\n` +
        `1. public/avatar.vrm 是否存在（约 17MB）\n` +
        `2. 浏览器控制台有没有 404 / CORS\n` +
        `3. 这个文件是不是真的 VRM（不是改名的 glb）`,
    );
    return;
  }

  stage.scene.add(vrm.scene);
  stage.frameAvatar(vrm);
  // 场上有一个"别人"了，人像景别装不下两个人 → 默认用远景
  stage.focus('wide');

  const meta = readMeta(vrm);
  const info = inspect(vrm);
  const align = vrm.scene.userData.__align ?? { rotatedDeg: 0, source: '?', before: [] };

  /* ── 控制层 ── */
  const directorIK = vrm.bodyDirector = makeDirector(BodyMath,vrm);
  const rig = createRig(vrm, { scene: stage.scene, reach: true });

  ui.boot(
    '正在建立骨骼坐标系',
    `朝向探测来源：${rig.frame.source}\n` +
      `前方向量：(${rig.frame.forward.toArray().map((v) => v.toFixed(2)).join(', ')})` +
      (Math.abs(align.rotatedDeg) > 0.5 ? `\n已绕 Y 旋转 ${align.rotatedDeg.toFixed(1)}° 对齐到 +Z` : '\n朝向已在 +Z，无需旋转') +
      '\n' +
      (rig.frame.missing.length
        ? `缺少的骨骼：${rig.frame.missing.join(', ')}\n（相关动作会被跳过，不影响其它）`
        : '需要的骨骼全部就位'),
  );

  /* ── 感知：一道闸 + 一具身体 + 一层可视化 ── */
  const motion = createPlayerMotion({vrm:playerVrm, scene:stage.scene, npc:rig, tintAmount:joint ? 0 : undefined});
  const { body, playerAvatar, playerGesture, observation, pipeline } = motion;
  // 可遮挡的实体：只有环境，**绝不放两具 vrm.scene**（自己挡自己 = 永远看不见）
  const occluder = createOccluder();
  // 视野：顶视小地图（和 gate 读同一份 PERCEPTION，画的和判的不会走偏）
  const minimap = createMinimap(ui.el.minimap, PERCEPTION);
  // 同一组角度的地贴版本：±90 能看见、±30 能看清，直接铺在她脚下
  const fovFan = createFovFan(stage.scene, PERCEPTION);
  // 遮挡演示用的隔断，默认隐藏
  const partition = createPartition(stage.scene);

  const gate = createGate({ ...PERCEPTION, occluder: (from, to) => occluder.query(from, to) });

  /**
   * 注意的意愿（S1c）：把 12.5 Hz 的「看见/看不见」抹成每帧连续的 0..1。
   *
   * 关了它（`setAttentionGate(false)`）就退回 S1b：无条件跟踪玩家，
   * 你绕到背后她照样偏 45°。**这个反证比正向演示更能说服人** ——
   * 开与关的差别就是"有感知"和"只有几何"的差别。
   */
  const attention = createAttention();
  let attentionGateOn = true;

  document.getElementById('gesture-keys').textContent = PLAYER_ACTIONS.map(a => a.key + ' ' + a.label).join(' · ');

  /**
   * S3.5：一句话的起止 = 动作的理解范围。
   *
   * turnWindow 只算边界；区间帧由 pipeline 的 history 提供（不会被
   * 1.8 s 实时窗口和 epoch 冲掉）。提交时**额外结算一次**，实时识别
   * 那一条链一行没改 —— S2.5 反射、S3 记忆、所有旧断言继续依赖它。
   *
   * 没有输入过程（__npc.send / 脚本直接调）时 end() 返回 null，
   * 本轮完全不做融合：这是旧脚本行为逐字不变的关键。
   */
  const turnWindow = createTurnWindow();
  let fusionOn = true;
  /** 最近一次的窗口与区间结论，面板 / 日志 / 端到端断言读它们 */
  let lastTurnWindow = null;
  let lastGestureContext = null;
  /**
   * 最近一回合喂进 prompt 的「当下的方位」（perceive/presence.js）。
   * 和 lastGestureContext 并列：一个管"你做了什么"，一个管"你在哪"。
   */
  let lastPresence = null;

  /** 最近一帧的识别结论（含"谁拒绝的"），面板和 __npc 都读它 */
  let recognition = null, waitEpoch=null;
  /** 控制延迟：识别到的语义 + 那一刻的输入时钟（秒）。见 play/controlLatency.js */
  let semAtFor = null;
  let semAt = null;
  /**
   * 最近一次**真的认出动作**的结果。
   *
   * 为什么必须单独留一份：`recognition` 是每帧覆写的瞬态量，动作播完
   * `holdSec`（0.35 s）之后立刻回落成 `none`。于是「按了 1 → 抬头看面板」
   * 这个正常的动作顺序，看到的永远是「看了，你站着没动」——
   * 她其实认出来了，只是那句结论只活了不到一秒。
   *
   * 这不是"显示问题"那么简单：`none` 和「刚才有人挥手」是两件事，
   * 后者在 S3 里要写进记忆。把它扔掉，大脑就永远只能看见"此刻"。
   */
  let lastHit = null;

  // 手势和位置反应只驱动身体，不抢占对话。
  const reaction = createReaction();
  const proximity = createProximity();
  let reactionOn = true;
  /** 最近一次反射，面板和 __npc 读它 */
  let lastReaction = null;
  /**
   * S3 工作记忆：**整个进程只有这一份**。
   *
   * 注入给 createBrain（对话轮次 + prompt 上下文），主循环每帧往里写
   * 感知观测，回想触发器从里面取 pendingRecall。三处共用同一个实例，
   * 不会出现「prompt 里的她」和「画面里的她」记性不一样。
   * 时钟用 performance.now()/1000 —— 和管线 / gestureInput 同一个输入时钟。
   */
  const recallTrigger = createRecallTrigger();
  let recallOn = false;
  /** 最近一次回想，面板和 __npc 读它 */
  let lastRecall = null;

  // 复用一个 Vector3 取眼睛世界坐标；喂给 gate 的仍是纯 {x,y,z} 拷贝
  const eyeVec = new THREE.Vector3();
  /** 头颈转过之后的视线朝向（"视野跟着头走"的载体） */
  const gazeFwd = new THREE.Vector3();
  /** 地面扇形专用的一对，别和门控那对共用（同一帧里两个用途） */
  const fanEye = new THREE.Vector3();
  const fanFwd = new THREE.Vector3();
  const selfRef = { eye: { x: 0, y: 0, z: 0 }, forward: { x: 0, y: 0, z: 1 } };

  /** 最近一帧感知结果（面板和控制台都读它） */
  let perception = null;
  /** 事件滚动条：门控只在边沿触发，攒起来给面板看，不然后一帧就看不见了 */
  const recentEvents = [];

  /**
   * 「上次认出」的时间差。面板要显示"3.2 秒前"，
   * 这个数必须在读面板的那一刻算 —— 存进 lastHit 就成了写入时刻的快照，
   * 面板停着不动时会一直是 0.0s。
   */
  function lastHitAgo() {
    if (!lastHit) return null;
    return { ...lastHit, ageSec: Math.max(0, performance.now() / 1000 - lastHit.at) };
  }

  /** 「上次反应」的时间差，同样要在读面板那一刻才算 */
  function reactionAgo() {
    if (!lastReaction) return null;
    return { ...lastReaction, ageSec: Math.max(0, performance.now() / 1000 - lastReaction.at) };
  }

  /** 「上次回想」同理：存进对象就成了写入时刻的快照，面板会一直显示 0.0s */
  function recallAgo() {
    if (!lastRecall) return null;
    return { ...lastRecall, ageSec: Math.max(0, performance.now() / 1000 - lastRecall.at) };
  }

  /** 传给面板的附加信息（所有调用点用同一份，别各写一遍） */
  function s2Extra() {
    return {
      recognition,
      lastHit: lastHitAgo(),
      lastReaction: reactionAgo(),
      lastRecall: recallAgo(),
      gesture: playerGesture.token,
      // S3：面板要能回答「她记得什么、上次看见是几秒前、把握多少」
      memory: memory.snapshot(memory.now()),
      // 面板要能回答「按 W 会往哪走」：朝向 + 前方向量，和 body 同源
      heading: {
        deg: body.yaw * 180 / Math.PI,
        forward: body.forward,
      },
      // S3.5：她这一轮是拿哪一段时间、哪一份动作结论在理解这句话
      fusion: {
        on: fusionOn,
        window: lastTurnWindow,
        gesture: lastGestureContext,
      },
    };
  }

  function applyViz(v) {
    minimap.setVisible(v.fov);
    fovFan.setVisible(v.fovGround !== false);
    // 玩家人形是"长什么样"，不是调试图层：默认常驻，按 P 也不会收起。
    playerAvatar.setVisible(v.human !== false);
    body.setVisible(!!v.proxy);
    partition.setVisible(v.wall);
    // 遮挡墙进/出 collider 数组 —— 对 scene 递归求交会把地面当成墙
    if (v.wall) occluder.add(partition.mesh);
    else occluder.remove(partition.mesh);
  }
  applyViz({ fov: false, fovGround: false, human: true, proxy: false, wall: false });

  /* ── 其余组件 ── */
  const idle = createIdle();
  const beats=createConversationMotion(); const acting=performanceLayer(compileAct,sampleAct);
  /**
   * idle 开关（呼吸 / 眨眼 / 视线微跳）。
   *
   * 默认开。关掉只用于**做刺激材料**：S4 的 T2 要求两版之间唯一的差别是
   * timeline，但 idle 的相位是随绝对时钟走的，两次录制必然一个在眨眼、
   * 一个没眨。那不是态度差异，是噪声 —— 而且它会让被试抓住"眼睛闭着"这种
   * 与问题无关的线索。
   */
  let idleOn = true;
  const ZERO_SACCADE = new THREE.Vector3();
  const player = createPlayer(rig);
  const recorder = createRecorder();

  /* ── 身体仲裁 + 控制延迟 ──
   *
   * 之前"谁现在能动她"是靠调用顺序维持的（先跑 reaction，有决策就清掉
   * 回想）。两条路时够用，加第三条就会静默重叠。规则提出来之后：
   *   对话 > 反射 > 回想，同一来源重入算续锁，锁按时过期（见 play/arbiter.js）。
   *
   * 延迟指标只对 reflex 有意义（≤500 ms 才算"当场"），对话那 2 s 是模型
   * 决定的，不该混进同一个平均里（见 play/controlLatency.js）。
   */
  const arbiter = createArbiter();
  const controlLatency = createControlLatency();
  /** S3：先于 brain 创建，注入进去（见上方 recallTrigger 处的说明） */
  const memory = createMemory({ clock: () => performance.now() / 1000 });

  const tts = neuralVoice(createTTS({ enabled: ui.settings.tts !== false }), linked && !demo && parent !== window); acting.bind(tts);
  /* 口型跟随：由 TTS 的逐词边界驱动（见 play/lipsync.js）。
   * 旧做法是把音节铺在**估算时长**上 —— 实测 SAPI 说一句话比估算长 30%+，
   * 结果是"声音还在响，嘴已经闭上了"。 */
  const lipsync = createLipsync({ seed: 7 });
  // P4：Chrome 第一次 speak 才加载语音引擎，先无声叫醒它（见 play/tts.js 的 warmup）
  if(linked)window.addEventListener('pointerdown',()=>tts.warmup(),{once:true});
  else setTimeout(() => tts.warmup(), 700);

  const brain = createBrain({
    persona,
    memory,
    mode: ui.settings.mode,
    llmConfig: {
      endpoint: ui.settings.endpoint,
      model: ui.settings.model,
      apiKey: ui.settings.apiKey,
    },
    availableExpressions: rig.availableExpressions,
    onStatus: (s) => ui.setBrainStatus(s),
  });

  ui.setAvatarInfo({
    名字: meta.name,
    版本: meta.version,
    骨骼: `${info.boneCount} 根已映射`,
    有效表情通道: rig.availableExpressions.size,
    口型: rig.hasMouth ? '已绑定' : '缺少绑定，保留语音',
    眨眼: rig.availableExpressions.has('blink') ? '已绑定' : '缺少绑定',
    左右臂长: ['left','right'].map(side => rig.arms[side] ? (100*rig.arms[side].length).toFixed(1)+' cm' : '未测得').join(' / '),
    自定义形态键: info.customExpressions,
    视线骨骼: info.hasLookAt ? '有' : '无',
    弹簧骨: `${info.springBones} 关节`,
    朝向来源: rig.frame.source,
    对齐旋转: Math.abs(align.rotatedDeg) > 0.5 ? `${align.rotatedDeg.toFixed(1)}°` : '无',
    缺骨: rig.frame.missing.length ? rig.frame.missing.join(', ') : '无',
    语音: tts.supported ? tts.voiceName : '不支持',
    玩家人形: `第二具 VRM · 冷色 · ${playerAvatar.tinted} 个材质`,
  });

  ui.bootDone();
  ui.setBrainStatus(brain.mode === 'mock' ? '规则大脑就绪' : ui.settings.local ? '本地配置已就绪' : '等待第一次请求');
  console.log('[frame]', rig.frame.source, rig.frame.detail);
  console.log('[expressions]', [...rig.availableExpressions]);

  /* ── 重放 ── */
  let lastCompiled = null;
  let lastPlan = null;
  /** 最近一帧真正送到 rig 的口型（调试 / 端到端用） */
  let lastFace = { shape: null, open: 0, from: 'none' };

  /* ── 一轮对话 ── */
  let busy = false;
  const interactions = createInteractionLab({
    stage, rig, body, playerAvatar, occluder,
    occupied: () => frozen || busy || player.playing || tts.speaking,
    playerBusy: () => !!playerGesture.playing,
  });
  let roomObjects=()=>[]; const sceneReader = createSceneReader({rig,playerAvatar,occluder,objects:()=>[...intentScene.objects(),...roomObjects()]});
  const readout=document.getElementById('intent-readout');
  let cupControl,initiative,playerCup;
  const npcWait=createNpcWait({onEnd(w){
    if(w.source==='transfer')cupControl.cancel();
    if(w.source==='initiative' && initiative.snapshot().pending)initiative.clear(w.reason);
    if(w.source==='hand')behaviorPlayer.stop(w.reason);
  }});
  const intentScene = createIntentScene({stage,rig,playerAvatar,interactions,reset(){
    npcWait.end('场景已更换');
    initiative?.clear();
    cupControl?.cancel();
    playerCup?.cancel();
    sceneReader.reset();
    readout.textContent='等待玩家动作';
  }});
  const cupHistory=memory.cupHistory;
  function displayAgency(x){
    const s=cupHistory.snapshot();
    document.getElementById('cup-history').textContent=[
      '当前关系 '+RELATIONS[s.relation],s.event,describeBoundary(s),
      '成功换手 '+s.completed+' 次',
      x?.agency?.motive && '模型考虑 '+MOTIVES[x.agency.motive],
      x?.source==='llm' && x.requested && x.requested!==x.chosen && '本地已复核模型选择'
    ].filter(Boolean).join(' · ');
  }
  displayAgency();
  document.getElementById('cup-restart').onclick=()=>{
    if(busy || playerCup.active || playerGesture.playing || player.playing || tts.speaking || cupControl.active || interactions.active){
      showNote('请等当前对白或动作结束，或先撤回交接。',true);return;
    }
    npcWait.end('新对话');
    initiative.reset();
    memory.reset();
    cupHistory.reset(document.getElementById('cup-relation').value);
    rig.motor.reset();
    behaviorPlayer.reset();
    sceneReader.reset();
    displayAgency();
    readout.textContent='已开始新对话，杯子位置保留';
    document.getElementById('cup-status').textContent='等待新请求';
  };
  const navigation=createNpcApproach({rig,body,scene:intentScene,occluder});
  const canSeePlayer = () => clearView(playerEntry(), playerAvatar.visible && !document.hidden);
  const embrace = vrm.embrace = makeEmbrace(BodyMath, {
    rig, body, playerAvatar, director:directorIK, blocked:navigation.blocked, note:showNote,
    canTarget:canSeePlayer,
    occupied:() => room.seated || playerCup.active || interactions.active || cupControl.active ||
      navigation.returning || ['npc','player'].includes(intentScene.holder),
  });
  window.addEventListener("keydown",e=>{if(e.key==="Escape")embrace.cancel()});
  cupControl=createCupControl({body,scene:intentScene,interactions,navigation,
    onProgress(job){
      if(job.chosen==='pickup')return behaviorPlayer.pickupProgress(job);
      if(job.stage==='failed' || (job.stage==='cancelled' && !job.detail.startsWith('已撤回')))showNote(job.detail,true);
      if(job.stage==='dialogue' && job.chosen==='accept' && navigation.issue())showNote(navigation.issue(),true);
      if(job.chosen==='transfer' && job.signal==='start')
        npcWait.start(job.from==='npc'?'give':'receive','transfer',job.target,rig.motor.mood);
    },
    standVisible:id=>senseWorld(null,true).objects.some(o=>o.id===id && o.holder==='stand'),
    onEnd:(x,keepPose)=>{
      if(npcWait.active?.source==='transfer')npcWait.end(x.detail,false);
      if(x.from==='player' && !keepPose){playerGesture.release();sceneReader.reset();}
      if(x.chosen!=='pickup'){cupHistory.finish(x);displayAgency(x);}
      initiative.finish(x);
    },
    occupied:()=>busy || frozen || player.playing || tts.speaking || !!playerGesture.playing,
    visible:()=>interactions.seesPalm(perception?.entities?.find(e=>e.id==='player_1')),
    clearPath:navigation.clear
  });
  playerCup=createPlayerCup({body,avatar:playerAvatar,scene:intentScene,input:playerGesture,lab:interactions,
    control:cupControl,blocked:at=>occluder.query(new THREE.Vector3(body.pos.x,0.75,body.pos.z),new THREE.Vector3(at.x,0.75,at.z))});
  document.getElementById('intent-face').onclick=()=>{
    if(busy || playerGesture.playing || interactions.active || cupControl.active || playerCup.active){
      readout.textContent='请等当前动作结束后再就位';
      return;
    }
    initiative.clear();
    room.reset();
    body.teleport(0,1.6,Math.PI);
    sceneReader.reset();
    readout.textContent='已就位，可以输入（伸手）可以吗？';
  };
  const senseWorld = (gesture,locateCup=false) => sceneReader.capture(gesture,perception?.entities?.find(e=>e.id==='player_1'),locateCup);
  function showReading(world,u,exchange){
    if(!u){
      readout.textContent=cupControl?.job?.chosen==='transfer'?'沿用已确认的交接，正在核对手掌与杯子':'本轮未确认伸手';
      return;
    }
    const props=world.objects.map(o=>o.name+({free:'在场景中',player:'在玩家手中',npc:'在 NPC 手中',stand:'在场景中'})[o.holder]);
    readout.textContent=['右手伸出',props.join('、')||'未确认物品',
      u.source==='llm'?'AI 判断':'本地判断',u.meaning,u.reason && '本地复核 · '+u.reason,u.clarification && exchange?.chosen==='ask' && '本地按持有关系追问',
      exchange?.chosen==='refuse' || u.chosen==='stop'?'暂停互动':u.confirm?'需确认':'已确认方向'].filter(Boolean).join(' · ');
  }
  const director = createDirector({
    player, arbiter, availableExpressions: rig.availableExpressions,
    occupied: () => interactions.active || busy || tts.speaking || (player.playing && player.state.source !== 'reflex'),
  });
  // Alt 附加的手势归本轮对话使用，不再同时触发一次自动回应。
  const attachments = new Map();
  let attachedEpoch = null;

  /* 回合号与打断。
   *
   * 一个回合是**异步长链**（LLM 1.4–2.3 s → 校验 → 编译 → 起身 + 出声），
   * 玩家可以在任何一段再发一句。`turns` 让在飞的旧回合自己发现过期
   * （否则它回来照样 `player.play` + `speakLine`，屏幕上先出现被作废的回答）；
   * `interrupt` 把"已经出口的声音 / 正在演的身体 / 还在续的垫音"一次收干净
   * （`tts.cancel()` 不回调 onend，leaving 口型会定格在最后一个元音）。
   *
   * 四个依赖都传**取值函数**：垫音链是每回合新建的 `activeFiller`，
   * 传实例会掐到上一回合的链上。 */
  const turns = createTurns();
  const interrupt = createInterrupt({
    tts: () => tts,
    lipsync: () => lipsync,
    player: () => player,
    filler: () => activeFiller,
    onEvent: (ev) => {
      const b = ev.before;
      const what = [
        b.speaking ? '声音' : null,
        b.mouth ? '口型' : null,
        b.body ? '动作' : null,
        b.filling ? '垫音' : null,
      ].filter(Boolean).join('+') || '（无）';
      console.log(`[barge] 打断（${ev.reason}）：掐掉 ${what}`);
      recentEvents.push(`${(performance.now() / 1000).toFixed(1)}s  ✂ 打断：掐掉 ${what}`);
      if (recentEvents.length > 8) recentEvents.splice(0, recentEvents.length - 8);
      /* 这一轮被掐的事实写进**上一条**记录（此时本回合还没 push）：
       * 训练时要能回答"这条样本是不是半路被打断的"。 */
      recorder.patchLast({ interrupted: { reason: ev.reason, at_ms: ev.atMs, what } });
      reportStatus();
    },
  });

  // 只有语音开启的模型对话允许一次短垫音，下一轮提交时取消旧调度。
  let activeFiller = null;

  function samplePlayer(at, dt) {
    const seen = perception?.entities?.find(e => e.id === 'player_1');
    return motion.advance(at, seen && !document.hidden ? seen : { seen:false }, dt, sceneReader.observe);
  }

  function behaviorScene() {
    const entry = perception?.entities.find(e => e.id === 'player_1');
    const p = presenceOf(perception, {entityId:'player_1'});
    return { tier:p?.tier, seen:p?.seen, distance:p?.distance,
      palm:interactions.seesPalm(entry), arm:rig.arms.right?.length ?? 0,
      canTrack:!!(rig.stance.supported && rig.arms.left && rig.readPalm('left',{span:true})) };
  }
  const behaviorPlayer = createBehaviorPlayer({
    motion: interactions.motion, scene:behaviorScene,
    onOffer:()=>npcWait.start('hand','hand',null,rig.motor.mood),
    occupied: () => busy || frozen || player.playing || tts.speaking,
    display: text => { document.getElementById('behavior-status').textContent = text; },
  });

  const noteStatus = document.getElementById('roleplay-status');
  function showNote(text,error=false) {
    noteStatus.textContent = text;
    noteStatus.hidden = !text;
    noteStatus.classList.toggle('error',error);
    if (error) ui.el.input.setAttribute('aria-invalid','true');
    else ui.el.input.removeAttribute('aria-invalid');
  }
  ui.el.input.addEventListener('input', () => {
    if (noteStatus.classList.contains('error')) showNote('');
  });
  const roleplay = createRoleplayPlayer({
    input:playerGesture, sample:samplePlayer,
    show(text) {
      if (!noteStatus.classList.contains('error')) showNote(text);
    },
  });
  let queuedGesture=null;
  const room=createRoom({stage,body,avatar:playerAvatar,cups:intentScene,
    busy:()=>frozen || busy || playerCup.active || cupControl.active || interactions.active || playerGesture.playing,
    blocked:at=>occluder.query(new THREE.Vector3(body.pos.x,.75,body.pos.z),new THREE.Vector3(at.x,.75,at.z)),
    send:text=>handleSend(text),notice:text=>showNote(text)});
  roomObjects=room.objects;
  const furniture=vrm.roomMotion=roomMotion(BodyMath,{rig,room,body,world:()=>senseWorld(null),
    blocked:navigation.blocked,notice:showNote,occupied:()=>interactions.active||cupControl.active||playerCup.active||navigation.returning||intentScene.holder==='npc'});
  window.addEventListener('keydown',e=>{if(e.key==='Escape')furniture.cancel()});
  if(linked && !demo && parent!==window)intentScene.set('stand');
  const cupBar=document.getElementById('cup-actions');
  const heldButton=k=>document.getElementById('held-'+k);
  for(const [key,text] of Object.entries({hold:'（递水）',offer:'（递杯）给你。',place:'（放下杯子）',take:'（拿起杯子）',cancel:'（收回手）'})){
    heldButton(key).onclick=()=>handleSend(text);
  }
  heldButton('join').onclick=()=>document.getElementById('cup-join').click();
  function drawCupActions(){
    const w=npcWait.snapshot();
    const waiting=document.getElementById('npc-wait');
    waiting.hidden=!w || cupControl.job?.stage==='approach';
    if(w){
      const msg='NPC · '+w.label+'　'+w.reason;
      if(waiting.textContent!==msg)waiting.textContent=msg;
    }
    const job=cupControl.job;
    const distance=navigation.distance().toFixed(2);
    const info=document.getElementById('cup-space');
    const returning=navigation.waitingForPath?'返回路线被挡，请让开通路':'NPC 正在返回';
    const hint=navigation.returning?returning:job?.stage==='running'?'交接中':
      !['player','npc'].includes(intentScene.holder)?null:navigation.issue();
    const space='相距 '+distance+' 米'+(hint?' · '+hint:'');
    if(info.textContent!==space)info.textContent=space;
    const ours=intentScene.holder==='player';
    const held=!!playerGesture.held;
    const moving=playerCup.active || !!job || turns.isCurrent(queuedGesture);
    const stand=intentScene.holder==='stand';
    cupBar.hidden=!(stand || ours || held || moving || navigation.returning);
    if(cupBar.hidden){heldButton('status').textContent='';return;}
    const state=playerCup.detail || (turns.isCurrent(queuedGesture)?'收稳后执行下一动作':'') || (job?.signal==='walk'?'NPC 正在靠近 · 相距 '+distance+' 米':job?.detail) || (navigation.returning?returning+' · 相距 '+distance+' 米':'') || (held?(ours?'递出中，可说“给你”':'伸手保持中，可继续说话'):ours?'右手持杯':'杯子在台座上');
    const label=heldButton('status');
    if(label.textContent!==state)label.textContent=state;
    heldButton('join').hidden=job?.stage!=='waiting';
    heldButton('offer').hidden=!ours || moving || busy || !!playerGesture.playing;
    heldButton('hold').hidden=heldButton('offer').hidden || held;
    if(held && playerGesture.held.offer)heldButton('offer').hidden=true;
    heldButton('place').hidden=!ours || playerCup.active || job?.stage==='running';
    heldButton('take').hidden=!stand || moving || busy;
    heldButton('cancel').hidden=!moving && !held && !(ours && playerGesture.playing);
  }
  function handleSend(raw) {
    const line = parseRoleplay(raw);
    if (line.error) {
      showNote(line.error,true);
      return false;
    }
    if (!line.text && !line.actions.length && !line.cupAction) return false;
    if(room.mode!=='idle' && (line.cupAction==='take'||line.cupAction==='place')){
      if((line.cupAction==='take' && intentScene.holder==='stand') ||
         (line.cupAction==='place' && intentScene.holder==='player')){
        room.action('cup');return true;
      }
    }
    if(line.actions.some(a=>a.offer) && intentScene.holder!=='player'){
      showNote('请先拿起台座上的杯子，或在杯子位置选择玩家右手。',true);return false;
    }
    if(playerCup.active && line.cupAction!=='cancel'){
      showNote('请等当前操作完成，或先收回。',true);return false;
    }
    for(const act of line.actions){
      if(act.token==='reach_out' && intentScene.holder==='player')act.sustain=true;
    }
    roleplay.stop();
    showNote('');
    return sendLine(line);
  }

  async function sendLine(line) {
    initiative.interrupt();
    const playerText = line.text;
    readout.textContent='正在观察…';
    /* 领号：从这一刻起，所有在飞的旧回合都过期（它们回来时会自己 return）。
     * 然后掐断"已经出口"的东西 —— 没有在发生的事就什么都不做（不误伤刚排上的嗯）。 */
    const myTurn = turns.open(); directorIK.prepare(playerText);
    queuedGesture=null;
    const mood = rig.motor.mood;
    const pending=cupControl.job?.chosen==='transfer' && ['queued','waiting','approach'].includes(cupControl.job.stage);
    const newAction=line.cupAction || line.actions.some(a=>a.offer);
    if(!pending || newAction)cupControl.cancel(line.cupAction==='place');
    if(newAction && !(npcWait.active?.source==='initiative' && npcWait.active.kind==='receive' && !line.cupAction))npcWait.end('玩家改变动作');
    if(pending && !newAction && waitSignal(playerText)==='pause')cupControl.pause();
    behaviorPlayer.stop('新一轮对话');
    interactions.stop();
    rig.reach.cancel(true);
    interrupt.run('player'); furniture.cancel();
    embrace.begin(playerText);
    /* 取走"上一句被打断"的记录，喂给这一轮。取走而不是 peek 的理由见
     * `play/interrupt.js` 的 take()：这份处境只对紧接着这一轮有意义，
     * 留着会让后面每一轮 prompt 都在念"我上一句没说完"。
     *
     * 这里先问一次 `cutLine`：它会给 manual / 太短 / 过期的情况返回 null。
     * 不问就会在日志里记下"进了 prompt"，而实际 prompt 里一个字都没有 ——
     * 那是假账，比不记更糟。 */
    const cut = interrupt.take();
    const interrupted = cut && cutLine(cut) ? cut : null;
    // 她一开口……不对，是你一开口。听觉是全向的，就算你站在她背后，
    // 门控也要给出 heard —— 这是 M2 里唯一能验证"声音穿透视野"的地方。
    if (playerText) body.markSpeaking(2.6);
    busy = !!playerText || !!line.vision;
    ui.setBrainStatus(line.actions.length ? '正在播放你的动作…' : '思考中…');


    const roomCommand = !line.actions.length && !line.cupAction && furniture.intent(playerText);
    if(roomCommand){
      directorIK.reset();npcWait.end('切换场景动作');
      try{
        const outcome=await furniture.run(roomCommand);
        if(!turns.isCurrent(myTurn))return;
        readout.textContent=outcome.message;ui.setBrainStatus(outcome.ok?'完成':'未完成');
        ui.showSpeech(outcome.message,'',2400);
        await tts.speak(outcome.message,{}, {onStart:()=>lipsync.begin(outcome.message,performance.now()),
          onBoundary:ev=>lipsync.word(ev),onEnd:()=>lipsync.end()});
      }finally{if(turns.isCurrent(myTurn))busy=false}
      return true;
    }
    if((furniture.seated||furniture.crouched) && (line.cupAction||embrace.relevant()||/杯子|过来|靠近/.test(playerText)))await furniture.run('stand');
    if(line.cupAction==='cancel'){
      sceneReader.reset();
      playerCup.cancel();
      if(!playerText){
        readout.textContent='已收回 · '+(intentScene.holder==='npc'?'NPC 持杯':intentScene.holder==='player'?'玩家持杯':'等待新的动作');
        ui.setBrainStatus('已收回');return true;
      }
    }else if(line.cupAction){
      busy=true;
      const action=line.cupAction;
      const outcome=await playerCup.start(action);
      if(!turns.isCurrent(myTurn))return;
      busy=!!playerText;
      if(!outcome.ok || (!playerText && !line.actions.length)){
        busy=false;
        showNote(outcome.detail,!outcome.ok);
        ui.setBrainStatus(outcome.detail);
        return outcome.ok;
      }
    }
    // 台座取放的收手由渲染帧推进，不能让它覆盖下一段 30 Hz 骨骼采样。
    // 先接收输入，等控制器实际释放，再为本轮开窗。收回或新的输入可随时打断。
    const arm=playerAvatar.rig.reach;
    if(line.actions.length && arm.stateFor('right')?.phase==='return'){
      const cupId=intentScene.id;
      const until=performance.now()+4000;
      queuedGesture=myTurn;
      arm.cancel(true);
      showNote('正在收稳手臂，随后执行你的动作');
      while(arm.active && performance.now()<until && !frozen){
        await new Promise(resolve=>setTimeout(resolve,25));
        if(!turns.isCurrent(myTurn))return;
      }
      queuedGesture=null;
      if(arm.active || cupId!==intentScene.id){
        busy=false;
        showNote('手臂仍被占用或杯子已改变，请重新操作。',true);
        ui.setBrainStatus('动作未开始');
        return false;
      }
      showNote('');
    }
    /* 回合起点。首声（onstart）减这个值 = P4 的口径 */
    const submitAt = performance.now();
    let firstSoundMs = null;

    // 提交后封存本句附加的动作。后续输入不能混进来，新消息可打断等待。
    const nowSec = submitAt / 1000;
    if (line.actions.length) turnWindow.begin(nowSec);
    const win = turnWindow.end(nowSec);
    const offsets = new Map();
    const epochs = new Set(attachments.keys());
    const last = attachments.get(attachedEpoch);
    attachments.clear();
    if (fusionOn && win && last && last.end > nowSec) {
      ui.setBrainStatus('正在看你的动作…');
      const deadline = last.end * 1000 + 65;
      while (turns.isCurrent(myTurn) && fusionOn && playerGesture.epoch === last.epoch &&
          playerGesture.playing && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 35));
        if (turns.isCurrent(myTurn) && playerGesture.epoch === last.epoch) {
          samplePlayer(performance.now() / 1000);
        }
      }
      if (!turns.isCurrent(myTurn)) return;
      win.captureUntil = Math.min(last.end, performance.now() / 1000);
      win.until = Math.max(win.until, win.captureUntil);
      win.spanSec = +(win.until - win.since).toFixed(3);
      ui.setBrainStatus('思考中…');
    }

    if (line.actions.length) {
      try {
        if(line.actions.some(a=>a.token==='reach_out') && intentScene.holder!=='none'){
          const end=performance.now()+1400;
          while(turns.isCurrent(myTurn) && performance.now()<end &&
            perception?.entities.find(e=>e.id==='player_1')?.visibility==='peripheral'){
            await new Promise(resolve=>setTimeout(resolve,40));
          }
          if(!turns.isCurrent(myTurn))return;
        }
        await roleplay.run(line, (epoch, offset) => {
          attachedEpoch = playerText ? epoch : null;
          epochs.add(epoch);
          offsets.set(epoch,offset);
        });
      } catch (error) {
        if (turns.isCurrent(myTurn)) {
          busy = false;
          showNote('玩家动作播放失败，本句未发送。',true);
          console.error('[roleplay]',error);
        }
        return;
      }
      if (!turns.isCurrent(myTurn)) return;
      if(playerText)body.markSpeaking(2.6);
      win.captureUntil = performance.now()/1000;
      win.until = Math.max(win.until,win.captureUntil);
      win.spanSec = +(win.until-win.since).toFixed(3);
      ui.setBrainStatus('思考中…');
    }

    // 上一回合的垫音链作废（已排上的那条不打断，只是不再续）
    activeFiller?.stop();

    const filler = createFillerChain({
      // 垫音**不带** queue：新回合第一条要能把上一轮还没播完的真话掐掉
      speak: (text, opts) => tts.speak(text, { volume: 0.8, rate: 1.02 }, opts),
      maxCount: 1,
      enabled: () => tts.enabled && !tts.neural && brain.mode === 'llm',
      onFirstSound: () => {
        if (firstSoundMs == null) {
          firstSoundMs = Math.round(performance.now() - submitAt);
          console.log('[p4] 首次出声', firstSoundMs, 'ms（垫音）');
        }
      },
    });
    activeFiller = filler;
    if(playerText)filler.start();

    /* ── S3.5：提交 = 一句话断句结束，在这里结算动作的理解范围 ──
     *
     * turnWindow.end() 总会清掉 startedAt，不管开关开没开 —— 否则下一次
     * 打字会接着上一次的起点，窗口越滚越长。
     * 脚本直发纯文字时没有输入窗口。语C提交会为动作建立窗口，
     * 只用实测骨骼选择语义，只为看清的动作对齐对白位置。
     */

    let gesture = null;
    let fusionRecord = null;
    if (fusionOn && win) {
      // 话意和动作可能相反，识别保留完整词表。
      const cands = OBSERVED_GESTURES;
      const g = pipeline.observeWindow({
        since: win.since,
        until: win.until,
        now: win.captureUntil,
        gateFrame: perception,
        entityId: 'player_1',
        candidates: cands,
        epochs, win, offsets,
      });
      lastTurnWindow = win;
      lastGestureContext = g;
      // 只有真认出来才进 prompt。没看见 / 窗口空 / 没认出 → 台词里不出现动作。
      gesture = g.reason === 'ok' ? g : null;
      fusionRecord = { window: win, candidates: cands, gesture: g, enteredPrompt: !!gesture };
    } else {
      lastTurnWindow = win ?? null;
      lastGestureContext = null;
    }

    try {
      /* ── 当下的方位：这一秒你站在她哪、她看不看得见你 ──
       *
       * 和记忆的分工：记忆管**过去**（"你刚才走开了"），这里管**此刻**
       * （"我现在正背对着你说话"）。两者都进 prompt，但不同节、不同段。
       *
       * 取 `perception`（门控上一帧，落后 ≤80ms）而不是自己再算一遍：
       * 转头、扇形、识别器都吃同一帧，多算一次就会有两套坐标。
       */
      const presence = presenceOf(perception, { entityId: 'player_1' });
      const vision = canSeePlayer() ? line.vision : null;
      if (vision?.gesture) {
        gesture = lastGestureContext = vision.gesture;
        fusionRecord = {window:gesture.window,candidates:OBSERVED_GESTURES,gesture,enteredPrompt:true};
      }
      const locateCup=/杯/.test(playerText);
      const continuing=!cupControl.active && fusionOn && !gesture && !line.actions.length && !line.cupAction &&
        sceneReader.continuing(perception?.entities.find(e=>e.id==='player_1'));
      if(continuing){
        gesture=lastGestureContext=continuing.gesture;
        fusionRecord={window:win,candidates:OBSERVED_GESTURES,gesture,enteredPrompt:true};
      }
      const world=continuing?.world??senseWorld(gesture,locateCup);
      if(!continuing && gesture?.sequence?.at(-1)==='reach_out')sceneReader.rememberReach(gesture,world);
      if(gesture?.sequence?.at(-1)==='reach_out' && !world.hand){
        gesture=null;
        fusionRecord.enteredPrompt=false;
      }
      const invitation=initiative.respond(playerText,gesture,presence,world);
      const signs=reliableGesture(gesture,presence)?gesture.sequence??[gesture.sem]:[];
      const signal=invitation?.declined?'stop':waitSignal(playerText,signs);
      const waiting=npcWait.snapshot();
      if(waiting){
        waiting.signal=signal;
        npcWait.respond(signal);
        if(signal==='pause')cupControl.pause();
        if(signal==='ready')cupControl.resume();
      }
      if(!playerText && !(line.visualTurn && (vision?.face || gesture?.certainty === "observed"))){
        // 纯动作只做感知，不制造对白、听觉事件或模型请求。
        const hand=assessHand('',gesture,presence,world);
        showReading(world,hand && resolveHand(hand,'mock'));
        ui.setBrainStatus('动作结束');
        return;
      }
      lastPresence = presence;

      /* ── 她自己身体此刻的状态（本体感觉）──
       *
       * 必须在**提交这一刻**取，不是等 LLM 回来说完再取：
       * 模型要两秒，这两秒里上一段的动作会继续演、也没收 ——
       * 她需要知道的是"我开口之前身上在做什么"，不是"我想完两秒之后"。
       * 这也是为什么不用 player.state 的实时值而是这里定格一份。
       */
      const selfState = player.state;

      /* ── 流式表演：台词先出口，关键姿态分批接入 ──
       *
       * 为什么值得拆开：`10-延迟拆解` 实测整包 2.02 s，而 `utterance` 在
       * ~1.38 s 就闭合了，剩下 0.6 s 模型在写 timeline / gaze / expression。
       * 那 0.6 s 里她已经知道要说什么了 —— 还让她"嗯……"地等，是白等。
       *
       * 代价必须记住：台词一旦出声就**收不回来**。所以 brain 层会把台词锁死
       * （`utteranceLocked`），后面即使走了修复重试，身体换、台词不换。
       */
      const leadIn = createLeadIn(director, presence?.seen ? presence.distance : null);
      // 语音可能在完整计划返回前结束，统计只写入本轮记录。
      let turnRecord = null;
      let earlySpeech = null;
      let utteranceAtMs = null; // 台词闭合的时刻（相对提交）
      let planMs = null;
      let seamMs = null;
      /** 这一回合最终由谁产出。**不能**闭包引用 `result` —— onPartial 在
       *  `await brain.think` 返回之前就跑，那时 `result` 还在 TDZ 里。 */
      let sourceKind = null, failureKind = null;

      /* 状态栏统一从这里写。
       * 以前是两处各写各的（onStart 写「首声」、同步代码写「LLM」），先后不定；
       * headless 里引擎会**同步**回调 onstart，于是「首声」被随后那行冲掉过。
       * 现在只保留一份"已知的格子"，谁先到谁写，顺序问题从结构上没了。 */
      const reportStatus = () => {
        const parts = [];
        if (utteranceAtMs != null) parts.push(`台词 ${utteranceAtMs} ms`);
        if (firstSoundMs != null) parts.push(`首声 ${firstSoundMs} ms`);
        if (seamMs != null) parts.push(`衔接 ${seamMs} ms`);
        if (planMs != null) parts.push(`${sourceKind === 'mock' ? '规则' : 'LLM'} ${planMs} ms`);
        if (!parts.length) return; // mock 首次出声前没有可报的，别把「思考中…」冲掉
        const isFallback = sourceKind === 'fallback';
        ui.setBrainStatus(parts.join(' · ') + (isFallback ? (failureKind==='timeout'?'（对话 API 超时）':failureKind==='network'?'（对话 API 请求失败）':'（回复格式异常）') : ''), isFallback);
      };

      /* 说这句真话 —— 早播与正常两路共用这一处。
       *
       * 三件事必须在 **onStart**（真正出声那一刻）里做，不能在外层做：
       *   - 首声口径（P4）：引擎从 speak() 到出声有 30~300 ms
       *   - 衔接缝：垫音尾 → 真话首声
       *   - **口型时间原点**：lipsync.begin 以出声时刻为 0，边界事件才对得上。
       *     若以 speak() 调用时刻为原点，整句口型会提前几十到几百毫秒。
       */
      let deferred = null;
      const speakLine = (text, prosody, early, mind, behavior, atSound) => {
        if (!tts.enabled || !text || !tts.supported) directorIK.start();
        if (!tts.enabled) beats.speak(text);
        return tts.speak(text, prosody, {
          queue: true,
          onStart: () => {
            if (!turns.isCurrent(myTurn)) return;
            const at = performance.now();

            if (firstSoundMs == null) {
              firstSoundMs = Math.round(at - submitAt);
              console.log('[p4] 首次出声', firstSoundMs, early ? 'ms（流式早播）' : 'ms');
            }
            seamMs = filler.stats.seamAt(at);
            if (seamMs != null) console.log('[p4] 衔接', seamMs, 'ms（垫音尾 → 真话首声）');
            atSound?.(); directorIK.start(); lipsync.begin(text, at);
            if (early) leadIn.begin(text, prosody, at, mind, behavior);
            reportStatus();
          },
          // 逐词边界 → 口型。这里**不需要**再做任何插值：
          // 引擎已经告诉我们每个字什么时候开始，剩下的只是"张哪个口"
          onBoundary: (ev) => {
            if (!turns.isCurrent(myTurn)) return;
            lipsync.word(ev);
            if (leadIn.current) player.word(leadIn.current, ev.charIndex);
          },
          onEnd: (own) => {
            if (!turns.isCurrent(myTurn)) return;
            lipsync.end();
            /* 估算 vs 实测：这是 P2 的核心证据。
             * 旧口型轨按 estimateSpeechMs 铺开，而 SAPI 的实测时长常常长 30%+，
             * 两者一比就知道"伪同步"到底偏了多少。 */
            const real = own?.durationMs ?? null;
            if (real != null && leadIn.current) {
              const est = leadIn.current.speechMs;
              const drift = Math.round(((real - est) / Math.max(1, est)) * 100);
              const st = lipsync.stats;
              const info = {
                estMs: est,
                // onstart → onend：含 pre-roll 和尾部静音，别拿它当语速
                realMs: real,
                driftPct: drift,
                boundaries: own?.boundaryCount ?? 0,
                firstBoundaryLagMs: st.firstBoundaryLagMs,
                lastBoundaryMs: st.lastBoundaryMs,
                segments: st.segments,
                // 真实语音段 = 末边界 - 首边界，这才是能和 estMs 比的那个数
                speechSpanMs:
                  st.lastBoundaryMs != null && st.firstBoundaryLagMs != null
                    ? st.lastBoundaryMs - st.firstBoundaryLagMs
                    : null,
              };
              console.log(
                `[tts] 估算 ${est} ms / 实测 ${real} ms（${drift >= 0 ? '+' : ''}${drift}%）` +
                  ` · 边界 ${info.boundaries} 条 · 首条滞后 ${info.firstBoundaryLagMs ?? '—'} ms`,
              );
              if (turnRecord) turnRecord.speech = info;
              else earlySpeech = info;
            }
          },
        });
      };

      const previous = behaviorPlayer.last;
      const result = await brain.think(playerText, {
        localCommands:true, requestBudgetMs:12000,
        bodyContext:embrace.context(canSeePlayer()) + ' 当前座椅：'+(furniture.seated?'自己已坐下':world.objects.some(o=>o.type==='chair')?'看见椅子':'视野内未确认，可转身寻找')+'。可在 utterance.body 单独给出 {who:"scene",target:"chair",action:"sit"}，action 可为 sit、walk、stand、find。姿态用 who=scene、target=posture，action 选 crouch 保持蹲下、half 半蹲、squat 蹲起或 stand 站起。',
        visibleExpression: vision?.face,
        isCurrent: () => turns.isCurrent(myTurn),
        behavior: { invitation,waiting,scene:{...behaviorScene(),world,exchange:{holder:intentScene.holder,ready:cupControl.ready() && !room.seated,allowSpeech:playerAvatar.visible && presence?.seen!==false,issue:room.seated?'请先站起来接杯子。':navigation.issue()}}, liveObjects:()=>senseWorld(null,locateCup).objects, mood, last:previous && (previous.chosen + '/' + previous.stage) },
        gesture,
        presence,
        onInterpret: cue => {
          if (fusionRecord) fusionRecord.meaning = cue?.meaning ?? null;
          if (gesture && cue) gesture.meaning = cue.meaning;
        },
        self: selfState,
        interrupted,
        onPoses: poses => {
          if (turns.isCurrent(myTurn)) leadIn.accept(poses);
        },
        onPartial: (p) => {
          // 早播是"外部效果"：过期回合不许再往 TTS 里送字
          if (!turns.isCurrent(myTurn)) return;
          if (embrace.relevant(p.body,p.execution)) {
            deferred = p;
            filler.markSpeechReady();
            return;
          }
          directorIK.accept(p.body);
          utteranceAtMs = p.atMs;
          // 台词已就绪，记录垫音与正式发声之间的间隔。
          filler.markSpeechReady();
          speakLine(p.text, p.prosody, true, p.mind, p.behavior);
          /* 气泡先按"没有情绪标签"显示：表情要等 expression 闭合才知道。
           * showSpeech 是覆盖式的，等整包回来再补上标签不会出两个气泡。 */
          ui.showSpeech(p.text, '', p.text.length * 260 + 2400);
          reportStatus();
        },
      });
      /* 回来第一件事：这个回合还是最新的吗。
       * 不是 → 什么都不做（不许编译、不许 play、不许开口、不许写气泡），
       * 也不清 busy —— 那是接班那一轮的收尾工作。 */
      if (!turns.isCurrent(myTurn)) {
        console.log(`[barge] 回合 ${myTurn} 已过期，丢弃它的计划（当前 ${turns.current}）`);
        return;
      }

      const reading=result.behavior?.understanding;
      showReading(world,reading,result.behavior?.exchange);
      if(reading && fusionRecord) fusionRecord.meaning=gesture.meaning=reading.meaning;
      const plan = result.plan;
      const sequence = !!deferred || (!result.utteranceLocked && embrace.relevant(result.body,result.execution));
      if(sequence){
        directorIK.reset();
        plan.timeline=[];plan.body=[];
      }else directorIK.accept(result.body);
      planMs = result.latencyMs;

      const { compiled, startAtMs } = leadIn.finish(plan);
      lastCompiled = compiled;
      lastPlan = plan;
      if(result.validation.ok)npcWait.decide(result.behavior?.waiting);
      if(result.behavior?.pickup || result.behavior?.chosen==='followHand')npcWait.end('切换动作');
      behaviorPlayer.accept(result.behavior, compiled.speechMs);
      cupControl.accept(result,!!playerGesture.held?.offer);
      const x=result.behavior?.exchange;
      if(x?.chosen==='refuse' || x?.playerStop){playerGesture.release();sceneReader.reset();}
      displayAgency(result.behavior?.exchange);
      controlLatency.record('dialogue', performance.now() - submitAt);

      // 语音：接在垫音后面（不打断），出声那一刻记下首声与衔接
      filler.markSpeechReady();
      // 条数是调音色的旋钮：太多像结巴，太少会留缝。真机上按 ear 调词表/预算
      console.log('[p4] 垫音', filler.stats.count, '条（词表见 play/filler.js）');
      const prosody = plan.utterance?.prosody ?? {};

      if(line.visualTurn && result.failure)line.failed=true;
      sourceKind = result.source; failureKind=result.failure;
      reportStatus();

      /* 流式早播过就不再开口。这里**不能**"再说一遍最终计划的台词" ——
       * 台词已经在 1.4 s 时出声了，现在再说一次就是同一句话说两遍。 */
      if(sequence){
        const current=()=>turns.isCurrent(myTurn);
        const say=async (words,onSound)=>{
          if(!current())return;
          if(!words){onSound?.();return}
          ui.showSpeech(words,plan.expression?.[0]?.emotion??'',words.length*260+2100);
          if(!tts.enabled||!tts.supported)onSound?.();
          await speakLine(words,prosody,false,null,null,onSound);
        };
        const outcome=await runSequence({execution:result.execution??deferred?.execution,
          text:result.source==='mock'?'好。':plan.utterance?.text??'',source:result.source,valid:result.validation.ok&&!result.failure,
          body:result.body??deferred?.body,controller:embrace,say,current});
        if(!current())return;
        embrace.record({acted:outcome.acted,second:outcome.second,waiting:outcome.wait});
        if(outcome.wait)showNote('等待你的回答');
      }else if (result.utteranceLocked) {
        if (result.source !== 'llm') {
          console.warn(
            `[stream] 台词已早播，但整包走了 ${result.source}，沿用已出口的那句：`,
            result.validation?.errors?.slice(0, 2),
          );
        }
      } else {
        speakLine(plan.utterance?.text ?? '', prosody, false);
      }

      // 表情标签（给气泡显示）
      const emoLabel = plan.expression?.[0]?.emotion ?? '';
      if (!sequence) ui.showSpeech(
        plan.utterance?.text ?? '',
        emoLabel,
        compiled.speechMs + 2600,
      );

      ui.setPlan(plan, result.validation, {
        source: result.source,
        latencyMs: result.latencyMs,
        repaired: result.repaired,
        compiled: describeCompiled(compiled),
      });

      turnRecord = recorder.push({
        behavior: result.behavior,
        turnId: plan.turn_id,
        speech: earlySpeech,
        playerText,
        plan,
        raw: result.raw,
        validation: result.validation,
        source: result.source,
        latencyMs: result.latencyMs,
        compiled: describeCompiled(compiled),
        /* 流式的四格（首字节 / 台词 / 整包 / 是否真流）与"台词是否已早播"。
         * 没有这两项，事后就分不清「这一回合慢」和「这一回合没走流式」——
         * 两者的处理方式完全不同。 */
        timings: result.timings ?? null,
        utteranceLocked: !!result.utteranceLocked,
        /** 身体是从时间轴第几毫秒接入的（台词先出口的代价，也是它的证据） */
        bodyStartMs: Math.round(startAtMs),
        // 现场控制：这一回合"说话 → 起手/出声"的延迟，加上截至此刻的反射
        // 延迟分布与让位次数。日志要能回答"她为什么没动"（被谁占着）和
        // "她动了多晚"（reflex 的 p50/p90）。
        control: {
          dialogueMs: Math.round(performance.now() - submitAt),
          reflex: controlLatency.stats().bySource.reflex ?? null,
          deniedBy: arbiter.stats().deniedBy,
        },
        // 日志要能回答「她当时为什么那么做」：光有计划不够，还要有她当时记得什么
        memory: memory.snapshot(memory.now()),
        // S3.5：窗口起止 / 候选集 / 区间结论 / 有没有真的进 prompt。
        // 结论没进 prompt 也要存，才能回答「她为什么没提那个动作」。
        fusion: fusionRecord,
        /* 打断进 prompt 了没有。日志要能回答「她那时知不知道自己上一句没说完」——
         * 答不上的话，"她补了没说完的话"和"她故意不提"在数据里分不开。 */
        cutInPrompt: interrupted
          ? {
              chars_spoken: interrupted.charsSpoken,
              total_chars: interrupted.totalChars,
              ago_sec: Math.round(interrupted.agoSec * 10) / 10,
            }
          : null,
        // S6：这一回合她以为你站在哪。日志要能回答「她当时知不知道自己
        // 背对着你」——不然"看不见"和"没回应"永远分不开。
        presence: lastPresence
          ? {
              tier: lastPresence.tier,
              certainty: lastPresence.certainty,
              bearing: lastPresence.bearing?.key ?? null,
              angleH: lastPresence.angleH,
              distance: lastPresence.distance,
              heard: lastPresence.heard,
              seen: lastPresence.seen,
              line: lastPresence.line,
              enteredPrompt: !!lastPresence.line,
            }
          : null,
      });
      ui.setRecordCount(recorder.count);

      if (gesture && win) {
        recentEvents.push(
          `${nowSec.toFixed(1)}s  ◇ 本轮窗口 ${win.spanSec.toFixed(1)}s → ${gesture.sem}` +
            ` ${Math.round((gesture.conf ?? 0) * 100)}%` +
            `${gesture.certainty === 'glimpsed' ? '（没看清）' : ''}`,
        );
        if (recentEvents.length > 8) recentEvents.splice(0, recentEvents.length - 8);
      }

      if (lastPresence) {
        recentEvents.push(`${nowSec.toFixed(1)}s  ◎ 此刻 ${describePresence(lastPresence)}`);
        if (recentEvents.length > 8) recentEvents.splice(0, recentEvents.length - 8);
      }

      if (compiled.warnings.length) {
        console.warn('[compile] 警告：', compiled.warnings);
      }
    } catch (e) {
      console.error('[main] 回合失败', e);
      ui.setBrainStatus(`出错：${e.message}`, true);
      ui.setPlan(null, { ok: false, errors: [e.message], warnings: [] });
    } finally {
      // 过期回合不许清 busy：它已经不是最新那一轮了，清掉会让新的回合"看起来闲了"
      if (turns.isCurrent(myTurn)) busy = false;
    }
  }

  // 反射只驱动身体。用户开启主动回忆后，重逢时才允许额外开口。
  function playBuilt(built, decision, source, tag, sourceLabel) {
    const v = validatePlan(built.plan, { availableExpressions: rig.availableExpressions });
    if (!v.ok || !v.plan) return null;
    const compiled = director.prepare(v.plan);
    if (!director.start(compiled, source)) return null;
    if (!built.silent) {
      // 静默反应：不发声、不动气泡（`showSpeech('')` 会把正在显示的那句清掉）
      tts.speak(v.plan.utterance.text, v.plan.utterance.prosody ?? {});
      const emo = v.plan.expression?.[0]?.emotion ?? '';
      ui.showSpeech(v.plan.utterance.text, emo, compiled.speechMs + 2000);
    }

    // 面板的「本回合计划」也换成本次反应 —— 它确实是她此刻正在执行的东西
    ui.setPlan(v.plan, v, { source: sourceLabel, compiled: describeCompiled(compiled) });

    recorder.push({
      turnId: v.plan.turn_id,
      playerText: source==='initiative'?'':`[${tag}] ${built.label}（${decision.visibility ?? '—'}）`,
      initiative:source==='initiative'?decision:undefined,
      plan: v.plan,
      raw: JSON.stringify(v.plan),
      validation: v,
      source,
      latencyMs: 0,
      compiled: describeCompiled(compiled),
      memory: memory.snapshot(memory.now()),
    });
    ui.setRecordCount(recorder.count);

    return { plan: v.plan, compiled, label: built.label, text: built.text, silent: !!built.silent };
  }

  function playReflexPlan(decision) {
    return playBuilt(silentResponse(reactionPlan(decision, 0)), decision, 'reflex', '感知', '反射');
  }

  function playRecallPlan(decision) {
    return playBuilt(recallPlan(decision, 0), decision, 'recall', '回想', '回想');
  }

  const initiativeToggle=document.getElementById('initiative-on');
  const needSlider=document.getElementById('need-thirst');
  const needLevel=document.getElementById('need-level');
  function syncNeed(value){
    if(needLevel.value!==String(value))needLevel.value=String(value);
    if(document.activeElement!==needSlider && needSlider.value!==String(value))needSlider.value=String(value);
  }
  initiative=createInitiative({
    observe(){
      const p=presenceOf(perception,{entityId:'player_1'});
      const hidden=document.hidden || frozen;
      const clear=!!(p?.seen && p.tier==='clear' && playerAvatar.visible);
      const ready=clear && cupControl.ready() && behaviorScene().palm;
      return {clear,hidden,ready,distance:p?.distance,
        busy:hidden || busy || !!ui.el.input.value.trim() || !!playerGesture.playing ||
          !!player.playing || tts.speaking || !brain.ready || interactions.active || cupControl.active ||
          npcWait.active!=null || behaviorPlayer.active || !director.canReact('recall') || body.speed>0.03,
        objects:clear?senseWorld(null).objects:[],history:cupHistory.snapshot(),mood:rig.motor.mood};
    },
    choose:(o,signal)=>brain.propose(o,signal),
    speak(d){
      const played=playBuilt(initiativePlan(d),d,'initiative','主动','主动提议');
      if(!played)return false;
      npcWait.start(d.opportunity.holder==='npc'?'give':'receive','initiative',d.opportunity.target,rig.motor.mood);
      memory.pushTurn({playerText:'',herText:played.text,initiative:true});
      memory.clearRecall();
      return true;
    },
    display(s){
      syncNeed(s.thirst);
      document.getElementById('initiative-status').textContent=s.status+
        (s.online && s.used?' · 本次在线额度已用':'');
    }
  });
  const switchInitiative=()=>initiative.enable(initiativeToggle.checked,brain.mode==='llm');
  function disableInitiative(){initiativeToggle.checked=false;switchInitiative();}
  initiativeToggle.onchange=switchInitiative;
  needSlider.oninput=()=>initiative.setThirst(+needSlider.value);
  ui.el.input.addEventListener('input',()=>initiative.interrupt());
  document.addEventListener('visibilitychange',()=>{if(document.hidden)initiative.interrupt();});

  /* ── UI 绑定 ── */
  const uiCtl = ui.bind({
    onSend: handleSend,
    /* S3.5：focus / 第一个 input / compositionstart → 一句话开始。
     * 时钟和 pipeline / gestureInput / turnWindow 全部用 performance.now()/1000。 */
    onUtteranceStart: () => {
      turnWindow.begin(performance.now() / 1000);
    },
    onFusionChange: (on) => {
      fusionOn = !!on;
      turnWindow.cancel();
      attachments.clear();
      lastTurnWindow = null;
      lastGestureContext = null;
      ui.setBrainStatus(
        on
          ? '结合玩家动作：开（打字期间的动作跟这句话一起理解）'
          : '结合玩家动作：关（一句话只按文字理解，用于对照）',
      );
    },
    onModeChange: (s) => {
      disableInitiative();
      brain.setMode(s.mode);
      brain.setLLMConfig({ endpoint: s.endpoint, model: s.model, apiKey: s.apiKey, sessionSignal:s.sessionSignal });
      ui.setBrainStatus(s.mode === 'mock' ? '规则大脑就绪' : s.local ? '本地配置已就绪' : '手动模式，请填写并保存');
    },
    onSaveSettings: () => {
      disableInitiative();
      // 保存后立刻生效
      const s = ui.settings;
      brain.setMode(s.mode);
      brain.setLLMConfig({ endpoint: s.endpoint, model: s.model, apiKey: s.apiKey, sessionSignal:s.sessionSignal });
    },
    onDownloadLog: () => {
      recorder.download();
      ui.setBrainStatus(`已导出 ${recorder.count} 回合`);
    },
    onTtsToggle: (on) => {
      tts.enabled = on;
      ui.setBrainStatus(on ? `语音开启（${tts.voiceName}）` : '语音关闭（口型改走文本时间轴）');
    },
    onToggleDebug: () => {
      // 面板刚打开时先填一次，不然要等下一个 80ms 才有内容
      if (perception) {
        ui.setPerception(perception, {
          recentEvents,
          hz: 1 / GATE_PERIOD,
          want: attentionGateOn ? attention.want : null,
          ...s2Extra(),
        });
      }
    },
    onVizChange: (v) => {
      applyViz(v);
      // 景别跟着一起换：两具人形都在时必须是远景，人像景别装不下两个人
      const wide = !!(v.fov || v.proxy || v.human);
      stage.focus(wide ? 'wide' : 'full');
      ui.setBrainStatus(
        wide
          ? '感知模式：远景 + 两具人形可见'
          : '角色模式：人像景别（门控仍在跑，只是不画）',
      );
    },
    onShout: () => {
      body.markSpeaking(2.6);
      ui.setBrainStatus('喊了一声 —— 看她有没有「听见」（看面板的 ♪）');
    },
    onProxyReset: () => {
      room.reset();
      body.reset();
      ui.setBrainStatus('玩家回到出生点');
    },
    onAttentionChange: (on) => {
      attentionGateOn = on;
      if (!on) attention.reset();
      ui.setBrainStatus(
        on ? '门控驱动转头：开（看不见就把脸放回正前方）' : '门控驱动转头：关（退回 S1b，无条件转）',
      );
    },
    onReactionChange: (on) => {
      reactionOn = on;
      // 无论开关都清干净：关掉期间玩家做的动作，不能在重新打开后被
      // 旧 epoch 结算成一句「没看懂」（实测会在面板留下这种幽灵反应）。
      reaction.reset();
      motion.clearGesture();
      ui.setBrainStatus(
        on
          ? '自动身体反应已开启（无声）'
          : '感知反应：关（退回只看面板，用于对照）',
      );
    },
    onRecallChange: (on) => {
      recallOn = on;
      // 开关两侧都清干净：关掉期间攒下的 pendingRecall，不能在重新打开后
      // 因为某次 seen 上升沿冒出一句几秒前的幽灵回想（§12.4② 同款坑）。
      recallTrigger.reset();
      memory.clearRecall();
      ui.setBrainStatus(
        on
          ? '记得刚才：开（重新看见时会提「你刚才走开了」/ 没看清的会问一句）'
          : '重逢时不主动开口，仍保留最近对话',
      );
    },
  });

  bindRehearsal({ motor:rig.motor, ui, player, tts, lipsync, director, busy: () => busy });

  // The camera and semantic controls live in the outer window.
  if (parent !== window) window.addEventListener('message', e => {
    if (e.source !== parent || e.origin !== 'http://127.0.0.1:4180' || e.data?.type !== 'npc-panel') return;
    if (['mock','api'].includes(e.data.page)) uiCtl.toggleDebug(e.data.page);
  });
  /* ── 快捷键 ── */
  window.addEventListener('keydown', (e) => {
    // 输入框里按空格不算快捷键
    const inInput = document.activeElement === ui.el.input;

    if (e.key === 'F2' || e.key === 'F3') {
      e.preventDefault();
      if (!e.repeat) uiCtl.toggleDebug(e.key === 'F3' ? 'api' : 'mock');
      return;
    }
    if (e.isComposing || e.ctrlKey || e.metaKey) return;
    if (e.target.closest?.('#debug') && e.target.matches('input, select, textarea')) return;
    if (!inInput && !e.altKey && e.key.toLowerCase() === 'p') {
      uiCtl.togglePerception();
      return;
    }
    const act = !e.shiftKey && !e.target.closest?.('#debug') && PLAYER_ACTIONS.find(a => a.key === e.key);
    if (act && (!inInput || e.altKey)) {
      e.preventDefault();
      if (e.repeat) return;
      if(playerCup.active || turns.isCurrent(queuedGesture) || interactions.exchange.active){
        showNote('正在操作物品，点击「收回」后可切换动作。',true);
        return;
      }
      const at = performance.now() / 1000;
      const attach = e.altKey && fusionOn;
      if (attach) {
        if (!inInput) ui.el.input.focus();
        turnWindow.begin(at);
      }
      const started = playerGesture.play(act.token, at);
      attachedEpoch = attach ? started?.epoch ?? null : null;
      if (attachedEpoch != null) {
        attachments.set(attachedEpoch, { epoch: attachedEpoch, end: at + started.dur });
        for (const [id, event] of attachments) if (event.end < at - TURN_WINDOW.maxWindowSec) attachments.delete(id);
      }
      ui.setBrainStatus(
        started
          ? (attachedEpoch != null ? '本句附加' : '你在做') + '「' + act.label + '」'
          : `「${act.label}」不在词表里`,
      );
      return;
    }
    if (e.key === ' ' && !inInput) {
      e.preventDefault();
      if (!busy && lastCompiled) {
        // 重放走对话优先级：它是一条完整计划 + 台词，不是"顺手动一下"
        director.start(lastCompiled, 'replay');
        if (lastPlan) {
          tts.speak(lastPlan.utterance?.text ?? '', lastPlan.utterance?.prosody ?? {});
        }
        ui.setBrainStatus('重放');
      }
      return;
    }
    if (e.key === 'r' || e.key === 'R') {
      if (inInput) return;
      embrace.cancel(); furniture.cancel();if (busy) interrupt.run('manual');
      turns.invalidate();
      busy = false;
      roleplay.stop();
      initiative.clear();
      cupControl.cancel();
      playerCup.cancel();
      npcWait.end('姿态复位');
      behaviorPlayer.stop('姿态复位');
      interactions.stop();
      furniture.reset();rig.reset();
      player.stop({ reset: true });
      arbiter.reset();
      ui.setBrainStatus('已复位姿态');
    }
  });

  /* ── 主循环 ── */
  const clock = { last: performance.now() };
  let debugTick = 0;
  /** 冻结后主循环不再写骨骼，用于「静止对照」和排查问题 */
  let frozen = false;
  /** S1a：她看的那个人在哪。每帧按玩家实体算，不给 rig 留"看镜头"的退路 */
  const gazeTarget = new THREE.Vector3();

  /** 门控用真实时间，不用夹过的 dt —— TTL 是 8 秒，不能被掉帧拉长 */
  let simT = 0;
  /** 最近一次门控帧的产出时刻（performance.now 毫秒）。位置反射算延迟用 */
  let lastGateMs = 0;
  let gateAcc = 0;

  /** 事件格式化：面板上要能一眼看出"什么时候发生了什么" */
  function fmtEvent(e) {
    const at = `${e.t.toFixed(1)}s`;
    switch (e.type) {
      case 'heard':
        return `${at}  ♪ 听见 ${e.id}（${e.distance.toFixed(1)}m，h${e.angle.h >= 0 ? '+' : ''}${e.angle.h.toFixed(0)}°）`;
      case 'entered_fov':
        return `${at}  → 进入视野 ${e.id} · ${e.visibility}`;
      case 'left_fov':
        return `${at}  ← 离开视野 ${e.id} · ${e.visibility}`;
      case 'approached':
        return `${at}  · 靠近 ${e.id} · ${e.distance.toFixed(2)}m`;
      case 'attention_shift':
        return `${at}  ◆ 注意 ${e.from ?? '—'} → ${e.to ?? '—'}`;
      default:
        return `${at}  ${e.type} ${e.id ?? ''}`;
    }
  }

  function loop(now) {
    const rawDt = (now - clock.last) / 1000;
    clock.last = now;
    // 切标签页回来会有巨大 dt，夹掉，否则动作会瞬移
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    simT += rawDt;

    /* ── 玩家代理：先走位 / 转身，门控才拿得到新的位置 ── */
    const typing = document.activeElement?.tagName === 'INPUT';
    room.update(dt);furniture.update(dt);
    body.update(dt, {
      enabled: !typing && !room.seated,
      approach:room.seated ? null : playerCup.approach || room.approach,
      // 转身用真实帧间隔（夹 0.25 防切标签跳变），移动平滑仍用夹过的 dt
      turnDt: Math.min(0.25, rawDt),
    });

    const idleSample = idleOn
      ? idle.update(dt,interactions.active && (rig.reach.active || rig.stance.state.stepping))
      : { bones: {}, blink: 0, saccade: ZERO_SACCADE, weight: 0 };
    // 语音按墙钟推进。低帧率时补上超过 50ms 的帧间隔，后台长暂停仍有上限。
    const playback = player.sample(player.dynamic ? Math.min(0.25, Math.max(dt, rawDt)) : dt);

    // 口型：只有「真的有声音出来」时才由语音门控，
    // 否则回退到文本时间轴 —— 没有音色的机器上也不能让嘴一直不动
    /* ── 口型：两条路，**不能混** ──
     *
     * ① lipsync 在说话（引擎报了逐词边界）→ 由它**独占**决定。
     *    `sample()` 返回 null 表示此刻该闭嘴（段间缝 / 已说完），
     *    这时不能退回估算轨 —— 两者的时间基不同（一个以"这句话开口"为 0，
     *    一个以"计划起点"为 0），混用会让嘴在两套偏移之间来回跳。
     * ② 否则回落到编译期那条估算轨（没有音色的机器上仍然有伪口型，
     *    比让嘴一直不动强）。语音门控只管这一条路。
     */
    const voiceGate = tts.supported && tts.enabled && tts.voiceCount > 0;
    let mouth;
    if (lipsync.active) {
      mouth = lipsync.sample();
    } else {
      mouth = playback.mouth;
      if (voiceGate && !tts.speaking) mouth = null;
    }
    const liveMouth = lipsync.active ? mouth : null;
    /* 记下这一帧真正送到 rig 的口型。F2 面板与 lipsync:e2e 都靠它 ——
     * 没有这个出口，"口型在不在动"只能靠肉眼看，测不了。 */
    lastFace = mouth && rig.availableExpressions.has(mouth.shape)
      ? { shape: mouth.shape, open: mouth.open, from: liveMouth ? 'lipsync' : 'track' }
      : { shape: null, open: 0, from: 'none' };

    // ── 输入侧有**自己的时钟**（performance.now），不跟 simT ──
    //
    // simT 累加的是 rawDt，而 rawDt 在加载 VRM / 切标签页回来时会跳几秒
    // （`dt` 夹了 0.05，simT 没有 —— 它要的是"感知时钟跟真实时间一致"）。
    // 实测：动作刚触发就撞上一次跳变，1.5 s 的 wave 在 498 ms 时被判成
    // "已经播完"，于是缓冲一帧都没攒到，识别永远是 none。
    // 门控可以容忍跳变（记忆该过期就过期），但**动作采样不行**。
    const inputT = performance.now() / 1000;

    playerCup.before(dt);
    const gesture = samplePlayer(inputT,dt);
    playerCup.after(dt);

    // ── S2：识别跟着**渲染帧**走，不跟着门控的 12.5 Hz ──
    //
    // 为什么分开：门控 12.5 Hz 是为了省射线（每 tick 15 条），但识别不需要射线，
    // 而且动作播完之后只留 0.35 s 的余量（pipeline.holdSec）。软渲染 3 fps 时
    // 这 0.35 s 里可能一帧都没跑 —— 实测就是"正面做 wave 永远认不出来"，
    // 而纯模块测试全绿，因为测试里帧率是假的、足够高。
    // 门控结果用上一帧的（落后 ≤80 ms），对"认动作"这种秒级的事完全够。
    if (perception && !frozen) {
      recognition = pipeline.observe({ candidates:OBSERVED_GESTURES, gateFrame: perception, entityId: 'player_1', now: inputT });

      // 认出来的结论要留住（理由见 lastHit 的注释）。
      //
      // 判据是 `reason === 'ok'`，不是"sem 非空"：识别器拒绝时 `sem` 是字符串
      // `'unknown'`（不是 null），拿非空当命中会把每一次"没认出来"记成一次认出 ——
      // 面板上会出现「上次认出：unknown · 0%」这种自相矛盾的行。
      if (recognition.reason === 'ok') {
        lastHit = {
          sem: recognition.sem,
          conf: recognition.conf,
          ambiguous: recognition.ambiguous,
          at: inputT,
          visibility: recognition.gate?.visibility ?? null,
        };
        /* 控制延迟的起点：**系统第一次知道他在做这个动作**的时刻。
         *
         * 不拿"他抬手"的时刻：那里面有人体运动时间（300 ms 上下），算进
         * 系统的账里会让指标永远不达标，而且改代码也没用（见 controlLatency.js）。
         * 只在 sem 变化时更新，同一个动作的后续帧不刷新起点。 */
        if (recognition.sem !== semAtFor) {
          semAtFor = recognition.sem;
          semAt = inputT;
        }
      } else if (recognition.sem !== semAtFor) {
        semAtFor = null;
        semAt = null;
      }

      /* 门控和识别用的是同一份 perception（上一帧的门控结果，落后 ≤80ms），
       * 所以反应、记忆、回想三者读到的 seen 是同一个值，不会互相打架。 */
      const entry = perception.entities.find((e) => e.id === 'player_1');
      const seenNow = !!entry?.seen;

      /* ── S3：每帧把观测写进工作记忆 ──
       *
       * 顺序是刻意的：
       *   ① observe  → seen 上升沿在这里结算出 pendingRecall
       *   ② reaction → 抢到话就 clearRecall() 让位（S2.5 优先，它更即时）
       *   ③ recall   → 只在没人抢话时读 pendingRecall
       * 反过来会让回想抢在反射前面，两句台词叠在一起被 TTS 打断成叠音。
       */
      memory.observe({
        now: inputT,
        seen: seenNow,
        visibility: entry?.visibility ?? null,
        heard: !!entry?.heard,
        distance: entry?.distance ?? null,
        recognition,
        lastHit: lastHitAgo(),
      });

      if(!busy && attachedEpoch==null)initiative.observeReaction(recognition);
      if(gesture?.active && waitEpoch!==gesture.epoch && recognition?.reason==='ok' &&
          !recognition.ambiguous && recognition.gate?.seen && recognition.gate.visibility==='clear' &&
          recognition.conf>=0.80 && recognition.frames>=6 && ['shake','nod','lean_back'].includes(recognition.sem)){
        waitEpoch=gesture.epoch;
        if(npcWait.active && attachedEpoch==null){
          npcWait.respond(waitSignal('',[recognition.sem]));
        }
      }
      let reactionFired = false;

      /* ── S2.5：把结论变成她身上的动作和台词 ──
       *
       * 看不见时状态机直接返回 null —— 那种沉默是设计，不是漏触发。
       */
      if (reactionOn) {
        const decision = reaction.update({
          now: inputT,
          seen: !!entry?.seen,
          visibility: entry?.visibility ?? null,
          recognition,
          gesture,
        });
        if (decision && (attachedEpoch == null || decision.epoch !== attachedEpoch)) {
          const played = playReflexPlan(decision);
          if (played) {
            reactionFired = true;
            /* 现场控制的唯一一条真数据：识别到她这个动作 → 她身体起手。
             * 只有"读到了语义"的反射才有起点；纯位置类的反应（走开了/靠近了）
             * 不记，免得把两种完全不同的时延混进一个 p50 里。 */
            if (semAt != null) controlLatency.record('reflex', (inputT - semAt) * 1000);
            // 同次重逢已用动作回应，清掉待播的回忆，避免重复表达。
            memory.clearRecall();
            lastReaction = {
              ...decision,
              label: played.label,
              text: played.text,
              /** 她这一反应里实际做了哪些动作，端到端验收要拿它验「回声」 */
              acts: played.plan.timeline.map((e) => e.sem),
              at: inputT,
            };
            ui.setBrainStatus(played.silent ? played.label : `${played.label} → ${played.text}`);
            recentEvents.push(
              `${inputT.toFixed(1)}s  ◆ ${played.label}${played.silent ? '' : ` → ${played.text}`}`,
            );
            if (recentEvents.length > 8) recentEvents.splice(0, recentEvents.length - 8);
          }
        }
      }

      /* ── 位置类反射：靠近 / 退开 / 看不清 ──
       *
       * 排在 S2.5 之后：手势识别是"她看懂了你在做什么"，位置变化只是
       * "你离得近/远"。同帧都成立时，先说看懂的那件，更具体的信息优先。
       *
       * `armed` 传的是仲裁结果而不是 true：她正在说话时你贴过来，这里
       * **不置标记**（proximity 内部会留着），等她说完、身体一空立刻后仰。
       * 直接吞掉是错的 —— 人不是"说话时被贴脸就永远不后仰"。
       *
       * 延迟起点是**阈值第一次被跨过**的那一刻（proximity 里的
       * crossedSince），不是"终于能动了"那一刻 —— 排队时间也是延迟。
       */
      if (reactionOn && !reactionFired) {
        const prox = proximity.update({allowClose:!furniture.phase&&!furniture.seated&&!embrace.phase && playerClosing(body,vrm.scene),
          now: inputT,
          seen: !!entry?.seen,
          distance: entry?.distance ?? null,
          occludedRatio: entry?.occludedRatio ?? 0,
          armed: director.canReact('reflex'),
        });
        if (prox) {
          const played = playReflexPlan(prox);
          if (played) {
            reactionFired = true;
            /* 延迟 = 阈值跨过的等待 + 门控快照的陈旧度。
             * 后一项是真实的：门控 12.5 Hz，一帧最长 80 ms —— 她"看见"
             * 的时候，人已经站在那儿最多 80 ms 了。不带这一项，
             * p50 会恒等于 0，看着完美其实什么都没测到。 */
            controlLatency.record(
              'proximity',
              prox.waitSec * 1000 + Math.max(0, performance.now() - lastGateMs),
            );
            lastReaction = {
              ...prox,
              label: played.label,
              text: played.text,
              silent: !!played.silent,
              acts: played.plan.timeline.map((e) => e.sem),
              at: inputT,
            };
            ui.setBrainStatus(played.label);
            recentEvents.push(`${inputT.toFixed(1)}s  ◆ ${played.label}`);
            if (recentEvents.length > 8) recentEvents.splice(0, recentEvents.length - 8);
          }
        }
      }

      /* ── S3：重新看见 → 把记得的事说出来 ──
       *
       * 触发条件在 recallTrigger 里（seen 上升沿 + 冷却 + TTL），这里只负责
       * 播放和记账。「大脑不在引擎里」：台词与动作全部来自 brain/recall.js。
       *
       * 注意 takeRecall 在 playRecallPlan **之前**调用：它是消费语义，
       * 播失败也不能留着下一帧再念一遍。
       */
      const rec = recallTrigger.update({
        now: inputT,
        seen: seenNow,
        recall: memory.pendingRecall,
        enabled: recallOn && !reactionFired,
      });
      if (rec) {
        /* 先问一句再消费：`takeRecall` 之后这条记忆就没了。
         * 拿不到身体（对话/反射正在用）就不消费，留着下一次"重新看见"再说。 */
        if (!director.canReact('recall')) {
          console.log('[recall] 让位：身体正被占用，这次不消费记忆');
        } else {
          memory.takeRecall(inputT);
          const played = playRecallPlan(rec);
          if (played) {
            lastRecall = {
              ...rec,
              label: played.label,
              text: played.text,
              acts: played.plan.timeline.map((e) => e.sem),
              at: inputT,
            };
            ui.setBrainStatus(`${played.label} → ${played.text}`);
            recentEvents.push(`${inputT.toFixed(1)}s  ◇ ${played.label} → ${played.text}`);
            if (recentEvents.length > 8) recentEvents.splice(0, recentEvents.length - 8);
          }
        }
      }
    }

    if (!frozen) {
      // 她看的是人，不是镜头。取 body.pos（脚底）+ 脸高 —— 和门控探针同一个点，
      // 否则会出现「视线看脸、可见性判胸口」两套基准，调试时对不上号。
      playerAvatar.rig.getHeadWorld(gazeTarget);
      if(furniture.phase==='walk')gazeTarget.copy(room.chair.localToWorld(new BodyMath.Vector3(0,.805,.21)));

      // 门控 → 头颈的意愿。用**上一帧**的感知结果（gate 在本帧稍后才跑），
      // 落后 80 ms；那点延迟远小于头颈自己 160 ms 的平滑，看不出来。
      const seenEntry = perception?.entities.find((e) => e.id === 'player_1') ?? null;
      const focusCup=intentScene.holder!=='none' && seenEntry?.seen && seenEntry.distance<=3.3;
      const headWant = furniture.phase==='scan'||furniture.phase==='lower' ? 0 : furniture.phase==='walk' ? .58 : focusCup ? 1 : attentionGateOn ? attention.update(seenEntry, dt) : 1;

      if (player.playing || busy) rig.reach.cancel(true);
      behaviorPlayer.update();
      cupControl.update(dt); embrace.update(dt);
      const w=npcWait.active;
      if(w){
        const job=cupControl.job;
        if(w.source==='transfer' && (job?.stage==='running' || job?.stage==='approach')){
          // 对准站位时继续举手。抓握控制器接管右臂后再退出等待姿势。
          if(job.stage==='running' && rig.reach.active)npcWait.end('开始交接',false);
        }else if(w.source==='initiative' && !initiative.snapshot().pending && !busy){
          npcWait.end('提议结束',false);
        }else{
          npcWait.inspect({id:intentScene.id,holder:intentScene.holder,distance:w.source==='transfer'?navigation.distance():seenEntry?.distance,
            clear:playerAvatar.visible && seenEntry?.seen && seenEntry.visibility==='clear'});
        }
      }
      const locked=interactions.active || rig.reach.active || cupControl.active ||
          intentScene.holder==='npc' || !!npcWait.active || player.playing && player.state.source!=='dialogue';
      const conversation=beats.mix(playback.gestureBones??{},dt,{
        idle:idleOn && !tts.speaking, talking:false,
        occupied:tts.speaking || !linked || interactions.active || rig.reach.active || cupControl.active ||
          intentScene.holder==='npc' || !!npcWait.active || player.playing && player.state.source!=='dialogue'
      });
      vrm.bodyLocked=locked || !!embrace.phase; const act=acting.frame(dt,conversation,idleSample.bones,playback.expressions,locked || !!furniture.phase || !!embrace.phase || directorIK.active);
      interactions.apply({
        dt,
        gestureBones: npcWait.mix(act.bones,dt),
        idleBones: act.drift,
        restHands: idleSample.restHands,
        expressions: act.exp,
        blink: idleSample.blink,
        mouth,
        gaze: playback.gaze,
        gazeTarget, headWant,
        saccade: idleSample.saccade,
        camera: stage.camera,
      }, seenEntry);

      /* 地面视野扇形：每帧跟着头转，不等 12.5Hz 的门控节拍。
       *
       * 为什么用 getHeadGaze 而不是 rig.frame.forward：门控的 self.forward
       * 就是这个函数的返回值。同一个函数，画的和判的才不会走偏；
       * 用身体朝向会出现「头转过来了、地上扇形还指着原方向」。
       *
       * 传自己的两个临时向量，别和下面 gate 那段的 eyeVec/gazeFwd 共用 ——
       * 共用会让门控读到被扇形改过的中间值（虽然这版不改分量，也不该赌）。
       */
      rig.getHeadGaze(fanEye, fanFwd);
      fovFan.update({
        forward: fanFwd,
        x: vrm.scene.position.x,
        z: vrm.scene.position.z,
      });
    }

    /* ── 感知：12.5 Hz，和渲染频率解耦 ── */
    gateAcc += rawDt;
    if (gateAcc >= GATE_PERIOD) {
      gateAcc = gateAcc % GATE_PERIOD;

      // 必须在 rig.apply 之后取 —— 头刚点过，眼睛和视线就都动了。
      //
      // 取的是 **getHeadGaze**（头颈转过之后的朝向），不是 frame.forward。
      // 这是"视野跟着头走"的全部实现：她转到哪，锥体就转到哪。
      // 换成身体朝向之后会出现「她把头转过去对着你、门控还念余光」——
      // 她的"看"和"她的视野"就成了两套坐标（2026-11-25 之前就是这个状态）。
      rig.getHeadGaze(eyeVec, gazeFwd);
      selfRef.eye.x = eyeVec.x;
      selfRef.eye.y = eyeVec.y;
      selfRef.eye.z = eyeVec.z;
      selfRef.forward.x = gazeFwd.x;
      selfRef.forward.y = gazeFwd.y;
      selfRef.forward.z = gazeFwd.z;

      const t0 = performance.now();
      const frame = gate.update(selfRef, [body.entity()], simT);
      const frameMs = performance.now() - t0;
      perception = frame;
      /* 门控帧的**产出时刻**（performance.now 口径）。
       * 位置反射的延迟要从这里算起，不是从"我们读到这一帧"算起：
       * 门控是 12.5 Hz，一帧最长 80 ms 就是她"看见"的陈旧度，
       * 那段时间是真实的系统延迟，藏起来指标就没意义了。 */
      lastGateMs = performance.now();


      for (const ev of frame.events) recentEvents.push(fmtEvent(ev));
      if (recentEvents.length > 8) recentEvents.splice(0, recentEvents.length - 8);

      // 小地图跟着同一帧走，不另取一次
      if (minimap.visible) {
        minimap.draw(frame, {
          positions: { player_1: { x: body.pos.x, z: body.pos.z } },
          wall: partition.visible
            ? {
                visible: true,
                position: partition.mesh.position,
                rotY: partition.mesh.rotation.y,
                width: partition.mesh.geometry.parameters.width,
              }
            : null,
        });
      }

      if (ui.el.debug.classList.contains('open')) {
        ui.setPerception(frame, {
          recentEvents,
          hz: 1 / GATE_PERIOD,
          frameMs,
          want: attentionGateOn ? attention.want : null,
          ...s2Extra(),
        });
      }
    }

    intentScene.update();
    if(playerGesture.held && intentScene.holder==='npc' && interactions.exchange.active)playerGesture.release();
    sceneReader.continuing(!document.hidden && fusionOn && !interactions.active && !playerCup.active
      ?perception?.entities.find(e=>e.id==='player_1'):null);
    drawCupActions();
    if(initiativeToggle.checked&&!embrace.waiting&&!furniture.seated&&!furniture.crouched&&!furniture.phase){initiative.update();syncNeed(initiative.snapshot().thirst);}
    interactions.draw();
    stage.render(dt);

    // 调试面板每 6 帧刷一次，别每帧都写 DOM
    if (ui.el.debug.classList.contains('open') && ++debugTick % 6 === 0) {
      const live = {};
      for (const [bone, axes] of Object.entries(rig.lastApplied)) {
        live[bone] = Object.entries(axes)
          .map(([a, d]) => `${a.slice(0, 3)}${d > 0 ? '+' : ''}${d}`)
          .join(' ');
      }
      live['动作时钟'] = (player.bodyMs / 1000).toFixed(2) + 's';
      live['活动动作'] = playback.activeTokens.length ? playback.activeTokens.join(' + ') : '—';
      live['进度'] = player.playing
        ? `${(player.elapsedMs / 1000).toFixed(2)} / ${(player.durationMs / 1000).toFixed(2)}s`
        : '空闲';
      live['眨眼'] = rig.availableExpressions.has('blink') ? (idleSample.blink ?? 0).toFixed(2) : '未绑定';
      live['语音'] = tts.speaking ? '说' : tts.enabled ? '待机' : '关';
      /* 现场控制的两格：身体现在归谁、反射延迟满不满足"当场"（≤500 ms）。
       * 拿不到样本时写「—」，别写 0 —— 0 ms 看起来像完美，其实是没测过。 */
      live['身体'] = arbiter.holder
        ? `${arbiter.holder.source} ${arbiter.holder.ageMs}ms`
        : '空闲';
      /* 响应两格分开写：手势反射（含 362 ms 识别确认）和位置反射
       * （阈值一跨就知道）是完全不同的两个数，平均到一起会互相掩盖。
       * 没有样本时写「—」，别写 0 —— 0 ms 看起来像完美，其实是没测过。 */
      live['手势反射'] = controlLatency.reflexLine() ?? '—';
      live['贴近反应'] = controlLatency.proximityLine() ?? '—';
      ui.setChannels(live);
    }

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);

  /* ── 自检：跑一遍 few-shot，确认词表和校验器没脱节 ── */
  runSelfCheck(rig);

  function playerEntry() {
    return perception?.entities?.find(e => e.id === 'player_1');
  }

  // 连续跟踪仅采本次入镜的新近骨骼。旧模型或后台页面不提供视觉输入。
  function sampleLinkedVision() {
    const now = performance.now() / 1000;
    return sampleVision({
      entry:playerEntry(), rendered:playerAvatar.visible && fusionOn && !document.hidden,
      recognize:() => pipeline.observeWindow({
        since:now - 1.5, until:now, now, gateFrame:perception, entityId:'player_1',
        candidates:OBSERVED_GESTURES, epochs:new Set([liveEpoch()]),
      }),
      expression:key => playerAvatar.vrm.expressionManager?.getValue(key),
    });
  }

  if (linked) connectPlayer({
    tracking:live, sample:sampleLinkedVision,
    demo,
    ready: () => !embrace.phase && !document.hidden && !frozen && !busy && !player.playing && !tts.speaking &&
      !playerGesture.playing && !playerCup.active && !interactions.active && !cupControl.active &&
      !ui.el.input.value.trim() && (!demo || brain.mode === 'mock'),
    responding: () => !!embrace.phase || busy || player.playing || tts.speaking,
    mode: () => brain.mode,
    // 已结构化的输入不再交给语 C 解析器，括号里的原话不触发操作。
    play: sendLine,
  });

  // 方便在控制台里手动调
  window.__npc = {
    interactions,
    get behavior() { return structuredClone(behaviorPlayer.last); },
    intentScene,playerCup,room,
    get initiative(){return structuredClone(initiative.snapshot());},
    get waiting(){return npcWait.snapshot();},
    get lastWait(){return structuredClone(npcWait.last);},
    get cupJob(){return structuredClone(cupControl.job);},
    get environment() { return senseWorld(lastGestureContext); },
    motion: interactions.motion,
    exchange: interactions.exchange,
    tracking: interactions.tracking,
    vrm,
    rig,
    player,
    brain,
    recorder,
    idle,
    stage,
    ui,
    body,
    playerAvatar,
    observation,
    playerVrm,
    gate,
    attention,
    pipeline,
    playerGesture,
    occluder,
    minimap,
    fovFan,
    /** 地面视野扇形开关。做刺激材料（S4 的 T2、calib:see）时必须关掉 ——
     *  一块蓝色地面会污染剪影与像素差，被试看到的也不该是调试图层。 */
    setFovFan(on) {
      fovFan.setVisible(!!on);
      uiCtl.setFovGroundToggle(!!on);
      return fovFan.visible;
    },
    partition,
    send: handleSend,
    /**
     * 开关「门控驱动转头」（S1c）。
     * 关掉 = S1b 行为：无条件转。这是最省事的反证 ——
     * 同一条走位路径，开与关的差别就是"有感知"和"只有几何"的差别。
     */
    setAttentionGate(on) {
      attentionGateOn = !!on;
      if (!attentionGateOn) attention.reset();
      return attentionGateOn;
    },
    get attentionGateOn() {
      return attentionGateOn;
    },
    /** 最近一次识别结果（含"谁拒绝的"：门控 or 识别器） */
    get recognition() {
      return recognition;
    },
    /** 最近一次真的认出来的动作（含 ageSec）。`none` 不会把它冲掉 */
    get lastHit() {
      return lastHitAgo();
    },
    /** 最近一次她给出的感知反应（含台词与 ageSec）。看不见时不会被写入 */
    get lastReaction() {
      return reactionAgo();
    },
    /**
     * 控制延迟统计：`{ n, p50, p90, ok, okRate, bySource }`
     *
     * 控制台里按几下 1–5，再敲 `__npc.latency()` 就能看到"反射 p50 / 达标比"。
     * 判据只看 reflex 那一段（≤500 ms），dialogue 那 2 s 是模型决定的。
     */
    latency() {
      return controlLatency.stats();
    },
    /** 身体占用现状与记账：谁拿着、抢了几次、谁被拒了几次 */
    arbiter() {
      return arbiter.stats();
    },
    /**
     * 她自己的本体感觉快照（就是回灌进 prompt 的那一份）。
     *
     * 控制台里敲 `__npc.self()` 能看到 `playing / tokens / last.outcome`。
     * 注意它和 `latency()` 不一样：这是**当下**，不是累计统计。
     */
    self() {
      return player.state;
    },
    /**
     * 位置类反射的内部状态（阈值滞回 + 冷却）。
     *
     * `__npc.proximity()` 能看到 `inClose / inAway / inBlocked` 三个标记：
     * 它们在"已经触发过、还没退回安全距离"期间是 true —— 这就是滞回，
     * 也是"她后仰一次之后不会一直后仰"的原因。
     */
    proximity() {
      return proximity.state;
    },
    /**
     * 口型跟随的内部状态。`segments` 是已坐实的口型段数 ——
     * 正常情况下它应该接近"这句话的字数"，为 0 说明引擎没报边界
     * （那就退回编译期那条估算轨，画面不会坏，但会偏）。
     */
    /** 最近一帧的口型：shape / open / 来源（lipsync=事件驱动，track=估算轨） */
    face() {
      return { ...lastFace };
    },
    lipsync() {
      return {
        active: lipsync.active,
        text: lipsync.text,
        segments: lipsync.segments.length,
        stats: lipsync.stats,
      };
    },
    /** 星形平面口型表的懒加载账本：加载了几片、几个字没赶上先猜了 */
    visemeExt() {
      return visemeExtStatus();
    },
    /**
     * 手动打断：把正在说的、正在演的、正在嗯的一次收干净。
     * 与"玩家又发一句"走的是同一条路（`play/interrupt.js`），只是来源记作 manual。
     * @returns {{did:boolean, reason:string, before:object}}
     */
    interrupt(reason = 'manual') {
      roleplay.stop();
      initiative.clear();
      turns.invalidate();
      busy = false;
      cupControl.cancel();
      playerCup.cancel();
      npcWait.end('手动打断');
      behaviorPlayer.stop('手动打断');
      embrace.cancel();return interrupt.run(reason);
    },
    /** 上一次被掐断的台词（peek，不取走；调试用） */
    cut() {
      return interrupt.last();
    },
    /** 此刻"会不会被打断"的四项快照（不产生副作用；排查 e2e / 状态栏用） */
    bargeSnapshot() {
      return interrupt.snapshot();
    },
    /** 打断账本：掐过几次、谁掐的、每次掐的时候她在干嘛 */
    bargeStats() {
      return {
        ...interrupt.stats(),
        events: interrupt.events,
        turns: { current: turns.current, opened: turns.opened },
      };
    },
    /**
     * 开关「感知反应」。关掉 = 退回只看 F2 面板的状态，
     * 开与关的差别就是「她有没有把看见的东西表达出来」。
     */
    setReaction(on) {
      reactionOn = !!on;
      reaction.reset();
      motion.clearGesture();
      uiCtl.setReactionToggle(reactionOn);
      return reactionOn;
    },
    get reactionOn() {
      return reactionOn;
    },

    /* ── S3 记忆 / 回想 ── */
    /** 工作记忆实例（可 observe / pushTurn / snapshot / contextLines / reset） */
    memory,
    /** 结构化快照：轮次 / 上次看见 / absence / 待回想 / TTL·tau */
    get memoryState() {
      return memory.snapshot(memory.now());
    },
    /** 真正喂进 system prompt 的那几行，端到端用它验「记忆进了上下文」 */
    get memoryLines() {
      return memory.contextLines(memory.now());
    },
    /** 最近一次回想（含台词与 ageSec） */
    get lastRecall() {
      return recallAgo();
    },
    /** 开关「记得刚才」。关掉 = 她只活在当下（用于 A/B 反证） */
    setRecall(on) {
      recallOn = !!on;
      recallTrigger.reset();
      memory.clearRecall();
      uiCtl.setRecallToggle(recallOn);
      return recallOn;
    },
    get recallOn() {
      return recallOn;
    },
    get recallState() {
      return recallTrigger.state;
    },

    /* ── S3.5：对白配动作 / 断句窗口 ── */
    /** 窗口状态机本身（可 begin / end / cancel / reset） */
    turnWindow,
    get lastTurnWindow() {
      return lastTurnWindow;
    },
    /** 最近一次区间结论（含 segments / seenRatio / candidates / certainty） */
    get lastGestureContext() {
      return lastGestureContext;
    },
    /** 最近一回合的完整融合记录（含「有没有真的进 prompt」） */
    get lastFusion() {
      const e = recorder.entries[recorder.entries.length - 1];
      return e?.fusion ?? null;
    },

    /* ── S6：当下的方位 ── */
    /**
     * 最近一回合喂进 prompt 的那份观测（tier / bearing / distance / heard / line）。
     * 和 lastGestureContext 并排：一个管"你做了什么"，一个管"你在哪"。
     */
    get lastPresence() {
      return lastPresence;
    },
    /** 现在这一帧如果立刻说话，会写进 prompt 的那一行（不推进回合） */
    get presenceLine() {
      return presenceOf(perception, { entityId: 'player_1' })?.line ?? null;
    },
    /** 开关。关掉 = 一句话只按文字理解，留作 A/B 反证 */
    setFusion(on) {
      fusionOn = !!on;
      turnWindow.cancel();
      attachments.clear();
      lastTurnWindow = null;
      lastGestureContext = null;
      uiCtl.setFusionToggle(fusionOn);
      return fusionOn;
    },
    get fusionOn() {
      return fusionOn;
    },
    /** 测试用：按给定区间重算一次，不占用对话回合、不写面板 */
    observeWindow(since, until) {
      return pipeline.observeWindow({
        since,
        until,
        now: until,
        gateFrame: perception,
        entityId: 'player_1',
        candidates: OBSERVED_GESTURES,
      });
    },
    /**
     * 开关「玩家人形」。关掉 = 退回胶囊时代（把「胶囊线框」勾上），
     * 用来验证：多出来的这具人形不改变门控/识别的任何一个数值。
     */
    setHuman(on) {
      playerAvatar.setVisible(!!on);
      uiCtl.setHumanToggle(!!on);
      return playerAvatar.visible;
    },
    get humanOn() {
      return playerAvatar.visible;
    },
    /** 反射触发器内部状态，排查「她怎么又不说话」时用 */
    get reactionState() {
      return reaction.state;
    },
    /** 直接让玩家做一个动作（测试用，等价于按数字键） */
    playGesture(token) {
      return playerGesture.play(token, performance.now() / 1000);
    },
    /** 最近一帧感知结果（和面板上看到的是同一份） */
    get perception() {
      return perception;
    },
    /** 把当前感知帧打到控制台，排查"她到底看没看见"最快的方式 */
    peek() {
      if (!perception) return null;
      const f = perception;
      console.table(
        f.entities.map((e) => ({
          id: e.id,
          visibility: e.visibility,
          seen: e.seen,
          attended: e.attended,
          dist: +e.distance.toFixed(2),
          h: e.angle.h,
          v: e.angle.v,
          sal: e.salience,
          conf: e.confidence,
          heard: e.heard,
        })),
      );
      return f;
    },
    /** 冻结/解冻主循环（排查问题、做静止对照时用） */
    setFreeze(v) {
      frozen = !!v;
    },
    /**
     * 冻结/解冻 idle（呼吸 / 眨眼 / 视线微跳）。默认开。
     * 关掉 = 只有手势在动，用于做 2AFC 刺激：两版之间不该有眨眼相位差。
     */
    setIdle(on) {
      idleOn = !!on;
      return idleOn;
    },
    get idleOn() {
      return idleOn;
    },
    /** 回到 VRM 的规范静息姿态（T-pose），用于对照「是我的旋转错了还是模型就这样」 */
    tpose() {
      frozen = true;
      vrm.humanoid.resetNormalizedPose();
      if (vrm.expressionManager) vrm.expressionManager.resetValues();
      vrm.update(1 / 60);
    },
    /** 直接播一个计划（调试用）：__npc.playPlan({...}) */
    playPlan(raw, { motion = true } = {}) {
      const v = validatePlan(raw, { availableExpressions: rig.availableExpressions });
      if (!v.ok || !v.plan) {
        console.error('计划不合法', v.errors);
        return v;
      }
      const c = director.prepare(v.plan, { legacy: !motion });
      director.start(c, 'manual');
      ui.setPlan(v.plan, v, { source: 'manual', compiled: describeCompiled(c) });
      return { v, c };
    },
  };
}

/**
 * 启动自检：把提示词里的 few-shot 全部过一遍校验 + 编译。
 * 如果这里报错，说明词表、schema、提示词三者已经不一致了。
 */
function runSelfCheck(rig) {
  for (const fs of FEW_SHOT) {
    const v = validatePlan(fs.plan, { availableExpressions: rig.availableExpressions });
    if (!v.ok || v.warnings.length) {
      console.warn('[selfcheck] few-shot 计划有问题：', fs.user, v.errors, v.warnings);
    }
    if (v.plan) {
      const c = compilePlan(v.plan, { availableExpressions: rig.availableExpressions });
      if (c.warnings.length) {
        console.warn('[selfcheck] 编译警告：', c.warnings);
      }
    }
  }
  console.log('[selfcheck] few-shot 已校验');
}

main().catch((e) => {
  console.error(e);
  const ui = createUI();
  ui.bootError('启动失败', String(e?.stack ?? e));
});
