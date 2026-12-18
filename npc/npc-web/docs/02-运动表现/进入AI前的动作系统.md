> [阶段目录](../README.md) · 本文记录当时的版本。当前操作见[使用说明](../../README.md)，代码路径从 npc-web 目录算起。

# 接入 AI 前的动作系统

2026 年 12 月 13 日 · [心态辨认练习](../../reports/pre-ai-02/辨认.html) · [同节拍六宫格视频](../../reports/pre-ai-02/expression.webm) · [五款模型回归结果](../../reports/pre-ai-03/verification.log)

## 先看一次动作

可以直接用浏览器打开辨认练习。先独立观察 A 到 F，提交后再看设定。答案可重复，也可以选看不出。页面只做本地对照，关闭后不保存，视频已同步慢放。

六个角色使用同一款模型、同一目标和相同的伸手、停留、收手时长。为了单独看姿态，录制时关掉待机和随机反射，使用最高心态强度。正式运行时保留心态对动作时长的影响。测试能检查身体运动是否有差异，仍需人来判断这些差异能否准确传达心态。

## 这次改了什么

1. [待机](../../src/play/idle.js)在任务中减小身体摇摆和视线微跳，任务结束后逐渐恢复。左右肩随呼吸错开，空闲手指保持不同程度的微屈。主动手势和抓握拥有优先权。视线目标先转向，头颈随后跟进。测试读取视线目标和头颈角度，不能保证每款模型都有可见的眼球动画。
2. [心态参数](../../src/play/motor.js)沿用已有的开放、活力、紧张、犹豫和疲惫特征。[姿态计算](../../src/play/posture.js)据此调整肩颈和空闲手的方向。靠近地面时逐渐让出控制权给膝部避让。目标手继续接受抓点和骨长约束。两手都忙时不会拿其中一只做额外表演。
3. [统一指令入口](../../src/play/motionPort.js)接收动作，检查参数、占用状态和任务编号，将请求交给已有的伸手、追踪或交接控制器执行。[每帧更新](../../src/play/interactionLab.js)在骨骼回写和实际接触检查后再更新执行结果。旧的 F2 试演保留，可作为对照。

## 调用方式

项目页面载入模型后，入口是 `window.__npc.motion`。下面的 JavaScript 可在页面开发者工具中使用。普通试演仍然可以在 F2 面板完成。

```js
const motion = window.__npc.motion
const request = motion.submit({
  action: 'give', prop: 'cup', side: 'right',
  mind: 'hesitant', intensity: 0.8
})
console.log(request)
```

返回的 `ok` 只代表请求被受理。可读取 `motion.state` 查看当前阶段，`motion.events` 保存最近 64 次状态变化。等 `status` 为 `waiting` 后再调用 `motion.respond(request.id, true)` 确认，或者传入 `false` 拒绝。任务编号防止上一轮的迟到回应改变新任务。

| 动作名 | 意图 | 可选设置 |
| --- | --- | --- |
| reach | 按身体朝向伸手 | 必填 forwardCm，可加 outCm、heightCm、style |
| move | 从指定高度搬到目标台 | prop、scale、height |
| give / receive | NPC 递给玩家 / NPC 从玩家接过 | prop、scale |
| shake / highFive | 握手 / 击掌 | 等待确认 |
| followHand | 跟随可见的玩家右掌 | seconds |
| followBall | 跟随自动移动的小球 | seconds |
| transferBall | 按已有追踪流程把球移到高台 | 使用场景台面 |

- 每次只运行一个任务。side 选择 NPC 使用的手或双手动作的取物方向。默认右手。物品可选 cup、box、ball。scale 范围 0.8 至 1.2。height 可选 standard、chest、waist、thigh、knee、floor。
- 伸手相对肩部定位，距离单位为厘米。forwardCm 取 1 至 200，outCm 取 −100 至 100，heightCm 取 −150 至 150。正值为向前、向外、向上。数值合法仍可能够不到。style 支持 natural、up、down。
- mind 和 intensity 只影响本次任务。省略心态则沿用已有的手动预览或对白心态。完整参数见 `motion.capabilities`。不接受直接改骨骼的任意字段。
- 状态含任务编号、动作、阶段、耗时、持有者与误差。gapMm 以毫米为单位，含义取决于动作，例如掌面与抓点之间的距离。反馈状态有 running、waiting、completed、failed、cancelled。
- 提交失败看 reason 和 field。busy 表示身体被占用，invalid 表示参数无效，unavailable 表示当前控制器无法启动。执行失败的原因包括 limited、protected、declined、response_timeout、occluded、player_left、target_lost 和 out_of_range。明确拒绝与看不见手掌分开记录。双人任务在等回应 12 秒后结束。可通过 `motion.cancel(request.id)` 主动撤回。
- 该入口使用现有本地试演场景。双人交接会布置两具模型并在确认后驱动对侧，结束时清理临时道具，反馈记录清理前的持有者。跟随玩家手掌读取可见骨骼。当前没有把玩家沉默推断为拒绝，没有接入新的模型调用、长期物品状态或自动行为决策。现有对白可以打断动作，统一入口尚不负责把任意新任务与正在播放的对白并发编排。

## 阶段备份

下列分支均在本地，按表中顺序构成一条可追溯的提交链。原工作区继续在 main 上保留完整修改。分支从原 HEAD 的树开始，仅更新 npc-web 的代码、脚本、说明和相应测试记录，未将其他目录的未提交修改一起归档。API 配置、依赖和 VRM 模型仍在本机原位置。备份不含个人密钥。恢复时请保留这些本地资源。

| 分支 | 可以回到的位置 |
| --- | --- |
| codex/pre-ai-00-baseline | 本次开始前，已完成受力表现 |
| codex/pre-ai-01-life | 生命感和视线协调完成 |
| codex/pre-ai-02-expression | 心态动作与等速对照完成 |
| codex/pre-ai-03-ready | 统一调用、反馈和总回归完成 |

要单独查看某版，可在仓库根目录执行 `git archive --format=zip --output=pre-ai-life.zip codex/pre-ai-01-life -- 交互侧/npc-web` 导出源码。替换分支名和输出文件名即可查看其他阶段。避免在有未提交修改的工作区直接切换版本。

## 验收记录

五款模型的哈希值在三阶段前后保持一致。总回归含 25 种模型配对、1090 项交互与搬运、240 项定点伸手、60 项追踪和 7 种缺骨情况。原有平衡、加减速、顺序、姿态、受力以及新加的生命感、心态等速对照、指令接口均已通过。E 的 11 项表情通道仍未绑定，测试验证了缺失信息能如实上报。没有进行真实用户的辨认率统计。

[基础套件与构建](../../reports/pre-ai-03/regress-final.log) · [阶段一的测量](../../reports/pre-ai-01/model-life.json) · [阶段二的等速对照](../../reports/pre-ai-02/model-expression.json) · [整合版的指令反馈](../../reports/pre-ai-03/model-port.json)

另有本地源码压缩包，位于项目根目录的 `_handoff/AI前阶段备份-20261213/`。每个压缩包内都有独立的 npc-web 目录。整合版包含辨认视频和测试记录，历史版本的模型资源和旧演示仍需使用原项目目录中的文件。

## 复测

| 本地命令 | 覆盖内容 |
| --- | --- |
| npm run models:life | 五款模型、两种帧率，待机、视线、拿杯与恢复 |
| npm run models:expression | 五款模型、六种心态，相同时间到达和归位 |
| npm run models:mind | 原有五种心态的自然节奏、伸手、取放和交接 |
| npm run models:port | 五款模型、15 种任务结果以及无效参数、互斥和过期编号 |
| npm run models:regress | 重新生成并校验全套五模型数据 |
| npm run models:verify | 校验 reports 内已有记录 |
| npm run regress | 运行项目基础套件与生产构建 |

在 npc-web 中用 PowerShell 重录对照的命令如下。保持演示顺序与辨认页一致。

```powershell
$env:MATRIX_DIR = 'reports/pre-ai-02'
node scripts/model-expression.mjs --video
Remove-Item Env:MATRIX_DIR
```
