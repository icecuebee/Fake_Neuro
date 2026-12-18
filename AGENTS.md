# Fake_Neuro 协作约定

每次开始先读本文件、docs/开发进度.md、docs/接口变更记录.md、shared/API.md 和所在模块的说明。用 git status -sb、git remote -v、git fetch origin 和 git log 检查分支与对方更新。不得打印密钥。工作区有改动先保留，不覆盖、不自动清空。干净时切到自己的分支，git pull --ff-only，再合并 origin/main。遇到冲突保留双方意图，不确定的接口语义先协调。

- dev-player 负责 avatar-mocap、depth-tool、摄像头、动作、声音与语义。不要重复初始化子仓库。
- dev-npc 负责 npc/ 内的决策、记忆、语音、表情及骨骼。技术栈由 NPC 方决定。已有独立项目应备份后导入源码，排除嵌套 .git 和私有配置。
- shared/ 及 v1 契约双方共同维护。NPC-Link-v1 是 Windows 发行快照，日常改 avatar-mocap/handoff 源码，重新发布时才更新快照。旧交接材料仅供历史参考。
- main 为集成分支。日常从各自分支向 main 发 PR，说明测试、风险、启动方式和接口影响。等待 CI 和对方审核。优先使用 merge commit 保留长期分支历史，合并后双方同步 main。不强推、不擅自改他人分支。
- 修改后运行 python shared/test_contract.py 和所属模块测试，更新对应进度文档。按文件暂存，检查 git diff --cached 和新增文件清单。不得上传 .env、令牌、个人校准、真实语音图像、日志、受限模型或依赖缓存。按用户授权提交和推送。
