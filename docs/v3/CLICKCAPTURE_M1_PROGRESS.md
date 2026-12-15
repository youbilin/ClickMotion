# ClickCapture M1 开发与验证记录

## Windows 摄像头人像分割与前端交接

- 在已有 `edit.json` 的 `cameraPip` 中设置 `enabled: true` 和 `backgroundRemoval: "onnx-portrait"`。关闭移除用 `"none"` 或省略字段。原始摄像头轨不改写，**分享 .cvcap 会包含原背景**。机器分割可能判断失误，交付敏感内容前需复看成片。
- 下载前调用主窗口命令 `capture_portrait_status` 获取 `{ modelReady, downloading, sizeBytes }`。用户主动请求下载时调用 `capture_download_portrait_model`，参数 `{ mirror: "huggingface" }` 或 `{ mirror: "china" }`，进度事件 `clickcapture://portrait-progress` 的载荷为 `{ percent }`。成功后再开启人像模式。已因缺少模型退到浏览器预览的项目需重开。界面与交互由前端开发者接入。
- 使用 OpenCV Zoo 的 PP-HumanSeg 2023mar（Apache-2.0，6,163,938 字节），固定版本和 SHA-256 见 `THIRD_PARTY_NOTICES.md`。沿用本地语音模型下载器，校验后原子替换 `%LOCALAPPDATA%\ClickCapture\models\pphumanseg-2023mar.onnx`。加载前复核同一份内存中的字节。推理复用安装目录的 ONNX Runtime，CPU 两线程。预览和导出不下载模型，不上传画面。模型缺失、损坏、未知模式或推理错误时不回退到原图，浏览器隐藏该层，带该层的导出报错。
- 从居中裁切的 512×512 摄像头帧生成 192×192 RGB 输入。前景概率经相邻帧自适应平滑、3×3 二项滤波、软阈值和双线性放大，使用预乘透明度合成。重复源帧不重复推理，跳帧或回拖重置平滑。原生 GPU 纹理区分同一帧的普通和抠图模式。无 GPU 的桌面摄像头项目使用原生 CPU 合成。浏览器独立模式不运行模型。
- 验证使用 scikit-image v0.24.0 的标准测试照片 `astronaut.png`，没有调用实体摄像头。在 `CLICKCAPTURE_TEST_MODELS` 指向的临时目录放置该图和校验过的模型，运行 `node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml --locked --lib portrait -- --include-ignored --nocapture --test-threads=1`。单独指定 `CLICKCAPTURE_TEST_DECODER` 可用独立 FFmpeg 回读成片。测试素材和权重均不提交。
- GNU 调试构建，固定照片预热后 60 次 CPU 推理及前后处理均值 23.39 ms、P95 25.60 ms，不计摄像头解码、合成和显示。测试帧 95,145 个完全不透明像素，150,420 个完全透明像素，16,579 个过渡像素。该计数用于复现，不表示分割准确率。RTX 4060 Vulkan 和强制 CPU 分别验证预览、暂停切换、回拖、1080p MP4 6 帧和 GIF 3 帧的脸部及背景采样点。随包旧版 FFmpeg 回读 GIF 报 LZW 错误，以上使用开发版独立解码器复核。动态发丝、遮挡、弱光和实体相机长录仍待验收。

## Windows 原生硬件 MP4 导出

- 设置 `CLICKCAPTURE_ENCODER=mf` 优先使用 Media Foundation，初始化、编码或收尾失败会重新走原有 FFmpeg 候选链。`mf-strict` 用于验收，禁用回退。默认配置保持不变。
- 独立 MTA 线程从 DX12 共享纹理直接经 D3D11 视频处理器将全范围 RGB 转为 BT.709 限幅 NV12。由 MF 分配 3 到 16 张输入表面并按引用释放复用。检查实际 H.264 Transform 类别、硬件 URL、异步属性及 D3D11 支持。合成后的 RGBA 不再回读到应用内存。CVCap 源解码和上传仍在。
- H.264 与 AAC 使用同一剪辑时间轴。录制器的双路 48 kHz PCM16 经现有拉伸与混音处理后逐帧送入原生 MP4 写入器。每个时间戳按绝对帧号或样本号计算，尾块按实际样本数截断。先写同目录临时文件，成功 Finalize 后替换目标。
- RTX 4060 Laptop GPU、GNU 调试构建，严格模式下两组 1 秒合成 4K60 工程完整导出分别用时 1.58 秒（静态）和 1.60 秒（局部更新），均解出 60 帧且时间戳连续。1080p30 双音轨剪辑、快慢速测试两处闪光与提示音相差 20 和 4 毫秒。以上不代表真实 4K60 录制或其他显卡的性能。

## 4K 源画面预览专项

- `preview_4k60_updates_and_reverse_seeks` 在 RTX 4060 Laptop GPU、Vulkan、GNU 调试构建上，以 3840×2160 ZPNG 合成素材驱动工作台原生 1280×720 预览。首帧预热后 59 帧局部变化，单帧平均 2.33 ms、P95 2.51 ms。连续画面及另 10 次非顺序跳转的中心标记均正确。
- 计时覆盖原生读帧、上传、合成及回读。WebView2 IPC、画布显示、真实桌面采集和 4K 输出显示不在计时内。录制器与解码器的测试见 [CVCap M2](./CVCAP_M2_PROGRESS.md)。

## M1-1 已接入的路径

- 桌面预览和 MP4、GIF 导出共用 wgpu 离屏合成器。以 1280 像素宽度为设计基准，按画布宽度缩放内边距、光标和圆角。画面经过遮罩后再做运镜和运动模糊。无法初始化硬件或回读失败时，预览回到 Canvas，导出回到 CPU。
- 相机、光标和按压回弹按源时间每秒积分 240 次，每秒保存一次状态。相邻点击间隔小于 1800 毫秒时合并，视口中心 55% 和同一控件范围内不移动。自动放大至少保留 1400 毫秒。更短的素材跳过自动放大。
- 兼容 V2 配方。自动镜头的可选 `focusPoints` 按源时间排列，手动选焦会清除该镜头的自动焦点。遮罩中的 `blur` 和 `gaussian-blur` 都执行双遍高斯模糊。
- 字幕读取现有 `captions.cues`，高亮当前词并跳过已剪掉的词。启用 `keystrokeHud.enabled` 后，仅显示明确标记为非密码控件的快捷键。新录制会检查键盘焦点，无法确认时丢弃相应的快捷键或输入片段事件。
- 桌面 GPU 预览及 GPU、CPU 导出使用 FFmpeg 按源时间解码 `tracks.camera`，取居中方形画面，采样为 512 × 512、30 fps。浏览器预览通过同一源时间定位本地视频，在屏幕和光标之后、字幕之前合成。
- 剪辑或变速后的 48 kHz 双声道 PCM16 使用 Signalsmith 分块处理。精确补偿输入和输出延迟，接缝两侧分别施加最长 10 毫秒的余弦淡出、淡入。最终浮点混音暂存于临时文件，编码结束自动清理。外部 WAV 格式不匹配时回到 FFmpeg 滤镜。

### 摄像头分轨与画中画

- 首页、采录单和录制选择器可开启摄像头，默认关闭。Windows 通过 MediaCapture 请求默认摄像头的 720p 无声 MP4，麦克风仍由独立开关控制。设备准备好后，录屏时钟将起录、暂停、继续和停止信号送给独立线程。重录时丢弃前一次的临时视频。
- 只有正常结束且第一帧可解码的视频才写入 `camera.mp4`、登记 `tracks.camera` 并启用 `cameraPip`。摄像头失败时保留录屏，浮条和工作台显示状态。导入旧包不会自动开启摄像头。
- 在「镜头 → 出镜画面」可隐藏画面、调整四角位置、切换三档大小和圆形、圆角或方形。关闭出镜仅影响预览和成片，**交付 .cvcap 或回填采录单仍包含摄像头原片及背景**。摄像头提前结束时继续播放录屏，反向定位可恢复出镜。
- Windows 首帧校验只解码一帧并等待 FFmpeg 正常退出。遇到共享冲突或文件锁冲突时，改名最多重试 6 次，共等待 1.26 秒。回归测试短时锁定文件，并验证已有素材不会被覆盖。
- 自动验证使用每帧亮度不同的 H.264 片段。Windows 随包 FFmpeg 解码，删去 250–500 ms，后半段 2 倍速，分别在 RTX 4060 Vulkan 和 CPU 路径逐一核对 30 张输出帧与 6 次跨段跳转。时间轴以整数毫秒存储，30 fps 采样补偿半毫秒的舍入误差。33 ms 对应第 1 帧，67 ms 对应第 2 帧，帧号从 0 开始。Chromium 导入 WebM 并检查这两个边界、跨越片尾、回拖、位置、大小、形状、撤销、损坏文件、隐藏背景和对象 URL 释放。
- 尚未启用实体摄像头验收。需在 Windows 上检查首次授权与拒绝、设备占用、拔出、暂停后继续、重录、长片首尾漂移和 WebView2 预览。设备启动、暂停和编码收尾延迟可能导致实际视频与屏幕时钟存在偏差。

### GPU 纹理复用与导出回读

- 同一工作台或导出任务内，屏幕纹理按解码快照和有序打码指令复用。只保留快照弱引用。打码矩形、模式、顺序或生效时间变化后重新上传源图，避免旧遮罩残留或重复模糊。摄像头独立按源帧号复用，改变位置、圆角、镜头或字幕仍重绘最终画面。
- 行宽符合 GPU 对齐要求时，导出直接把映射后的 RGBA 写入 FFmpeg 标准输入，省去中间整帧内存复制。行尾存在填充时仍逐行打包。桌面预览仍需交付独立的 IPC 缓冲区。上述两条路径仍有 GPU 到 CPU 的读回。
- 在 RTX 4060 Laptop GPU、Vulkan、调试构建和随包 FFmpeg 上串行运行原有 1 秒静态底图、移动光标和缩放的 4K60 基准，每组 3 次。优化前用时 4.453、3.738、3.411 秒，优化后 3.077、3.187、3.359 秒，中位数下降 14.76%。六份成片经 FFprobe 确认均为 3840 × 2160、60 帧。屏幕纹理从上传 60 次降至 1 次，减少约 1866.8 MiB 上传量。60 张输出均直接使用映射缓冲区。该基准无法代表全屏持续变化的实际录屏。
- 上述 30 帧摄像头变速测试中，屏幕纹理上传 1 次，摄像头上传 23 次。160 × 90 输出因行尾填充全部走打包路径。测试日志中 `source_uploads` 和 `camera_uploads` 分别统计上传次数，`borrowed_frames` 和 `packed_frames` 统计两种输出路径。

### 动态画面的 GPU 局部上传

桌面预览、MP4 和 GIF 导出共用同一条上传路径。合成器以 CVCap 解码时使用的参考快照核对当前纹理，按行再按列合并连续瓦片。合并不填补间隙。若打码指令不变且变化区域与全部遮罩分离，保留已处理区域，避免对静止部分重复模糊。遇到遮罩相交、打码变动、基准不匹配、变化面积超过画面的三分之一或合并后多于 32 个矩形，重新上传整帧并按顺序打码。面积和数量阈值为初始取值。

在 RTX 4060 Laptop GPU、Vulkan、Windows GNU 调试构建、随包 FFmpeg 下，用 1 秒 3840 × 2160 的 ZPNG 合成工程导出 MP4。首帧后每帧在 512 × 256 区域滚动条纹，同时移动光标和缩放。两种模式按整帧、局部、局部、整帧、整帧、局部的顺序串行运行。每次都由 FFprobe 确认尺寸和 60 帧，计时从调用导出开始，不含样本生成和 FFprobe。

| 模式 | 整帧上传 | 局部上传 | 屏幕 RGBA 提交字节数 | 三次耗时（秒） | 中位数（秒） |
| --- | ---: | ---: | ---: | --- | ---: |
| 强制整帧 | 60 | 0 | 1,990,656,000 | 4.0890 / 3.7785 / 3.8005 | 3.8005 |
| 默认局部 | 1 | 59 | 64,110,592 | 3.7365 / 3.5768 / 3.3754 | 3.5768 |

该样本提交给 GPU 的屏幕 RGBA 减少 96.78%，端到端导出耗时中位数下降 5.88%。计数不含驱动内部填充、画中画和输出回读。协议层仍生成完整 RGBA 快照，GPU 仍回读整帧。此次未测全屏视频、真实 4K60 录制或长时间拖动。

独立的 129 × 65 测试在同一 GPU 上比较两种上传方式的全部输出像素。12 个采样点覆盖右下角残缺瓦片、重复帧、跨增量跳转、反向定位、模糊、实色打码与遮罩到期。另在 D3D11 上复测采集端的合成纹理，每种模式各 31 个计时样本，区域复制与映射 P50 为 0.245 ms，整帧为 2.849 ms。该测试只读取人工构造的纹理。

复现时可用 `CLICKCAPTURE_GPU_UPLOAD=full` 暂停局部上传，静止帧仍可复用。日志中 `source_uploads` 统计整帧次数，`region_uploads` 统计矩形写入次数，`source_bytes` 为两者的 RGBA 合计。

```powershell
$env:CLICKCAPTURE_COMPOSITOR = "wgpu"
$env:CLICKCAPTURE_GPU_UPLOAD = "full"
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- benchmark_dynamic_4k60_export --ignored --nocapture
Remove-Item Env:CLICKCAPTURE_GPU_UPLOAD
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- benchmark_dynamic_4k60_export --ignored --nocapture
Remove-Item Env:CLICKCAPTURE_COMPOSITOR
```

### MP4 与 GIF 的双缓冲回读

导出默认使用两个 GPU 回读缓冲区。合成线程按时间轴解码并提交下一帧，写入线程按提交顺序等待对应帧完成映射，再把像素交给 FFmpeg。写完并解除映射后才能复用该缓冲区。两个缓冲区都占用时，合成线程等待，片尾则先排空队列再关闭管道。3840 × 2160 RGBA 每个缓冲区占 31.64 MiB，双缓冲共 63.28 MiB，未计入纹理、解码缓存和驱动开销。工作台预览、单帧导出和第二个缓冲区分配失败时使用单缓冲。

GPU 提交或映射失败后，以写入线程确认的完整帧数定位第一张未写入的帧。CPU 从该帧重新采样屏幕、运镜、摄像头和字幕，继续写入同一管道。源素材解码失败或 FFmpeg 写入失败会终止导出，避免已写入半帧时重试造成后续画面错位。

在 Windows GNU 调试构建、RTX 4060 Laptop GPU、Vulkan 和随包 FFmpeg 上，沿用 1 秒 4K60 合成工程。静态底图使用 QOI，局部滚动使用 ZPNG，两者都有移动光标和缩放。每种素材按同步、双缓冲、双缓冲、同步、同步、双缓冲的顺序串行导出 MP4。计时包含编码器探测与 FFmpeg 收尾，排除样本生成、FFprobe 与解码校验。

| 素材 | 同步三次耗时（秒） | 双缓冲三次耗时（秒） | 中位数变化（秒） | 耗时降幅 |
| --- | --- | --- | --- | ---: |
| 静态底图 | 2.8365 / 2.7648 / 2.7185 | 2.6855 / 2.6743 / 2.6944 | 2.7648 → 2.6855 | 2.87% |
| 局部滚动 | 3.1738 / 3.7395 / 3.4805 | 2.7898 / 2.8296 / 2.8648 | 3.4805 → 2.8296 | 18.70% |

12 份成片均由 FFprobe 确认尺寸及 60 帧。FFmpeg 按 YUV420P 解码，每帧检查时间戳，按顺序拼接 `framemd5` 校验值后计算 SHA-256。同一素材的六次结果一致。短片耗时会受系统负载影响，尚未测量真实全屏动态长片。两条路径均需回读整帧，D3D11 共享纹理直连硬件编码器仍待实现。

回归测试强制让第二帧先提交、第一帧后写完，核对队列深度、257 帧顺序和尾帧排空。另模拟首帧、中间帧及尾帧提交或映射失败、写入一帧半后断管，以及写入和提交同时失败。321 × 180 的带行尾填充样本在同一 GPU 上逐字节比较两条路径的 5 帧 RGBA，覆盖摄像头换帧、字幕变化和实色遮罩生效与到期。

使用 `CLICKCAPTURE_GPU_READBACK=sync` 可单独禁用双缓冲，局部上传仍然生效。在同一台机器上比较两次运行日志中的 `readback buffers`、`written` 和 `ordered framemd5 SHA-256`。不同硬件或编码器的校验值可能不同。

```powershell
$env:CLICKCAPTURE_COMPOSITOR = "wgpu"
$env:CLICKCAPTURE_GPU_READBACK = "sync"
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- 4k60_export --ignored --nocapture --test-threads=1
Remove-Item Env:CLICKCAPTURE_GPU_READBACK
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- 4k60_export --ignored --nocapture --test-threads=1
Remove-Item Env:CLICKCAPTURE_COMPOSITOR
```

### Windows 共享纹理输出

Rust 接口 `clickcapture_lib::export::render_cvcap_to_d3d11` 按 MP4 的分辨率和帧率规则渲染剪辑后的视频轨。回调收到从 0 开始的输出帧号、源时间毫秒数、D3D11 即时上下文和 RGBA8 纹理。输出时间由帧号和帧率计算，剪辑和变速会改变源时间。该接口与常规导出共用取帧、运镜、打码、画中画和字幕逻辑。

- 仅此接口指定 DX12。用适配器 LUID 创建同卡 D3D11 设备，打开共享纹理和围栏后立即关闭两个临时 NT 句柄。wgpu 直接合成到这张纹理，向 D3D11 交付时省去整帧回读和再次上传。输入的 CVCap 仍在 CPU 解码并上传。
- 每帧合成后将资源转到 COMMON 状态。DX12 以奇数围栏值通知 D3D11 可读，D3D11 以偶数值通知 DX12 可复用。最多提前提交两帧命令，回调必须在返回前把读取命令提交到所给的上下文。异步编码器需要独立的输入表面，不能长期持有这张重复使用的纹理。
- 正常结束时等待最后一帧释放。接收端返回错误后停止交付，排空已提交的读取并返回错误。未找到兼容硬件或共享失败时直接报错，调用方可以另起常规导出。现有工作台、MP4 和 GIF 的默认后端、双缓冲及 CPU 回退策略保持不变。

在 Windows GNU 调试构建和 RTX 4060 Laptop GPU 上使用合成素材实测。验证用的 D3D11 复制和 CPU 映射只在测试中执行，统一留到队列排空后再读取，避免逐帧等待掩盖同步问题。

| 样本 | 检查结果 |
| --- | --- |
| 321 × 180，20 帧 | 每帧完整 RGBA 与同卡 DX12 常规回读逐字节一致。包含字幕切换、实色遮罩生效及到期、画中画换帧和反向定位。 |
| 3840 × 2160，ZPNG，60 fps | 2 秒源时间删去 500–1000 ms，后 1 秒加速到 2 倍。60 帧的尺寸、帧号、源时间和每帧一个变化像素全部匹配。第 3 帧注入接收端错误时只收到帧 0、1、2。 |

共享纹理测试没有编码或封装成片，不能据此推算 MP4 导出提速幅度。另用原有 Vulkan 双缓冲和随包 FFmpeg 复跑静态、局部滚动两份 4K60 MP4，均为 60 帧。两份成片解码后的有序 `framemd5` 摘要分别与 `56b0a44` 的同素材记录一致。

需在具备 DX12、D3D11 共享围栏和视频支持的同一块实体显卡上单独运行以下测试。

```powershell
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- shared_d3d11 --ignored --nocapture --test-threads=1
```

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

## M1-3 Windows x64 分发

工作流 `.github/workflows/release.yml` 支持从 Actions 手动构建。默认 `sign=false`，仅生成测试制品。它不会创建版本标签或 GitHub Release。

1. Ubuntu 24.04 按 [第三方声明](../../apps/capture-studio/src-tauri/THIRD_PARTY_NOTICES.md) 校验 5 个上游归档。构建 FFmpeg 8.1.2、OpenH264 2.6.0 和 oneVPL 2.17.0 共享库。驱动由 Windows 主机提供。构建脚本、输入归档和对应 SHA-256 进入 `clickcapture-media-source`。正式发布时应把这份源码和声明与安装包一同长期提供，Actions 临时制品会过期。
2. Windows 下载 `clickcapture-media-win64`，校验文件集合、哈希、构建选项和编码器，实际写出 1080p H.264/AAC 文件。Rust 测试强制使用这套程序和 OpenH264。语音库继续单独校验并部署在主程序旁边。
3. Tauri 基础配置保留本地开发流程。发布时叠加 `tauri.release.conf.json`，把可替换的媒体组件放进 `resources/bin`。用同一个 release 主程序分别打包，要求增加媒体组件后的差值小于 15,000,000 字节。此比较两边均含语音库和许可证，均不含按需下载的模型。
4. Windows 托管运行器静默安装，逐项检查语音库、许可证和媒体清单，移除 PATH 中的外部媒体工具，再从安装目录运行应用冒烟测试并卸载。仅通过这些检查后才上传 `clickcapture-windows-nsis-unsigned`。

### Windows 安装包验收

[运行 49440766092](https://github.com/youbilin/click-demo-ext/actions/runs/49440766092) 在提交 `26e4425` 上完成源码构建、Windows Rust 测试（27 通过、3 手动测试跳过）、安装、独立导出和卸载。安装包未签名，未创建正式 Release。

| 测量项 | 字节数 |
| --- | ---: |
| 基础 NSIS | 9,107,273 |
| 含媒体组件的 NSIS | 11,850,793 |
| 增量 | 2,743,520 |

`ClickCapture_2.0.0_x64-setup.exe` 的 SHA-256 为 `1a18393f6b95381472968efaa5299a2d22acee18ffcc8ef5d80dc5215ee8ff37`。

### 复现媒体测试

从同一次工作流下载 `clickcapture-media-win64`，解压至空的 `apps/capture-studio/src-tauri/resources/bin/`。也可在配备 MinGW-w64 win32 线程模型交叉编译器、GCC、CMake、make、NASM、pkg-config、curl、xz 和 zstd 的 Ubuntu 24.04 上运行 `bash scripts/build-capture-media.sh`，复制 `.tmp/capture-media/bin/` 内容。

```powershell
node scripts/verify-capture-media.mjs
$bin = (Resolve-Path apps/capture-studio/src-tauri/resources/bin).Path
$env:CLICKVIDEO_FFMPEG_PATH = "$bin/ffmpeg.exe"
$env:Path = "$bin;$env:Path"
$env:CLICKCAPTURE_ENCODER = "libopenh264"
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml -- --nocapture
npm run smoke:capture -- --skip-registry
```

Windows 默认 `auto` 依次试写 NVENC、QSV、AMF、OpenH264。试写采用目标尺寸、帧率和像素转换，单次超时 8 秒。指定硬件编码器时先试该项，失败后尝试 OpenH264。仅调试构建可使用本机 `libx264`。软件路径采用 Constrained Baseline 和码率模式，1080p 目标 12 Mbit/s，4K 目标 35 Mbit/s。

本机调试构建实测 NVENC、QSV 和 OpenH264 都能各写出 5 帧 3840×2160、60 fps 的 MP4。自动模式下 1 秒合成工程用时 4.37 秒，FFprobe 读出 60 帧。强制 OpenH264 后，两处闪块与提示音的绝对偏差在 Signalsmith 路径为 20 和 4 毫秒，在 FFmpeg 备用路径为 48 和 6 毫秒。尚未实测 AMD 显卡。

### 签名和发布准备

- SignPath Foundation 需完成项目审核、GitHub 集成、默认制品配置和签名策略。核对 NSIS 中主程序及第三方 DLL 的签名范围。将提交凭据存入 GitHub Secret `SIGNPATH_API_TOKEN`。仓库变量使用 `SIGNPATH_ORGANIZATION_ID`、`SIGNPATH_PROJECT_SLUG` 和 `SIGNPATH_SIGNING_POLICY_SLUG`。
- 推送 `v*` 标签或手动选择 `sign=true` 会提交未签名制品。缺少凭据、签名失败、时间戳缺失或安装包 Authenticode 无效时，不能产生 `clickcapture-windows-nsis-signed`。目前尚未完成外部审核及真实签名验证。签名后还需在干净虚拟机上复验内部文件及安装、卸载流程。
- Azure Artifact Signing 作为后续备选。申请前确认主体资格和区域，准备主体证明、可验证的联系方式和订阅，完成身份验证并创建公信证书配置。记录同一区域的 `endpoint`、`signing-account-name`、`certificate-profile-name`。为受保护的发布环境配置 GitHub OIDC 联合身份，将签名权限限制在目标证书配置。当前未创建 Azure 资源或启用付费服务。

## 后续验证

- Windows 仍需实测其他显卡上的 Media Foundation 编码和回退、WGC 采集端共享纹理导入、设备丢失恢复、实体摄像头动态分割及长素材吞吐量。
- M1-2 仍需验证其他音频格式、繁体中文转换和纯英文轻量模型。国内镜像及安装后的桌面端全流程还需独立验证。
- M1-3 仍需完成可信签名实测及正式发布前的第三方许可和专利复核。
