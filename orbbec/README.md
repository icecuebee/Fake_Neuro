# 奥比中光 Astra Pro —— 配置记录

## 一、你的相机是哪一款

插上后系统识别出两个设备（同一个 USB 复合设备）：

| 设备名 | 硬件 ID | 作用 | 当前状态 |
|---|---|---|---|
| ORBBEC Depth Sensor | `USB\VID_2BC5&PID_0403` | 深度 + 红外 | 已装驱动，OK |
| Astra Pro HD Camera | `USB\VID_2BC5&PID_0501` | 彩色（标准 UVC 摄像头） | 免驱，OK |

`VID_2BC5` = 奥比中光；`PID_0403` = **Astra Pro（2015 那代）**。

## 二、已经做了什么

1. **装了官方驱动** `SensorDriver_V4.3.0.22.exe`
   （来自 OrbbecSDK v1.10.27 的 `Driver` 目录），深度传感器从「Error / 代码 28」变成 OK。
2. 试了**新版 Orbbec SDK v1.10.27**：能识别到 USB 设备，但会丢弃它
   （日志：`Found a usb port without interface url! drop it!`），
   而且它的设备配置里**根本没有 PID 0403**（只有 Astra 2 / Astra+ / Astra Pro Plus / Astra mini 系列）。
   → **新 SDK 不支持你这台 Astra Pro**。
3. 改用**官方旧版 Astra SDK 0.5.0**（自带 OpenNI2 运行时 + Orbbec 驱动），
   第一次运行 `DepthReaderPoll.exe` 成功打开深度流并打印了视场角
   （hFov 1.0226 rad / vFov 0.7966 rad），说明**深度链路是通的**。

## 三、目录里有什么

```
orbbec/
├─ 打开深度预览.bat        ← 双击这个看深度画面
├─ OrbbecSDK_win_x64_v1.10.27.zip    （新 SDK，用不上，留着备查）
├─ OrbbecViewer_win_x64_v1.10.27.zip （官方查看器，同样不认 Astra Pro）
├─ sdk/                    （解压后的新 SDK）
├─ astrasdk/AstraSDK-0.5.0-.../bin/  （旧 SDK，实际能用的就是它）
└─ AstraSDK-0.5.0-win64.zip
```

## 四、怎么自己验证深度能不能用

1. 把相机的 USB **拔下来，换一个 USB 口再插上**（换口很重要：USB 2.0 口更稳）。
2. 双击 `打开深度预览.bat`。
3. 应该弹出一个窗口，显示灰色的深度图：
   - 近处偏白、远处偏黑；你把手伸到镜头前，手的位置会明显变白。
   - 如果一片全黑：检查镜头前面有没有遮挡、IR 发射窗有没有被贴住，
     或者离得太近（Astra Pro 有效范围大约 0.6～8 米）。

## 五、重要结论（关于"更准的手指"）

这台相机**不会让手指更准**，原因是：

- 它的深度分辨率和手指宽度是同一量级，深度图在手指尺度上噪声很大；
- MediaPipe 只吃彩色图，不吃深度；
- 主流深度骨骼 SDK（包括奥比自家的）手部只给"手腕/手掌"一个点，**没有手指关节**。

它能帮上忙的地方是**身体**：人在房间里的真实位置、前后距离、被桌子挡住的腿，
这些是彩色摄像头猜不准的。

## 六、下一步可以选

| 选项 | 做什么 | 代价 |
|---|---|---|
| A. 只用彩色 | 直接把 Astra 的彩色流当第二个摄像头（浏览器里选 "Astra Pro HD Camera"），架高一点改善取景 | 零成本，今天就能用 |
| B. 深度做身体 | 用 Astra SDK 的 skeleton 插件（`skeleton_capi.h`）或 Nuitrack（付费）出骨骼，再接进我们的语义层 | 1～2 天，效果未知 |
| C. 手指另想办法 | 手指继续用 MediaPipe + 校准/IK，或将来上 Leap Motion | 见使用说明第十节 |

> 目前的建议：先把 **A** 做了（零成本），
> 手指的问题回到「校准 + 关节限位」那条线上解决——那是真正对症的。

