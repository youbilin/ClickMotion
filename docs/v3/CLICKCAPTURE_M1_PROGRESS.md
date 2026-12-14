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

## M1-2 本地转写和点字删剪

在桌面工作台打开有录音的采集包，进入「字幕与声音」。默认用 Paraformer 识别中英混读。展开模型设置可切换到开启 ITN 的 SenseVoice，选择 Hugging Face 或国内镜像，也能调整最短停顿。第一次使用会下载所需模型并继续处理。缓存目录为 `%LOCALAPPDATA%\ClickCapture\models`。下载固定版本，按字节数和 SHA-256 校验后原子替换，推理前重新校验。只有模型下载访问网络。

- 读取包内的麦克风音轨，文件缺失时尝试系统音轨。支持录制器写出的 48 kHz 双声道 PCM16 WAV，分块转成 16 kHz 单声道。Silero VAD 在源时间轴上切分语音。
- 点击词语可跳过对应片段，再次点击恢复。时间戳缺失时保留整段语音的边界，并提示用户该段只能整段剪辑。空转写会保留已有字幕。
- 「自动去气口」只需约 2.3 MB 的 VAD 模型。默认处理语音之间至少 600 ms 的停顿，前后各保留 100 ms，保留片头和片尾。重复操作仅替换 `reason: "silence"` 的区间。点字剪辑、手动剪辑和字幕样式随当前编辑保留。
- 结果进入撤销和重做历史，由工作台串行保存到 `edit.json`。浏览器演示模式和无音轨的项目禁用语音操作。CI 使用小型测试夹具，构建时会获取原生运行库，两个大型模型只在显式请求时下载。

### 复现真实模型测试

在仓库根目录用 PowerShell 执行。首次运行需要联网，两个模型连同词表和 VAD 共约 485 MB。也可以用有语音和停顿的 60 秒录制器音轨替代下方混读样音。测试在临时目录创建采集包、回读字幕和剪辑、逐字节比对音轨。

```powershell
New-Item -ItemType Directory -Force .tmp | Out-Null
curl.exe -fsSL https://huggingface.co/csukuangfj/sherpa-onnx-paraformer-zh-2023-09-14/resolve/def027084691107096b5ebba69785756d63de6c5/test_wavs/6-zh-en.wav -o .tmp/mixed.wav
ffmpeg -v error -i .tmp/mixed.wav -af "apad=whole_dur=10,aloop=loop=5:size=160000" -t 60 -ac 2 -ar 48000 -c:a pcm_s16le -fflags +bitexact .tmp/asr-60.wav
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- fetch_asr_models --ignored --nocapture
$env:CLICKCAPTURE_ASR_WAV = (Resolve-Path .tmp/asr-60.wav).Path
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- real_asr_60s --ignored --nocapture
```

在 Windows、i7-13700H、GNU 调试构建下，8.1 秒混读样音补静音并重复 6 次。计时包含本地校验、模型加载、读取音轨、重采样、VAD 和识别，排除网络、构建、配方写入。采集包测试单次记录如下。

| 处理方式 | 60 秒样音耗时 | 词条 | 内部停顿 |
| --- | ---: | ---: | ---: |
| Paraformer int8 | 3.84 秒 | 84 | 5 |
| SenseVoice int8 | 3.05 秒 | 84 | 5 |
| 仅 Silero VAD | 0.40 秒 | — | 5 |

两种模型均返回单调的词级时间戳。该样本只用于回归和计时，尚未测量自然长录音和噪声下的字错率。浏览器交互使用模拟桌面接口验证下载失败重试、转写期间切换样式、点字恢复和剪辑撤销重做。

## 后续验证

- GPU 仍需上传解码后的 RGBA 并回读帧数据。D3D11 共享纹理零拷贝、完整人像分割和长素材吞吐量尚未验收。
- M1-2 仍需验证其他音频格式、繁体中文转换和纯英文轻量模型。国内镜像及安装后的桌面端全流程还需独立验证。
- M1-3 仍需完成可分发的编码器、第三方授权材料、安装包验证与签名流程。
