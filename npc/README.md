# NPC 交互端

[网页项目](npc-web/README.md) · [测试与进度](../docs/NPC进度.md) · [公共事件协议](../shared/API.md)

## 真人多人联调

Windows 双击 [start-social.cmd](start-social.cmd)。沿用下方正式联调的依赖、专用浏览器和 4180 / 5178 服务，可在没有摄像头时先打字。第一次使用请让启动窗口完成依赖安装和构建。体验时只保留一个接收玩家输入的联调标签页，避免多个窗口分别回应同一条事件。

1. 点右侧「自主交流关」切换到「自主交流开」，留在前台约 6 秒。两人会尝试发起对话、接话或互动，每轮最多 6 句，也可能休息。空闲时本地模拟约隔 14 秒再次尝试，API 模式约隔 35 秒。输入框有未发送文字、设置对话框打开或页面在后台时不会开启新一轮。点「结束交谈」只停当前一轮，关闭「自主交流」可一直暂停。
2. 按「声音与模型」设置声音。默认两人分别使用本地 03、05，点击场景以启用浏览器声音。原收藏音色需要个人资源，云端茉兔需单独开启。右侧可点名或选择对谁说。左侧「听一轮」录制并转写，建议避免扬声器回录。摄像头和麦克风由你操作。
3. 点左侧「开启普通摄像头」并允许访问，正对镜头，上半身入镜。右侧显示「真人跟踪」时，试着挥手。每个 NPC 按自己的视野判断同一个玩家模型。失去跟踪时回到键盘控制。屏风、座椅、漫画气泡及两套布局均保留。
4. 需要真实模型时，在「声音与模型」核对原联调页保存的兼容 OpenAI 的服务地址、模型名和密钥，点击「启动 API」。这会向该服务发送台词、角色自己的观察及上下文。按角色分别请求，自动聊天也可能计费。角色由各自的大脑生成通过原有校验的动作计划。启用 API 后，坐蹲与杯子定位等确定性操作仍走场景规则。刷新或切换场景后默认暂停 API 和自主交流。请勿提交配置。
5. 只需语音时在 npc 目录运行 `python start-joint.py --lounge`。连接 RealSense 后先退出普通相机服务，再运行 `python start-joint.py --lounge --camera`。页面参数 `scene=lounge` 仅切换联调页内嵌的 NPC 地址。原启动脚本不带此参数，仍使用单人入口。多人页的「切回单人」只影响当前内嵌页。

### 试试参与互动

- 保持「对话」选项，点「让她们聊聊」仍可单独体验一问一答。选择「走近」「递杯」「握手」或「击掌」，点「发出邀请」。两人会分别判断意愿。把鼠标停在人物状态卡上可以查看原因。要试握手或击掌，可先点杯子旁的「左桌」让两人空手。
- 选两个人一起听，输入「停下」会中断互动，听到的人会保持距离。输入「继续」解除这个限制。也可以点名打断，例如「小屿，你觉得呢？」。说话、挥手和动作都通过原有联调入口。听不见、看不清、坐着或通路被挡时，可能不会回应或完成动作。
- 目前用场景规则决定接触和递杯，普通对话可接大模型。杯子要等接收方握稳才换手。走位适配当前两套房间，遇阻会停止，不会绕过任意障碍。

在 npc/npc-web 运行 `npm run peer:check` 测试决策，`npm run peer:e2e` 用独立浏览器测试连续互动、打断及双人接触。依赖与原同窗一致。运行多人联调后，在 npc/npc-web 用 `npm run social:e2e` 测试。脚本使用独立浏览器及模拟事件、合成骨骼和本机拦截的模型响应。可设环境变量 NPC_TEST_TTS=1 额外要求两路本地合成均成功，NPC_TEST_GPU=1 启用 Windows 图形加速。

## 多角色体验

双击 [start-lounge.cmd](start-lounge.cmd)，等浏览器载入三个人物。保留启动窗口，按 Ctrl+C 退出服务。使用 Python 3.10+、项目已有的 Node.js 24、npm 和支持 WebGL 的浏览器。首次安装依赖需要网络，后续使用本机资源。仅监听 [127.0.0.1 的 5186 端口](http://127.0.0.1:5186/lounge.html)，可与下方联调模式共存。也可在 npc/npc-web 执行 `npm run lounge` 后手动打开链接。

1. 在日光客厅对大家问“杯子在哪？”。林曳能看到左桌，小屿被屏风挡住。只问小屿第二次，听她转述。收起屏风后再问一次。
2. 点“我挥手”，观察两人回挥。W/S 前进后退，A/D 转身。拖动画面换视角。点“玩家归位”只重置玩家位置与朝向。
3. 输入“小屿，蹲下”，再对大家说“站起来”“坐下”。名字优先于下拉框。顶栏可以切到夜间排练室，座位与杯子布局会改变。换场景或重新开始会清空这一轮记录。
4. 顶栏“气泡开 / 气泡关”控制三人的漫画对白。开关保存在当前浏览器。发言人头部移出画面时隐藏气泡，长句最多显示四行，完整对白始终保留在右侧的本轮记录中。提示和动作不显示为台词。
5. 两个 NPC 分别加载独立的 VRM。全新仓库可能使用同一外观，头顶有姓名区分。已有本机 public/avatar.vrm 会保留。无需上传个人模型。

此独立入口默认使用模拟对白，也可在声音与模型中启用系统朗读或大模型，不开相机或麦克风。场景布置按钮直接调整杯子位置。真人多人体验请用上方 start-social.cmd，完整双向递杯、拥抱等仍可通过原单人入口体验。

### 场景与测试

- [lounge.json](npc-web/src/lounge/lounge.json) 定义边界、人物、座位、物件尺寸与操作。位置单位米，Y 向上，水平位置用 x、z。家具 yaw 用弧度，碰撞包围框按世界轴填写。[studio.json](npc-web/src/lounge/studio.json) 按编号复用并覆盖布局。灯光、屏风、角色与桌面均共用同一套状态管理。美术装饰单独绘制，需要参与遮挡或碰撞的物件应在清单登记。
- [world.js](npc-web/src/lounge/world.js) 负责归属和占用，[stage.js](npc-web/src/lounge/stage.js) 负责绘制，[session.js](npc-web/src/lounge/session.js) 将各角色感知接入对话及动作。当前互动脚本约定 player_1、cup、left、right、screen、light 和每人指定座椅。通用物件注册支持本地 GLB 静态模型，交互能力需单独定义。
- 在 npc/npc-web 安装依赖后运行 `npm run lounge:check`、`npm run lounge:e2e`、`npm run regress -- --strict`。浏览器测试需要 Playwright Chromium，缺少时执行 `npx playwright install chromium`。Windows 可设置 NPC_TEST_GPU=1 使用本机图形加速。仓库根目录运行 `python -B npc/start-lounge.py --check` 可检查启动，无需打开浏览器。

## 正式同窗联调

[双方项目进度总览](项目进度总览.md) · [NPC 本次验收](../docs/NPC进度.md)

Windows 推荐 64 位 Python 3.12、Node.js 24 和 npm。先关闭旧联调服务，确保本机 4180 和 5178 空闲。首次安装依赖需要网络。基础文字和动作测试无需相机、麦克风或模型密钥。

**当前 dev-npc 已合入玩家端 2e86c8e**，可从同一份仓库启动。以下模式选一个，切换时先在启动窗口按 Ctrl+C 退出。运行期间不要启动第二个联调页。

| 设备 | 在仓库根目录启动 | 效果 |
| --- | --- | --- |
| 笔记本或 USB 普通摄像头 | 双击 [npc/start-webcam.cmd](start-webcam.cmd) 或执行 `python -B -X utf8 npc/start-joint.py --webcam` | 浏览器选择默认摄像头，手动开启，无需 8091 |
| RealSense | `python -B -X utf8 npc/start-joint.py --camera` | 原彩色与深度预览，需相机依赖和 8091 |
| 无相机 | 双击 [npc/start-joint.cmd](start-joint.cmd) | 保留文字和可选语音 |

**普通模式建议从脚本打开。** 如果点击聊天中的本机网址后只有深色背景，双击 [start-webcam.cmd](start-webcam.cmd) 打开专用窗口。已有匹配的联调服务时会直接复用，不需要再开服务。请只保留一个使用相机的联调页面。服务运行时可在 npc/npc-web 运行 `node scripts/startup-e2e.mjs` 验证加载失败提示和正常入口。

普通模式等左上角模型和右侧场景出现，点「开启普通摄像头」，在浏览器允许相机。让头、肩和两只手都入镜，先观察自己的角色能否跟着抬手。点击「自动发送语义」后保持动作几秒，让 NPC 尝试观察。纯文字可直接输入。只有点击「听一轮」等语音入口才需要麦克风。关闭用相机图标。如果有 OBS 虚拟摄像头，先在「开启普通摄像头」上方选择实体设备（例如 HD Webcam）。首次使用可能只显示默认设备，允许权限后关闭相机即可重新选择。选择只在此页生效。若权限被拒，请在地址栏的网站设置允许摄像头后重试。遇到 NotReadableError 时先关闭占用镜头的软件，确认系统相机本身可以出图。黑屏时检查浏览器硬件加速、WebGL2 和其他相机程序。默认开启安全渲染，关闭泛光。

普通摄像头显示「手臂三维估算」。保持肩、肘、手腕入镜，先屈肘把小臂向镜头伸出，再双臂一起前伸、收回。观察左上角角色和右侧场景中的玩家。无需先开启自动发送。测试直臂时正对镜头，退到两肩和测试侧的手腕都能入镜。从侧平举缓慢转到斜前、正前，再回到侧面。查看相机栏「模型前伸」的厘米数是否先增加再回落。该数值是模型手腕比同侧肩部往前多少。「看肘」表示手腕已在侧面出画或不可靠，系统根据可见的肩肘近似直臂。「未跟踪」时手臂可能保持上一次的姿势。请稍微后退，尽量让手腕在侧平举时也入镜。普通摄像头使用 MediaPipe 对前后位置的估计，遮挡和正对镜头时可能不准，不能据此测距。RealSense 和 Astra 模式仅用传感器深度驱动手臂前伸，即使暂时缺帧也不切到单目估算。模型和表情仍走同一套 VRM 映射、视野与跟踪超时逻辑。首次运行会准备本地 MediaPipe 和舞台解码器。离线语音模型按玩家端说明另行安装。独立包 `NPC-Link-v1` 和旧版脚本保持原用途。

**历史分支对照** 如需独立运行旧版玩家服务，仅用于无相机或 RealSense。普通摄像头同窗需要当前合并版。如果尚未检出，在 dev-npc 仓库根目录用以下命令创建独立目录。路径已存在时使用现有玩家目录或另选空路径。

```powershell
git fetch origin
git worktree add --detach ../Fake_Neuro-player 2e86c8e
python -B -X utf8 npc/start-joint.py --player ../Fake_Neuro-player
```

**同一工作树已有双方代码时**，双击 [start-joint.cmd](start-joint.cmd) 即可。默认无相机，用外层输入框输入“蹲下”“半蹲”“站起来”“坐到椅子上”。另从初始位置试“摸一下我的头”“走到我的身后”“杯子给我”。F2 打开互动面板，F3 设置对话来源，默认 Mock。同窗的外部模型和在线朗读均须自行配置和启用，可能向所选服务发送内容并产生费用。请勿使用他人的密钥。

- 相机模式在 Python 启动命令末尾加 `--camera`，还需按玩家端说明安装 RealSense 依赖并释放 8091。切换前 Ctrl+C 退出旧服务。自选玩家目录也可用环境变量 `NPC_PLAYER_ROOT`。
- 联调固定使用交接的两具示例角色，缺失时从仓库资源复制到本机 public。独立版仍使用原来的 avatar.vrm。可选收藏音色、离线模型和个人配置不在提交内。遇到中文发音文件加载失败时可优先使用英文路径的玩家工作树。
- 新入口运行本分支 `npc/npc-web/src` 及 `src/motion`，借用玩家端 `tools/live-preview.py` 中的玩家服务入口。它不会调用提取老版 NPC 的函数，也不加载临时补丁或运行时源码替换。玩家端原来的根目录启动器仍用于旧版对照。若改动玩家前端，在其 avatar-mocap 目录重新执行 `node handoff/build.mjs --preview`。
- 仅启动 NPC 时可在 npc-web 中执行 `npm run joint`，玩家服务需另行提供。HTTP v1 和双通道职责见[传输说明](双通道提案.md)。

### 无硬件验证

仓库根目录运行 `python shared/test_contract.py` 和 `python npc/tests/test_v1_receiver.py`。在 npc/npc-web 中安装依赖后依次执行以下命令。浏览器测试需要 Playwright Chromium，建议串行运行。Windows 可为本次终端设置 `$env:NPC_TEST_GPU='1'`。

```powershell
npm run link:check
npm run embodied:check
npm run regress -- --strict
npm run link:e2e
npm run spatial:ui
npm run spatial:ui -- --extended
```

使用 Node.js 24 在仓库根运行 `node --test avatar-mocap/tools/test-camera-arms.mjs` 可检查单目三维方向、遮挡和深度来源隔离。运行下述 `--webcam --test` 服务后，在 `npc/npc-web` 执行 `node scripts/arm-e2e.mjs` 可用合成关键点和深度帧核对两端模型的实际手腕位移。该脚本只在测试浏览器内替换 Holistic 的输出，使用虚拟摄像头，不采集真人数据。

检查三种启动路径可在仓库根运行 `python -B npc/tests/test_camera_modes.py`。启动 `python -B -X utf8 npc/start-joint.py --webcam --test`，然后在 npc/npc-web 执行 `npm run camera:e2e` 和 `npm run joint:e2e`。前者使用合成视频、模拟权限拒绝和模拟 RGB-D 断线重连，不读真人影像。

额外检查真实同窗时，先在一个终端启动无相机联调并加 `--test`，另一个终端在 npc/npc-web 执行 `npm run joint:e2e`。此测试会写入一条合成语音转写事件，请单独使用测试服务。它验证模型正面表情、失去跟踪、背后自动语义和有声输入。其他接收测试要在同窗退出后运行。

## 原有的三个独立入口

请使用完整仓库的 `dev-npc` 分支。Windows 安装 Node.js 22.12+（含 npm）后，直接双击下表中的文件。首次启动会联网安装锁定版本的依赖，自动准备默认角色并打开浏览器。网址以终端显示为准。保持窗口开启，用完按 Ctrl+C 停止。

| 目的 | Windows 入口 | 运行效果 |
| --- | --- | --- |
| 先体验 HTTP 联调 | [start-demo.cmd](npc-web/start-demo.cmd) | 自动启动仓库的 shared/mock.py 和 NPC 网页。无需摄像头、麦克风或密钥 |
| 接现有感知服务 | [start-link.cmd](npc-web/start-link.cmd) | 只启动 NPC，等候本机 4180 上的 v1 服务。也可手动配合 shared/mock.py |
| 原版独立体验 | [start.cmd](npc-web/start.cmd) | 不连接 4180，保留原先的设置、输入与模型选择 |

**最快验证方法**　先关闭其他占用 4180 的程序，再双击 `start-demo.cmd`。等左上角显示“已连接”，依次点“发送模拟文字”“发送模拟动作”“发送模拟语音转写”。每次等角色演完。第一句“你好，NPC”伴随右手挥手，第二次玩家双手合拢，第三句“再见”伴随右手挥手。看角色、底部对白气泡和左上角接收记录。具体台词由 NPC 决定。纯动作可能只出现身体反应。演示不会录音，语音样例为合成转写文字。Windows 优先用仓库自带 Python，其他环境需要 Python 3。

**切换真人输入**　先停止演示，再启动玩家端 01 或 03，双击 `start-link.cmd`。等已连接后发新事件。首次连接会略过缓存，断线时自动重连。接收页需要保持可见，输入框未发送的草稿会让外部事件暂时排队。只保留一个接收页，避免多个角色实例分别回应。两个联调入口固定使用离线规则，默认关闭朗读，不读取个人模型配置，也不改原有设置。

**当前能力**　只把 utterance 当作原话。右手挥手、左手挥手、点头、摇头等已知动作由玩家模型先播放，再由 NPC 观察。每条最多播放三个不同动作。“双手比心”借用双手合拢近似，手指形状和微笑尚未还原。未支持的纯动作会跳过。描述、意图推测和声学曲线不会送进大脑。[连续骨骼与表情](双通道提案.md) 请用上面的正式同窗入口。

也可在 `npc/npc-web` 中先执行 `npm ci`，再选 `npm run demo`、`npm run link` 或 `npm run dev`。测试命令为 `npm run link:check` 和 `npm run link:e2e`，后者需安装 Playwright Chromium 并空出 4180 端口。接收功能依赖本机 Vite 开发服务，静态构建不包含本机接收服务。

## 在本机启动

使用 Node.js 22.12 或更高版本和 npm。Windows 可双击 [start.cmd](npc-web/start.cmd)。也可以在仓库根目录执行下面的命令。

```sh
cd npc/npc-web
npm ci
npm run dev
```

打开终端显示的 Local 地址，通常为 http://localhost:5178/ 。先用本地模式，输入文字或使用页面的动作按钮。玩家和 NPC 各有一具独立的身体。让玩家面向 NPC 挥手，再走到背后挥手，可以观察视野对反应的影响。语音播放依赖浏览器与系统语音库。

- 默认角色在 `npc/npc-web/public/avatar.vrm`。首次开发、构建或回归时缺少此文件，会复制本仓库已有的示例角色 8087383217573817818。已有文件始终保留。换成自己的角色请先备份。不同角色的手臂长度和骨骼会影响接触测量。
- 完整五模型实验沿用原工程的 A、G、R、H、E。A 使用上述默认文件，其余四个从 `npc/models/G.vrm`、`R.vrm`、`H.vrm` 和 `E.vrm` 读取。模型仅供本机测试。发布构建前请确认相关使用许可，构建会将默认角色复制到 dist。
- 联网模型为可选功能。请参考 [配置示例](npc-web/.llm.local.example.json) 在同目录新建 `.llm.local.json`，只在本机填写。不要提交真实配置。新端口或另一台电脑可能没有原浏览器记住的设置。历史 Edge 语音探针从环境变量 `EDGE_TTS_TRUSTED_CLIENT_TOKEN` 读取参数，普通语音不依赖它。
- 保留了 [HTTP 模拟接收测试](tests/test_v1_receiver.py)。网页已能直接处理 v1 输入，启动方式见上表。

## 不接摄像头的回归

在 `npc/npc-web` 运行。第一次跑浏览器测试前安装 Playwright 对应的 Chromium。图形测试依赖渲染速度，建议依次执行。默认使用软件渲染。支持 Direct3D 11 的 Windows 电脑可在 PowerShell 执行 `$env:NPC_TEST_GPU="1"`，本次终端中的回归与界面测试会启用显卡加速。

```sh
npm run regress -- --strict
npx playwright install chromium
npm run spatial:ui
npm run spatial:ui -- --extended
npm run regress -- --all
```

第一条包含模块自检和生产构建。两轮界面测试从出生点开始，使用页面和按键操作。最后一条还会运行几何、画面可辨性和浏览器测试。默认角色换成其他模型时请单独核对结果。协议测试的 Python 命令见[进度文档](../docs/NPC进度.md)。

## 源码与实验材料

[源码地图](npc-web/src/README.md) 介绍各模块。[实验记录](npc-web/docs/README.md) 保留历史上下文。旧文档里的原工程路径、截图、视频和录音只作索引，原始资料留在原项目。本分支只收录重现实验所需的脚本和非个人输入。脚本共用的动作参考和配对计划位于 [research](research/)。运行生成的日志、视频、问卷结果和历史在线回放不进 Git。需要重放时请在本机准备相应的 `reports/ai-01-*/live.json`。
