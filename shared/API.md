# 玩家输入协议 v1

[完整字段与游标规则](../avatar-mocap/handoff/API.md) · [单事件 JSON Schema](event-schema.json) · [完整响应样例](../avatar-mocap/handoff/sample.json)

以 handoff 中的源协议为准。Schema 描述 HTTP 数组中的单个标准事件。新增字段须可选，消费者忽略未知字段。删除、改名、改类型或改变语义须双方确认并并行保留 v1，另开 v2 路径。协议改动同时更新样例、测试和变更记录。NPC-Link-v1 是发布快照。

无硬件联调时先开 python shared/mock.py，再开 python NPC-Link-v1/receiver.py，在模拟器按回车依次发送文字、手势、语音转写。模拟器独占本机 4180 端口，切换真人联调前先关闭。只发送合成事件，不播放或采集音频。
