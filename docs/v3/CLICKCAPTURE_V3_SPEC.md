# 项目 1：ClickCapture V3 桌面精修引擎与跨端采集规范

> **所属模块：** `apps/capture-studio/`  
> **对标定位：** 在 Rust + Tauri v2 生态下对标 **Screen Studio** 与 **Cap (`cap.so`)** 的开源无损桌面录屏与精修工作台——保持「30 秒极简出片 + `shotlist.json` 隐身接单采录」的用户心智，同时把底层渲染、音频同步、离线转写与跨端采录推进到商业级水准。

---

## 一、产品边界与极简交互宪章（V3 不变铁律）

底层计算引擎与能力虽然在 V3 大幅强化，但前端工作台必须严格守住 V2 的极简交互预算，绝不退化为堆满工程开关的调试台：

- **画布绝对主导**：预览画布面积占比 `≥ 70%`，字体字号严守 `≥ 12px`，`8px` 间距网格，禁用多层 `1px` 嵌套边框；
- **右侧属性栏**：固定 `300px` 宽度，维持 `画面` / `镜头` / `字幕与声音` 3 个 Tab，**总控件数量严格 `≤ 15` 个**（通过 `v2-phase1-clickcapture.test.mjs` 自动化断言）；
- **底部时间轴**：默认保持 `120px` 2 轨（画面主轨 + 镜头缩放胶囊轨），仅在有语音/字幕时展开可折叠词级条；
- **导出弹窗**：保持唯一 3 出口（`导出 MP4`、`导出 GIF`、`保存 / 交回 .cvcap`）；
- **新能力收敛方式**：二阶弹簧物理参数、动态模糊、Keystroke HUD 均由主题预设或简洁开关自动托管，不向主界面堆砌物理公式调参滑块。

---

## 二、M0（P0-1）止血设计：`export.rs` 音画同步与硬件编码

### 2.1 `TimelineSpan[]` 唯一事实源：彻底消除剪辑与变速音画漂移

V2 阶段 `apps/capture-studio/src-tauri/src/export.rs` 的致命缺陷在于：**视频循环跳过了 `cuts` 并按 `speed_ramps` 步进 `src_ms_f`，但音频分支却将未剪辑的原速 `mic.wav` 与 `system.wav` 直接传入 `amix`**。V3 在 M0 阶段立即重构为共享同一段表：

1. **区间归一化 (`build_timeline_spans`)**：
   - 输入：`duration_ms`、`recipe.cuts`、`recipe.speed_ramps`。
   - 先对 `cuts` 按 `start_ms` 排序并合并重叠/相邻区间，得到保留区间 `kept_ranges`。
   - 在每个保留区间内按 `speed_ramps` 边界切分，生成严格单调递增的保留段数组：
     ```rust
     #[derive(Debug, Clone)]
     pub struct TimelineSpan {
         pub src_start_ms: u64,
         pub src_end_ms: u64,
         pub out_start_ms: u64,
         pub out_end_ms: u64,
         pub rate: f64, // 0.25 ..= 8.0
     }
     ```
2. **视频采样**：按输出帧号 `f` 的时间 `out_ms = round(f * 1000.0 / fps)` 在 `TimelineSpan[]` 中查找所属 Span，计算精确源时间 `src_ms = span.src_start_ms + (out_ms - span.out_start_ms) * span.rate`，彻底消灭累计浮点误差。
3. **FFmpeg 同步音频滤镜链 (`build_audio_filter_complex`)**：
   - 当存在多于 0 个 `cuts` 或 `rate != 1.0` 的 `speed_ramps` 时，对每路存在音频的输入（`mic` / `system`）按每个 `TimelineSpan` 自动生成对应滤镜链：
     - 区间截取：`atrim=start={src_start_sec:.3}:end={src_end_sec:.3},asetpts=PTS-STARTPTS`
     - 变速链路（`build_atempo_chain(rate)`）：FFmpeg 单级 `atempo` 仅接受 `[0.5, 2.0]`（严格来说老版本建议 `[0.5, 2.0]` 保持音质），超出范围自动级联拆分：
       - 例 `rate = 3.0` → `atempo=2.0,atempo=1.5`
       - 例 `rate = 0.25` → `atempo=0.5,atempo=0.5`
     - 接缝平滑：相邻两个音频 Span 拼接处插入 `10ms` 轻微 `acrossfade=d=0.010:c1=tri:c2=tri`（若 `K > 1` 且相邻段长度均 `> 30ms`）以防止切音爆音，最后 `concat=n={K}:v=0:a=1`；
   - 两路轨道处理完后，再各自施加 `volume={vol:.2}` 并通过 `amix=inputs=2:duration=longest:normalize=0` 混音，配合 `-shortest` 输出，保证音画绝对对齐。

### 2.2 默认开启硬件编码自动探测

在 `export.rs` 增加 `probe_and_select_encoder()`，优先探测：`h264_nvenc`（`-preset p5 -rc vbr -cq 18`）→ `h264_qsv`（`-global_quality 20`）→ `h264_amf`（`-quality quality`）→ `h264_videotoolbox`（`-q:v 68`）。若用户传入或硬件初始化异常，自动透明回退（开发模式回退 `libx264`，分发构建按 LGPL 方案回退 `libopenh264` 或直连 Media Foundation）。

---

## 三、M1（P1-1）全链路 `wgpu` GPU 合成引擎与物理运镜

参考同为 Rust 生态的开源标杆 **Cap (`CapSoftware/Cap`)**，ClickCapture 在 M1 阶段将 `export.rs` 与桌面预览合成升级为统一 **`wgpu` + WGSL 渲染管线**，消除 CPU 逐像素嵌套循环与最近邻采样锯齿。

### 3.1 Rust GPU 合成器模块规划

```text
apps/capture-studio/src-tauri/src/gpu/
├── mod.rs
├── device.rs          # wgpu Instance / Adapter / Device 初始化与软渲兜底检测
├── d3d11_interop.rs   # Windows D3D11 共享纹理句柄零拷贝导入 (SendableD3D11Texture)
├── physics.rs         # 二阶弹簧阻尼相机/光标求解器 + 点击时空聚类防晕眩算法
├── text_glyphon.rs    # glyphon 词级高亮字幕 GPU 光栅化（严格对齐实时预览与导出）
├── pipeline.rs        # 7 阶段 WGSL RenderPass 调度与离屏 Readback/共享纹理导出
└── shaders/
    ├── background_card.wgsl  # 渐变/纹理背景 + 圆角 SDF 裁切 + 柔和投影
    ├── redaction_blur.wgsl   # 双遍可分离高斯模糊 / 马赛克 / 实心遮罩
    ├── camera_motion.wgsl    # 视口裁切 + 双线性/锐利插值 + 速度驱动 8-12 采样运动模糊
    └── overlay_elements.wgsl # 抗锯齿矢量光标 + 点击波纹 + Keystroke HUD + 摄像头 PiP
```

### 3.2 七阶段 WGSL 渲染管线职责

1. **Pass 1 — 背景底板与软阴影**：根据 `edit.frame.background` 或 `cvcap-theme.json` 绘制渐变/纹理背景，利用有符号距离场（SDF）绘制窗口软阴影。
2. **Pass 2 — 隐私打码与屏幕纹理预处理**：
   - 将 `.cvcap` 解码出的无光标 RGBA 纹理上传显存（Windows WGC 路径支持通过 D3D11 共享纹理零拷贝互操作）。
   - 对当前时间有效的所有 `redactions[]` 区域执行真**双遍可分离高斯模糊（`gaussian-blur`）**、14px 马赛克（`mosaic`）或纯色遮罩（`solid`），彻底取代 V2 中模糊等于马赛克的简陋实现。
3. **Pass 3 — 相机变换与速度驱动动态模糊（Motion Blur）**：
   - 当放大倍率 `scale >= 1.5` 且相速度低于阈值时，切换锐利边缘采样以保留 IDE 小字 1px 笔画锐度；
   - 计算当前帧与上一帧相机变换矩阵在画布四角的像素位移速度 $|\vec{v}|$ 及缩放速率 $|\dot{s}|$：仅当速度超过 `cameraPhysics.motionBlurThresholdPx` 时，在片元着色器中激活 **8–12 次采样方向性 + 径向缩放运动模糊**；静止或慢速移动时零采样开销。
4. **Pass 4 — 抗锯齿矢量光标与点击特效**：
   - 读取 `cursor.jsonl` + 二阶弹簧平滑后的 `(cx, cy)`，按 `shape`（`arrow`/`hand`/`ibeam` 等）绘制矢量 SDF 光标，支持速度方向微倾斜（`velocityTilt`）、按下缩放回弹、静止自动隐藏与点击扩散波纹。
5. **Pass 5 — 摄像头圆角 PiP 与可选人像抠图**：
   - 读取 `tracks.camera` 帧（若 `cameraPip.enabled`），支持圆角/圆形裁切与柔和描边阴影；若 `backgroundRemoval == "onnx-portrait"`，调用轻量 `ort`（ONNX Runtime）人像分割掩码羽化背景。
6. **Pass 6 — 按键组合浮层（Keystroke HUD）**：
   - 消费 `events.jsonl` 中的 `kind == "key"` 事件（严格跳过 `is_password` 密码窗口产生的任何键击），在屏幕底部生成克制的暗玻璃键帽胶囊（如 `Ctrl + S`，驻留 `1400ms` 渐隐）。
7. **Pass 7 — `glyphon` 词级高亮字幕烧录**：
   - 直接消费 `edit.captions.cues` 与样式预设（`cinema-subtitle` / `apple-glass` / `minimal-outline` / `editorial-serif`），在 GPU 上与画面一次光栅合成为最终帧，无需外挂笨重的 `libass`。

### 3.3 音频 P1 升级：`ssstretch` 内存无损变速

M1 阶段在导出器中引入 `ssstretch`（Signalsmith Stretch Rust 绑定），直接在 Rust 内存中对 48kHz 立体声 PCM 执行不变调时间拉伸（Time-Stretching）及 10ms 余弦交叉淡化接缝，替代超长命令行 FFmpeg `atempo` 级联，以支持连续变速曲线并杜绝接缝爆音。

---

## 四、二阶弹簧阻尼物理模型与防晕眩自动跟焦聚类

### 4.1 物理方程与固定子步长离散更新

废除 V2 固定的 `260ms smoothstep`，为**虚拟相机视口 $(f_x, f_y, s)$** 与 **光标位置 $(c_x, c_y)$** 建立统一二阶阻尼弹簧系统：

$$\ddot{x} + 2\zeta\omega_n\dot{x} + \omega_n^2(x - x_{\text{target}}) = 0$$

推荐出厂调校参数（默认隐藏在后端预设中，不占用 UI 控件名额）：

| 物理通道 | 自然频率 $\omega_n$ (rad/s) | 阻尼比 $\zeta$ | 行为特征 |
|---|---|---|---|
| **虚拟相机平移 $(f_x, f_y)$** | `10.0 – 14.0` | `0.90` | 起步有加速惯性，到位轻微柔和收敛不晃眼 |
| **虚拟相机缩放 $s$** | `10.5` | `0.92` | 接近临界阻尼，消除放大回弹引起的文字呼吸感 |
| **矢量光标位置 $(c_x, c_y)$** | `18.0 – 24.0` | `0.92` | 滤除手部微抖同时保持指针跟手度 |
| **点击按压回弹缩放** | `28.0` | `0.65` | 允许轻微弹性回弹，强化点击触感反馈 |

为确保 `30fps`、`60fps` 与 `120fps` 导出的物理轨迹完全一致，采用 **固定时间步长 `dt = 1/240s`（4.167ms）子步进积分**：

```rust
pub struct SpringState {
    pub value: f64,
    pub velocity: f64,
}

impl SpringState {
    pub fn step_to(&mut self, target: f64, omega: f64, zeta: f64, dt_total: f64) {
        let sub_dt = 1.0 / 240.0;
        let mut remaining = dt_total.max(0.0);
        while remaining > 1e-6 {
            let h = remaining.min(sub_dt);
            let accel = -2.0 * zeta * omega * self.velocity - omega * omega * (self.value - target);
            self.velocity += accel * h;
            self.value += self.velocity * h;
            remaining -= h;
        }
    }
}
```

### 4.2 防晕眩时空点击聚类算法

在 `recluster_events_to_zooms` 中实施以下防眩晕规则，避免连续操作时画面频繁推拉放大：

1. **短间隔合并**：相邻两次有效点击/键盘爆发若时间差 $\Delta t < 1800\text{ms}$，合并入同一个 `ZoomEntry` 驻留窗口，仅更新内部目标焦点（由弹簧相机在放大态内平滑平移跟焦，不回缩至 `1.0x`）。
2. **视口死区抑制**：若下一次点击坐标 $(n_x, n_y)$ 已落在当前放大视口中心 `55%` 安全区内（或同一 UIA 控件 `bbox` 内），保持相机绝对静止，消除无意义微晃。
3. **防裁切钳位（Edge Clamping）**：无论焦点多贴近屏幕边缘，视口裁切窗口始终被钳位在 `[0, 1]` 合法像素边界内，绝不露出画布外黑边。
4. **最短驻留门限**：单次放大窗口最短持续 `1400ms`，防止误触闪放。

---

## 五、M1（P1-2）全离线 ASR 点字删剪系统（`src-tauri/src/asr.rs`）

针对 `Inspector.tsx` 现有的占位回调 `onGenerateMockTranscript`，V3 基于 **`sherpa-onnx`（Rust Crate v2.0.4，Apache-2.0）+ `Silero VAD`** 构建全离线、跨平台、支持中英混读词级时间戳的转写与自动去气口管线。

### 5.1 架构与安装包体积控制

- **推理运行时直嵌**：在 Cargo 中链接 `sherpa-onnx` C++ ONNX Runtime 运行时（参照同类 Rust+Tauri 开源项目 Wisp 的实践，Windows 安装包仅增加约 **8–15 MB**，零 Python 依赖）。
- **语音模型按需下载与缓存**：模型文件存放在用户应用数据目录 `%LOCALAPPDATA%\ClickCapture\models\`（不打入安装包），支持官方 Hugging Face 与国内镜像源切换，写入前强制校验 **SHA-256** 摘要。

### 5.2 双模型配置与 Silero VAD 流水线

1. **预处理（`Silero VAD`）**：读取 `audio/mic.wav`（或混音流）→ 重采样为 16kHz 单声道 Float32 → 运行 Silero VAD 提取所有有效语音活动区段 `[speech_start_ms, speech_end_ms]` 与超过门限的静音气口区间 `[silence_start_ms, silence_end_ms]`。
2. **默认中英混读高精度模型（`Paraformer-zh-en-timestamp-onnx-offline` int8，~220M）**：
   - 基于 SANM + CIF 非自回归架构，在普通笔记本 CPU（Intel i7-10750H 基线）实测 RTF 低至 **0.04**（60 秒录屏音频仅约 **2.4 秒** 识别完毕），原生直接输出毫秒级中文单字与英文单词时间戳，将结果直接写回 `edit.json.captions.cues` 供用户「点字删剪」。
3. **多语种 / 自动标点 / ITN 模式（`SenseVoice Small` int8 ONNX）**：
   - 启用 `use_itn = 1` 自动恢复数字/标点与声学事件（笑声/掌声/停顿），CPU 实测 RTF 约 `0.06`；若工作台语言设为繁体中文，末端经过轻量 OpenCC 词库转换。
4. **纯英文超轻备选**：保留 `Moonshine Tiny`（27M 参数）或 `Whisper` 作为英文用户轻量化选项。

### 5.3 Tauri 命令契约与 UI 对接（不增加控件数量）

- 新增后台命令：
  - `capture_asr_status() -> { modelReady, activeModel, downloadingProgress }`
  - `capture_download_asr_model(modelId, mirror)`（通过 Tauri Event `clickcapture://asr-progress` 推送进度）
  - `capture_transcribe_audio(pkgPath, modelId) -> { cues: CaptionCue[], silences: TimeRange[] }`
  - `capture_auto_trim_silences(pkgPath, minSilenceMs) -> EditRecipe`（将超长气口一键转化为 `reason: "silence"` 的 `cuts[]`）
- `Inspector.tsx` 复用现有的「一键语音转字幕」按钮（首次点击若未下载模型则在弹窗/行内提示下载进度，完成后自动填入可点选的 `captionWords` 列表）。

---

## 六、声明式主题系统（`cvcap-theme.json`）

为了在不违背 `≤15` 个界面控件红线的前提下支持社区美化与品牌定制，V3 定义外部可加载的声明式主题包格式：

```json
{
  "schema": "clickvideo.theme/1",
  "id": "midnight-glass",
  "name": "午夜玻璃",
  "frame": {
    "background": { "type": "gradient", "from": "#131722", "to": "#07090E", "noiseOpacity": 0.03 },
    "radius": 18,
    "shadow": 0.72,
    "borderHighlight": "rgba(255,255,255,0.10)"
  },
  "cursor": {
    "style": "macos-crisp",
    "fill": "#FFFFFF",
    "stroke": "#0B0D12",
    "rippleColor": "#38BDF8"
  },
  "captionPreset": "apple-glass"
}
```

工作台仅在现有「背景底色 / 主题预设」选择器中加载本地目录 `%APPDATA%\ClickCapture\themes\*.json` 与内置 6 套预设。

---

## 七、M3（P2-1）跨平台采集架构（`CaptureBackend` Trait）

在 `M3` 阶段将 `wgc_capture.rs`、`uia.rs` 与 `audio_capture.rs` 抽象为统一跨端 Trait，同时以单调纳秒时基消除平台初始偏移：

```rust
pub trait CaptureBackend: Send + Sync {
    fn list_targets(&self) -> Result<Vec<CaptureTarget>, String>;
    fn capabilities(&self) -> BackendCapabilities;
    fn start(&mut self, target: &CaptureTarget, tx: crossbeam_channel::Sender<RawFramePacket>) -> Result<(), String>;
    fn stop(&mut self);
}

pub struct BackendCapabilities {
    pub cursor_excluded_from_pixels: bool, // 若 false（如特定 Wayland 合成器），强制写入 cursorBaked: true
    pub supports_dirty_regions: bool,
    pub zero_copy_gpu_handle: bool,
}

pub trait AccessibilityProvider: Send + Sync {
    fn query_at_point(&self, global_x: i32, global_y: i32) -> Option<UiaControlInfo>;
}
```

| 平台 | 屏幕采集与零拷贝 | 光标与控件语义 | 音频内录与时钟基准 |
|---|---|---|---|
| **Windows 10/11** | `WGC` (`SetIsCursorCaptureEnabled(false)`, Win11 24H2+ `DirtyRegions`) / `DXGI DD` (`MoveRects`) | `GetCursorPos`+`GetCursorInfo` (120Hz) + `UIAutomation` (`is_password`) | `WASAPI Loopback` + `QueryPerformanceCounter` → 单调纳秒 |
| **macOS 12.3+** | `screencapturekit` (`showsCursor = false`) + `IOSurface` / Metal 零拷贝（Apple Silicon 60fps 全功能仅 ~1.9% 单核 CPU） | `CGEventTap` / `NSCursor` + `Accessibility API (AXUIElement)`（检测 `AXSecureTextField`） | `ScreenCaptureKit` 音频流 + `mach_absolute_time` → 单调纳秒 |
| **Linux (Wayland)** | `lamco-pipewire` (`v0.11.0`, DMA-BUF 零拷贝 + `damage` 脏矩形) | 提取 PipeWire 硬件光标元数据；若检测到 `xdg-desktop-portal-hyprland` 等合成器未分离光标，强制置位 `manifest.video.cursorBaked = true` 禁用二次光标绘制 | `PipeWire` 音频节点 + `CLOCK_MONOTONIC` 纳秒对齐 |
