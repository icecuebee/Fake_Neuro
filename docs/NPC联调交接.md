# 2026-12-19 · NPC 联调交接

**合并多人客厅前先读 [多人客厅接手指南](多人客厅接手指南.md)**。包含触发方式、输入与骨骼执行顺序、进食状态及回归命令。请按实际位移、姿态和物品状态验收 API。

## 先读这里

> 2026-12-21 更新。以下分支信息对应旧基线。后续接手请优先阅读 [多人 API 骨骼控制器与座位交接](NPC进度.md)。多人 API 曾出现有台词却无动作的问题，合并前请运行 npm run api-motion:e2e，确认动作控制器实际执行。

交接分支为 icecuebee/Fake_Neuro 的 dev-player，NPC 源码基线为 origin/dev-npc 的 fd5ecf0363cff9ff1d6f90cd7f42816020248cf7。main 可能尚未合入双方的工作。不要重置自己的 dev-npc，不要把 .tmp 当源码提交。

如果你在另一位开发者的电脑上，先读 AGENTS.md、docs/开发进度.md、docs/接口变更记录.md、shared/API.md 和模块说明，检查 git status -sb、git remote -v、git fetch origin 和 git log。建议从当前仓库开独立工作树复现，路径已存在时另选新名字。

~~~powershell
git fetch origin
git worktree add --detach ../Fake_Neuro-preview origin/dev-player
Set-Location ../Fake_Neuro-preview
python -B tools/prepare_npc.py
.\无摄像头启动NPC.bat
~~~

Windows 需要 Git、能运行 python 的 64 位 Python 3.12、Node.js 24 和 npm。首次安装需要网络。无相机模式支持输入文字，不需要麦克风许可就能测试动作。F2 为 Mock，F3 配置自己的 API。联调窗口为 http://127.0.0.1:4180/?cam=realsense&joint=1&voiceOnly=1，NPC 在 5178。原来的 一键启动NPC.bat 用 RealSense，另开 8091。切换模式或改动服务端注入代码后，先用 Ctrl+C 退出旧启动窗口，否则启动器可能复用旧服务。修改玩家前端后在 avatar-mocap 目录执行 node handoff/build.mjs --preview。

## 哪些文件才会生效

1. tools/prepare_npc.py 从固定提交提取 npc/npc-web，在 .tmp/npc-fd5ecf0 中应用 tools/npc-panels-fd5ecf0.patch，再从仓库已有资源复制两具 VRM。不会修改另一位开发者的分支。旧副本存在时会保留其中的改动。要复验干净版请另开工作树。
2. tools/live-preview.py 安装缺失依赖，调用 tools/joint-npc.mjs。这个 Vite 插件在加载时改写模块。只看原仓库的 src/main.js 或直接启动原版 npm 项目会缺少功能。补丁包含早期联调的 UI、场景、语音和杯子等改动，后续控制器单独在 tools 下。补丁不含本机专用的临时 start-link.cmd 跳转，统一走根目录入口。
3. avatar-mocap/handoff/main.tsx、auto-send.tsx、stage.tsx 负责合并窗口、采集一轮、等待回复、转发按键和玩家模型。tools/joint-receiver.js 负责玩家的 VRM 实时映射。保留个人姿势、麦克风和本地设置的代码，个人数据不进库。
4. 4180 用 NPC-Link-v1 的嵌入式 Python 与 handoff/server.py。发布快照只同步了运行所需的服务和相机启动修正。语音入口见 avatar-mocap/tools/local_voice.py、tools/install-voice.py、tools/favorite-voice.mjs。IndexTTS 等大模型、个人收藏音频、密钥和本机缓存不在 Git 中，未部署的音色不能保证和原电脑一样。先用文字验证。

## 当前控制链

| 能力 | 入口和边界 |
|---|---|
| 表演 | tools/npc-performance.mjs 对接真正出声、字边界和打断，叠加表情、头部、手势，避开占用中的手 |
| 自身动作 | tools/body-director.mjs 扩展 utterance.body，约束左右手、目标、手型、空间坐标，求解肩肘腕指及腿部。面部位置为骨骼估计 |
| 双人动作 | tools/interaction-plan.mjs 解析 who=player、target、side、hand 或 foot、shape、path、hold、repeat、approach、distance、move、wrap。最多四步。tools/npc-embrace.mjs 管理接近、绕行、执行、松开、后退和测量，玩家主动向 NPC 走近才触发贴近反射 |
| 时序 | tools/turn-order.mjs 读取 utterance.execution。decision 为 act、ask 或 decline。order 为 before、during、after 或 split。split 在动作结束后播放 after，wait 等下一轮。拒绝或询问时不执行双人动作。普通闲聊保留流式 |
| 环境与姿态 | tools/room-motion.mjs 将椅子加入白名单，检测视野、遮挡与占用，转头或转身寻找并绕行。直接的椅子与蹲起指令走本地流程。模型也可单独发 who=scene、target=chair 或 posture 的动作 |
| 步态 | 同文件的 steer 和 walkingFeet 处理弧线转向、速度预测落脚、支撑脚锁定与重心。普通 walk 使用新周期，伸手抓握保留原求解。玩家自动接近也可边走边转。原始 reachStance.js 通过 Vite 运行时注入 |

HTTP v1 没有增加必填字段。不要把 NPC 模型输出的 execution 或 body 当作玩家端事件内容。前端和 NPC 的本机 postMessage 另有来源检查。

## 明天先验证

- 说“蹲下”，等两秒确认保持，再说“半蹲”“站起来”“蹲一下再站起来”。检查脚底滑动、膝盖方向、躯干前倾和回正。
- 说“坐到椅子上”，再说“蹲下”“站起来”。椅子应在起身后释放。隐藏或遮挡、已占用时应有明确反馈。
- 说“走到我的身后”，看绕弯有没有停步和转身倒退。再测玩家向前移动与 NPC 自己接近时的区别。
- 说“摸一下我的头”“左手指一下自己的右眼”“抱我一下”“杯子给我”。F3 单独确认询问理由时不会提前执行动作，第二句在动作结束后再播放。测试时不要使用别人的 API Key。

在项目根目录运行以下命令。前两端依赖由首次启动装好。Node 的同步模块钩子测试推荐使用 24。只跑原脚本会绕过部分运行时修改。

~~~powershell
$n = '.tmp/npc-fd5ecf0/npc/npc-web'
python shared/test_contract.py
node tools/check-room-motion.mjs $n
node --import ./tools/room-test-hook.mjs tools/check-embrace.mjs $n
node --import ./tools/room-test-hook.mjs tools/check-body.mjs $n
node tools/check-turn-order.mjs $n
node tools/check-npc-performance.mjs $n
Push-Location $n
node --import ../../../../tools/room-test-hook.mjs scripts/check-room-vrm.mjs
npm.cmd run link:check
Pop-Location
Push-Location avatar-mocap
node tools/test-wrist.mjs
npm.cmd run test:semantics
npm.cmd run build
node handoff/build.mjs --preview
Pop-Location
~~~

## 已验证与未解决

本轮已用固定 Git 基线在新隔离目录重建 NPC、安装依赖并跑双模型测试。已测蹲下后保持 120 帧、半蹲、起身和坐蹲切换，以及座位遮挡、双人互动、动作顺序、递杯和玩家构建。使用模拟 API 回包，没有用真实付费接口验证所有语句。骨骼数据通过不代表画面观感已验收。没有全场景寻路、衣物碰撞或动作捕捉数据库。

接手优先级为在正常帧率和低帧率录制转弯及制动，观察脚底漂移和骨盆起伏。再把本地补丁和 Vite 注入按模块迁入 dev-npc 源码。先在独立工作树检查 git apply --check，再移植，不要在已打补丁的副本上重复应用。迁移后逐项移除对应注入并跑相同测试。若 dev-npc 有新提交，请先比较基线差异。不要直接覆盖对方代码或强推。

设计参考包括 [Ubisoft GDC 轨迹与姿态匹配](https://www.gdcvault.com/play/1023280/contactUs) 和 [运动位移及足部锁定](https://theorangeduck.com/page/code-vs-data-driven-displacement)。实现使用程序化 IK，没有复制游戏动作资产。
