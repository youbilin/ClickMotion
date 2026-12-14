# ClickCapture M1 开发与验证记录

## M1-1 已接入的路径

- 桌面预览和 MP4、GIF 导出共用 wgpu 离屏合成器。以 1280 像素宽度为设计基准，按画布宽度缩放内边距、光标和圆角。画面经过遮罩后再做运镜和运动模糊。无法初始化硬件或回读失败时，预览回到 Canvas，导出回到 CPU。
- 相机、光标和按压回弹按源时间每秒积分 240 次，每秒保存一次状态。相邻点击间隔小于 1800 毫秒时合并，视口中心 55% 和同一控件范围内不移动。自动放大至少保留 1400 毫秒。更短的素材跳过自动放大。
- 兼容 V2 配方。自动镜头的可选 `focusPoints` 按源时间排列，手动选焦会清除该镜头的自动焦点。遮罩中的 `blur` 和 `gaussian-blur` 都执行双遍高斯模糊。
- 字幕读取现有 `captions.cues`，高亮当前词并跳过已剪掉的词。启用 `keystrokeHud.enabled` 后，仅显示明确标记为非密码控件的快捷键。新录制会检查键盘焦点，无法确认时丢弃相应的快捷键或输入片段事件。
- 配方启用 `cameraPip.enabled` 且包内已有 `tracks.camera` 时，桌面 GPU 预览及 GPU、CPU 导出使用 FFmpeg 按源时间解码摄像头视频。取居中方形画面，采样为 512 × 512、30 fps。支持四角定位和圆角。摄像头采录、独立浏览器预览和 ONNX 抠图尚未接入。指定人像抠图时中止该轨道的导出，避免暴露背景。
- 剪辑或变速后的 48 kHz 双声道 PCM16 使用 Signalsmith 分块处理。精确补偿输入和输出延迟，接缝两侧分别施加最长 10 毫秒的余弦淡出、淡入。最终浮点混音暂存于临时文件，编码结束自动清理。外部 WAV 格式不匹配时回到 FFmpeg 滤镜。

## 复现与回退

在项目根目录运行以下命令。Windows 可使用 MSVC，或通过仓库脚本选择 GNU 工具链并提供 MinGW C++ 编译器。

```powershell
npm run check
npm run build:capture
npm test
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- --nocapture
npm run smoke:capture -- --skip-registry
```

以下基准要求 FFmpeg 和 FFprobe。观察日志，确认硬件运行显示具体的适配器名称。无 GPU 的 CI 会跳过硬件像素断言。

```powershell
$env:CLICKCAPTURE_COMPOSITOR = "wgpu"
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- benchmark_4k60_export --ignored --nocapture
$env:CLICKCAPTURE_COMPOSITOR = "cpu"
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- benchmark_4k60_export --ignored --nocapture
$env:CLICKCAPTURE_AUDIO_STRETCH = "ffmpeg"
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- sync_matrix --nocapture
Remove-Item Env:CLICKCAPTURE_COMPOSITOR, Env:CLICKCAPTURE_AUDIO_STRETCH
```

本机 RTX 4060 Laptop GPU、Vulkan、调试构建，1 秒静态底图加光标和缩放，FFprobe 核对输出为 3840 × 2160 共 60 帧。首次单次测量 GPU 为 4.20 秒，CPU 为 25.66 秒。测试只对比当前两个合成后端，发行版与 V2 基线仍需独立测量。

## 后续验证

- GPU 仍需上传解码后的 RGBA 并回读帧数据。D3D11 共享纹理零拷贝、完整人像分割和长素材吞吐量尚未验收。
- M1-2 仍需用本地 ASR 和 VAD 替换工作台模拟字幕。M1-3 仍需完成可分发的编码器、授权材料与签名流程。
