# Fake_Neuro

[协作约定](AGENTS.md) · [双方进度](docs/开发进度.md) · [接口与模拟器](shared/API.md) · [NPC 接手说明](npc/AGENTS.md)

玩家端使用 dev-player，NPC 端使用 dev-npc。集成前在根目录执行 `python shared/test_contract.py`。

## NPC 开发者快速联调

Windows x64 下载并完整解压仓库，进入 [NPC-Link-v1](NPC-Link-v1/README.md)，保留隐藏目录。先运行 04-Check.bat，再运行 01-Start.bat 和 02-Receive.bat。网页点击“发送测试事件”即可验证接收端。RealSense 用 03-RealSense.bat。

查看 [接口协议](NPC-Link-v1/API.md)、[Python 示例](NPC-Link-v1/receiver.py) 和 [事件样例](NPC-Link-v1/sample.json)。此目录是独立发行版，改动源码后需重新打包才能更新。

## 修改源码

使用 Node.js 22.18+ 和 Windows x64 Python 3.12。在仓库根目录打开 PowerShell，首次运行

```powershell
Copy-Item NPC-Link-v1/.tmp .tmp -Recurse
Copy-Item NPC-Link-v1/.pylibs .pylibs -Recurse
python -m pip install numpy onnxruntime Pillow pyrealsense2
cd avatar-mocap
npm ci
```

然后打开 avatar-mocap 下的启动.bat。API 密钥可选，仅保存在本地 bridge/.env。内置角色保留允许再分发的 Avatar 3 和 4。旧文档中的路径和角色数量仅供参考。

仓库省略了个人校准、采集记录、缓存、重复压缩包、独立的第三方 KinectVR 示例和 Orbbec SDK/Viewer。旧 Orbbec 工具需另备 Astra SDK 0.5.0，主流程不需要。

## 原项目说明

# AAAmuln —— 类 Neuro-sama 的项目

这个文件夹是「像 Neuro-sama 一样的 AI 室友」项目的总目录。
目前做完的是**第一部分**：摄像头动捕 → VRM 小人 → 每秒把骨骼数据变成一句中文。

## 现在能跑的东西

📁 [`avatar-mocap/`](avatar-mocap) —— 基于开源项目 **Morphix**（MIT）搭的本地版

- 双击 [`avatar-mocap/启动.bat`](avatar-mocap/启动.bat) 就能用
- 摄像头 → MediaPipe 骨骼 + 表情 → VRM 小人 → 每秒一句中文
- 没摄像头也能玩：`http://localhost:5173/?sim=1`
- 详细说明：[`avatar-mocap/使用说明.md`](avatar-mocap/使用说明.md)

## 目录里还有什么

- `avatar-mocap/`：主项目（网页 + 本地语义服务）
- `tools/`：开发时用的自检、截图脚本
- `multiple-Neuro.docx`、`*.pptx`：课程/汇报材料，和项目代码无关

## 下一步

见 `avatar-mocap/使用说明.md` 第九节：结构化输出 → 游戏事件 → TTS → 反向动作控制 → Unreal。
