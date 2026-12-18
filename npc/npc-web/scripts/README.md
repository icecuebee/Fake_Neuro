# 测试与研究脚本

[返回使用说明](../README.md) · [查看实验记录](../reports/README.md)

从 `交互侧/npc-web` 运行命令。

| 要确认的事 | 入口 | 结果能说明什么 |
| --- | --- | --- |
| 玩家能否走通交接 | `npm run spatial:ui` · [脚本](spatial-ui.mjs) | 用离线页面、F2、聊天框、键盘和操作栏复现六个场景 |
| 连续交接、移动与打断是否可靠 | `npm run spatial:ui -- --extended` | 另测拿杯即递、保持后补话、同场反向交接、横移、退开、暂停、叫停、换手前后撤回和过远，共十项 |
| 项目能否打包 | `npm run build` | 检查应用构建，输出在 `dist/` |
| 既有模块如何自检 | [regress.mjs](regress.mjs) · [命令清单](../package.json) | 查找历史断言、模型检查和工程测试范围 |
| 复盘过去的在线判断 | [交接回放](cup-replay.mjs) · [交互边界回放](agency-replay.mjs) · [主动行为回放](initiative-replay.mjs) | 在固定输出上比对规则，不能替代新一轮真实模型选择 |

## 玩家验收

`spatial:ui` 需要 Playwright 的 Chromium。每次新建 `reports/spatial-ui/<UTC时间>/`，终端会打印路径。每个场景包含页面状态记录与截图。按键移动受帧率影响，距离允许在不同批次间变化。要单独检查台座场景，可以在 PowerShell 运行以下命令。

```powershell
$env:CASES = 'stand'
npm run spatial:ui
Remove-Item Env:CASES
```

| 场景名 | 玩家操作 |
| --- | --- |
| player / npc | 出生点递杯 / 要杯 |
| far / side | S 后退 / E 横移后递杯 |
| cancel | 靠近时收回 |
| stand | 从台座拿起后立即递出 |
| stand-click / hold / reverse | 取杯后立即点递杯 / 保持后补话 / 递出再要回 |
| adjust / back / range | 靠近时侧移 / 靠近时退开 / 过远 |
| pause / stop / early / late | 暂停再继续 / 口头叫停 / 换手前收回 / 换手后收回 |
| stand-settled | 单独对照，取杯后额外等两秒再递出，不计入默认六项 |

自定义 CASES 时只运行指定场景，覆盖默认和扩展列表。每项 JSON 的 failed 列出未通过的检查，空数组表示通过。保留失败记录，复测用独立目录。旧的 `check-*`、`model-*` 和部分浏览器脚本会模拟状态或预置站位，只能作为定位问题的辅助。玩家验收从正常页面出发，不调用内部接口替代操作。名称中带有 `live`、`llm` 或 `soak` 的脚本可能访问在线服务，运行前先确认服务、发送范围和调用额度。
