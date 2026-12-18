# NPC 交互端

[网页项目](npc-web/README.md) · [测试与进度](../docs/NPC进度.md) · [公共事件协议](../shared/API.md)

## 给玩家端同学的三个入口

请使用完整仓库的 `dev-npc` 分支。Windows 安装 Node.js 22.12+（含 npm）后，直接双击下表中的文件。首次启动会联网安装锁定版本的依赖，自动准备默认角色并打开浏览器。网址以终端显示为准。保持窗口开启，用完按 Ctrl+C 停止。

| 目的 | Windows 入口 | 运行效果 |
| --- | --- | --- |
| 先体验 HTTP 联调 | [start-demo.cmd](npc-web/start-demo.cmd) | 自动启动仓库的 shared/mock.py 和 NPC 网页。无需摄像头、麦克风或密钥 |
| 接现有感知服务 | [start-link.cmd](npc-web/start-link.cmd) | 只启动 NPC，等候本机 4180 上的 v1 服务。也可手动配合 shared/mock.py |
| 原版独立体验 | [start.cmd](npc-web/start.cmd) | 不连接 4180，保留原先的设置、输入与模型选择 |

**最快验证方法**　先关闭其他占用 4180 的程序，再双击 `start-demo.cmd`。等左上角显示“已连接”，依次点“发送模拟文字”“发送模拟动作”“发送模拟语音转写”。每次等角色演完。第一句“你好，NPC”伴随右手挥手，第二次玩家双手合拢，第三句“再见”伴随右手挥手。看角色、底部对白气泡和左上角接收记录。具体台词由 NPC 决定。纯动作可能只出现身体反应。演示不会录音，语音样例为合成转写文字。Windows 优先用仓库自带 Python，其他环境需要 Python 3。

**切换真人输入**　先停止演示，再启动玩家端 01 或 03，双击 `start-link.cmd`。等已连接后发新事件。首次连接会略过缓存，断线时自动重连。接收页需要保持可见，输入框未发送的草稿会让外部事件暂时排队。只保留一个接收页，避免多个角色实例分别回应。两个联调入口固定使用离线规则，默认关闭朗读，不读取个人模型配置，也不改原有设置。

**当前能力**　只把 utterance 当作原话。右手挥手、左手挥手、点头、摇头等已知动作由玩家模型先播放，再由 NPC 观察。每条最多播放三个不同动作。“双手比心”借用双手合拢近似，手指形状和微笑尚未还原。未支持的纯动作会跳过。描述、意图推测和声学曲线不会送进大脑。[连续骨骼与表情提案](双通道提案.md) 等双方确认，尚未上线。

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
