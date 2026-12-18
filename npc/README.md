# NPC 交互端

[网页项目](npc-web/README.md) · [测试与进度](../docs/NPC进度.md) · [公共事件协议](../shared/API.md)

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
- 保留了 [HTTP 模拟接收测试](tests/test_v1_receiver.py)。目前运行网页不会自动启动感知服务、摄像头或麦克风。接收器与网页各自运行。后续接线仍由设备驱动玩家模型，NPC 只依据可见动作、环境、对白与自身状态判断。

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
