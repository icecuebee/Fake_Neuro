# 代码地图

[如何启动](../README.md) · [研究记录](../docs/README.md) · [验证入口](../scripts/README.md)

## 从一句「（递杯）给你」找代码

| 步骤 | 要回答的问题 | 关键文件 |
| --- | --- | --- |
| 入口 | 输入、渲染、对白和每帧更新在哪汇合 | [main.js](main.js) · [界面](ui.js) · [场景](stage.js) |
| 玩家动作 | 哪些备注能识别，怎样带动玩家模型 | [语 C 解析](play/roleplay.js) · [动作输入](play/gestureInput.js) · [玩家骨骼](play/playerAvatar.js) |
| 观察 | 能否看清手，上一秒发生了什么 | [可见性](perceive/gate.js) · [骨骼读取](perceive/jointReader.js) · [识别流程](perceive/pipeline.js) · [物体上下文](perceive/environment.js) |
| 判断 | 玩家想给还是想要，NPC 愿不愿意接 | [决策入口](brain/index.js) · [伸手意图](brain/handIntent.js) · [交接决策](brain/cupDecision.js) · [自主边界](brain/cupAgency.js) |
| 表达 | 心态和意图如何变为合法的动作计划 | [心态延续](brain/continuity.js) · [可选行为](plan/behavior.js) · [校验](plan/validate.js) · [动作编译](compile/compile.js) |
| 交互 | 谁持杯、是否继续等待、如何就位 | [物体状态](interaction/intentScene.js) · [交接进度](interaction/cupControl.js) · [NPC 走位](interaction/npcApproach.js) |
| 身体执行 | 脚怎么站，手是否真的够到了杯把 | [体型](avatar/bodyProfile.js) · [接触规划](play/contactPlan.js) · [站姿](play/reachStance.js) · [抓握](play/grasp.js) · [交接执行](play/exchangeLab.js) · [骨骼写入](play/rig.js) |

## 新的 interaction 目录

这里集中放置跨越多个画面或多轮对话的交互状态。原来在 `src/play/` 查找下列文件时，请改到 `src/interaction/`。

| 文件 | 修改它的时机 |
| --- | --- |
| [behaviorPlayer.js](interaction/behaviorPlayer.js) | NPC 选了行为，但没有按时启动或结束 |
| [initiative.js](interaction/initiative.js) | 调整主动发起的时机、冷却、玩家答复。提议内容在 [brain/initiative.js](brain/initiative.js) |
| [sustainedPose.js](interaction/sustainedPose.js) | 双方保持或释放手臂姿态 |
| [npcWait.js](interaction/npcWait.js) | NPC 等待回应、暂停、超时收回 |
| [intentScene.js](interaction/intentScene.js) | 杯子位置、持有人、交接提交与台座 |
| [playerCup.js](interaction/playerCup.js) | 玩家主动从台座拿杯或放杯 |
| [cupControl.js](interaction/cupControl.js) | 对白后何时进入交接、取消和收尾 |
| [npcApproach.js](interaction/npcApproach.js) | NPC 走近对方、计算相对站位、受阻和返回 |

## 调试顺序

先看 F2 的动作识别，再看意图与 NPC 选择，最后看站位、动作进度和杯子归属。若界面已经显示「本轮未确认伸手」，先查感知窗口。若已经「确认握稳」却未换手，再查接触条件和持有人更新。

[人设](../prompts/persona.json)、[模型载入](avatar/load.js)、[语音](play/tts.js)、[口型](play/lipsync.js)、[日志](log/recorder.js)分别维护。页面入口仍负责连接各模块，这次保留了原有调用顺序。
