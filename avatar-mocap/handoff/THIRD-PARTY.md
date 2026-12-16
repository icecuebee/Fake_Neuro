# 运行组件与来源

本包用于双方本机联调。各组件保留自身的许可证和使用条件，进一步分发前请复核。

- Morphix 派生代码见 avatar-mocap/LICENSE。React、Zustand、Tailwind CSS 等可用的许可文本见 licenses，锁定版本见 package-lock.json。
- Python 3.12.10 embeddable x64 来自 https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip ，许可证见 runtime/LICENSE.txt。
- NumPy、ONNX Runtime、Pillow、pyrealsense2 的说明和许可文件在 runtime/libs 与 .pylibs。RealSense SDK 来自 https://github.com/realsenseai/librealsense 。
- MediaPipe Holistic、Face Landmarker 和 Tasks Vision 来自 https://github.com/google-ai-edge/mediapipe ，人脸模型 https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task 。
- Vosk Windows 0.3.45 和中文小模型 https://alphacephei.com/vosk/models/vosk-model-small-cn-0.22.zip 。运行库来自 https://github.com/alphacep/vosk-api 。
- BGE 中文小模型来自 https://huggingface.co/Xenova/bge-small-zh-v1.5 ，原始模型 https://huggingface.co/BAAI/bge-small-zh-v1.5 。
