# 本机 NPC 输入协议 v1

默认由联调版页面生产事件，服务仅绑定 127.0.0.1 的 TCP 4180，UTF-8 JSON。01 和 03 接口相同。无需 API Key。无跨域授权，其他网页建议通过其本机后端读取。普通游戏进程用 GET 即可。

## HTTP 拉取

- GET http://127.0.0.1:4180/npc/v1/health 返回 version、session、latest、oldest。服务可用不代表摄像头已打开。
- GET http://127.0.0.1:4180/npc/v1/events?after=0 返回相同字段及 events 数组。只给出 id 严格大于 after 的事件，按 id 递增。空数组正常。没有消费删除，多个接收器各自维护游标。
- 示例 HTTP 响应见 sample.json。建议每 100 到 200 毫秒拉一次。首次正式接入先读 health，记住 session 和 latest，从 latest 开始。示例接收器为了便于调试从零开始，回放短时缓存。
- 每次成功处理一条后更新游标。掉线保留游标，重连后若 session 改变，重置游标为 0 并重新拉取。若游标小于 oldest 减一，说明有事件过期，记录缺口并从现存第一条继续。只提供最近 60 秒且最多 128 条的内存缓存，按请求淘汰，不保证可靠投递。服务重启清空缓存。去重键为 session 和 id 的组合。
- 网页内部向同路径 POST 原始 detail，由服务分配 id 和 session。接收端不需要 POST。相机帧、声学模型端点和网页内部数据格式不作为 NPC 公共接口。

## 事件字段

| 字段 | 类型及含义 |
|---|---|
| version | 整数 1。忽略未知扩展字段 |
| session / id | HTTP 包装后才有。进程随机标识和从 1 开始的整数序号 |
| at | Unix 毫秒，生成事件的时间，包含语音转写和分析延迟 |
| kind | motion 纯动作、text 键盘输入、voice 中文转写 |
| utterance | 原话或转写文本，motion 为空字符串 |
| actions | 中文动作字符串数组，允许为空。左右指玩家本人的左右。复合标签如“右手挥手”“左手握拳（十）”。标签可扩展 |
| text | 客观中文描述，可直接作为 NPC 的场景输入，不含独立的意图推测 |
| provider | 来源显示名，分支逻辑使用 kind |
| analysis.model | BGE-small-zh 或本地规则。中文向量模型匹配示例，再由规则解释 |
| analysis.interpretation / evidence | 可为空的推测字符串及观察依据字符串数组，不是用户原话 |
| analysis.cues / repeated | 语气提示数组、重复片段数组，元素为 {phrase,count} |
| analysis.spans | 录音内动作区间，元素为 {start,end,action}，含未与词重叠的动作 |
| analysis.timeline | 逐词记录 {word,start,end,hz,db,stress,actions}，actions 为与词重叠的动作 |
| analysis.speech | 非语音或声学分析不可用时为 null。其余情况见下表 |

| speech 字段 | 含义 |
|---|---|
| duration | 录音总毫秒数 |
| pitch / level / rate | 音高中位数 Hz、相对电平 dBFS、字/秒，测不出时为 null |
| tail | 上扬、下降、平稳或未知 |
| pauses | 句内停顿数组 {start,end} |
| words | 逐词记录，同 timeline 去掉 actions。hz、db 可为 null，stress 是推测重音布尔值 |
| curve | 声学采样点数组 {ms,hz,db}，无声时 hz 可为 null |

所有 start、end、ms 均为相对本次录音开始的毫秒数。录音最长 12 秒。动作约每 100 毫秒采样，视觉识别和语音对齐存在误差。录音期间汇总动作，停止后整句提交。文本使用提交时动作。纯动作稳定变化才发事件，动作消失没有专门的结束包，不能用来持续控制骨骼或判断玩家是否在线。

## 同页使用

在生产页面内可使用 window.addEventListener("player-input", e => handle(e.detail))。同源标签页可订阅 BroadcastChannel("player-input-v1")。这两种途径没有 HTTP 的 id 和 session，避免和 HTTP 重复消费。独立 NPC 工程请参考 receiver.py 或 receiver.mjs。

## 轻量接入建议

NPC 上下文最少传 kind、utterance、actions、text。需要语气时加入 analysis.cues、evidence 和 interpretation。无需把整条 curve 输入语言模型。语义层只提供线索，是否回应、说什么、执行哪段动画由 NPC 侧决定。
