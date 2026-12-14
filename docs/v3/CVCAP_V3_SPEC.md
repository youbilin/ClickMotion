# 共享协议规范：CVCap V3（`.cvcap` 无损分层采集包与开放传输标准）

> **所属模块：** `packages/cvcap/`（Rust Crate `cvcap` + Node/Browser SDK `@cvcap/core` + JSON Schemas）  
> **许可定位：** **严格保持 MIT / Apache-2.0**（零 EPL/GPL 传染依赖），是 **ClickCapture** 与 **ClickMotion** 之间唯一的数据契约，也是 V3 长期演化为桌面端通用无损操作记录标准的核心基座。

---

## 一、从 V2 到 V3：编码剪刀差与吞吐瓶颈诊断

V2 验证了「无光标 4:4:4 RGBA 瓦片流 + 120Hz `cursor.jsonl` + UIA `events.jsonl` + `shotlist.json`」的架构价值，但 V2 仅实装了 `cvf-tile-qoi` 与 `cvf-tile-webp` 两种编码，在 **4K60 真实录屏**（原始带宽 `3840 × 2160 × 4 × 60 ≈ 1,990 MB/s`）下暴露出明显的工程矛盾：

1. **速度-体积剪刀差**（基于 CLIC2021 585 张 24-bit RGB、总计 4,091.84 MB 严格无损公开基准）：
   - `Lossless WebP (m1)`：体积压至 **36.6%**，解码 110.5 MB/s，但单核编码仅 **5.7 MB/s**（`m5` 更跌至 3.7 MB/s），页面滚动或视频窗口波动时 4K60 必然严重掉帧。
   - `QOI`：单核编码高达 **214.7 MB/s**、解码 **215.7 MB/s**，但缺少调色板与 2D 行预测，体积仍占 **55.7%（2,280 MB）**，长时间录屏磁盘占用高，且缺乏二次熵压缩协同。
2. **高动态全屏兜底缺失**：V2 规格文档虽预留了 `"mkv-ffv1"`，但 Rust/Node 读写器尚未实装。窗口内播放全屏动画或 3D 预览（脏瓦片 `>85%`）时缺乏高效兜底通道。
3. **软件全帧扫描开销**：目前通过全帧内存与上一帧做 `u64` 比对来找脏瓦片，尚未利用 Windows 11 24H2 WGC 原生 `DirtyRegions` 与 DXGI Desktop Duplication 的 `DirtyRects` / `MoveRects`。
4. **WebView2 / 浏览器端主线程阻塞**：`packages/cvcap/src/browser.js` 目前在 UI 主线程使用纯 JS 解码 QOI 并同步拉取瓦片，在 4K 高帧率拖动时间轴时容易造成工作台界面掉帧。

---

## 二、V3 编码选型矩阵与定位策略

| 编码格式 | `manifest.video.encoding` | 严格无损体积比（CLIC2021） | 单核编码吞吐 | 单核解码吞吐 | V3 协议定位 |
|---|---|---|---|---|---|
| **ZPNG（PNG 行滤波 + Zstd）** | `"cvf-tile-zpng"` | **42.9%**（1,756 MB） | **157.9 MB/s** | **169.9 MB/s** | **V3 默认实时采集格式**：比 WebP-m1 快 **27.8×**，比 QOI 省 **23%** 体积，且支持 UI 瓦片字典与 `rayon` 多核扩展 |
| **LZ4 原始/差分瓦片** | `"cvf-tile-lz4"` | 高于 Zstd（视画面重复度） | **接近 `memcpy`** | **接近 `memcpy`** | **V3 低配极速临时模式**：面向核显/低功耗笔记本极限降 CPU，支持离线 `repack` 为 ZPNG |
| **QOI** | `"cvf-tile-qoi"` | 55.7%（2,280 MB） | 214.7 MB/s | 215.7 MB/s | **向后兼容保留**：继续完整支持 V2 资产读写与极简调试流 |
| **Lossless WebP (VP8L)** | `"cvf-tile-webp"` | 36.6% (`m1`) / 36.1% (`m5`) | 5.7 / 3.7 MB/s | 110.5 / 82.8 MB/s | **向后兼容 & 静态/低频网页快照**：适用于 Playwright `capture_web` 单帧或离线压缩 |
| **FFV1 v3 (`GOP=1`)** | `"mkv-ffv1"` | 归档级高压缩（SD 实测 ~31–54%） | 多 Slice 并行 / Vulkan GPU | 多 Slice 并行 | **V3 高动态全屏兜底**：`GOP=1` 严格保住 `<15ms` 随机寻帧；Vulkan 版在 RTX 4090 上 1080p24 实测 198 fps（7.91× 实时） |
| **AV1 / HEVC SCC** | *不进入 `.cvcap` 中间容器* | 屏幕静态文字极优 | SVT-AV1 1080p p6 达 30–60+ fps | 软硬件解码 | **仅作终版交付可选编码**：长 GOP 帧间依赖破坏 `<15ms` 毫秒随机寻帧，且 4K60 严格无损实时缺乏独立公开基准 |

> **为什么不在 `.cvcap` 中采用 JPEG-XL 无损或 HALICfast？**  
> JPEG-XL 无损虽能压至 34.2%–40.3%，但 Chromium/WebView2 长期缺乏稳定原生支持，高压缩档解码仅 27.9 MB/s；HALICfast/fNBLI 则属于实验性算法，缺乏生产级 Rust 与浏览器双端生态库。

---

## 三、`screen.cvf` V3 二进制格式扩展规范（严格兼容 v1）

`screen/screen.cvf` 继续沿用 Little-Endian 二进制流与 `screen/frames.idx` 24 字节定长索引记录（`tMs: u32`, `kind: u8`, `keyframeIndex: u32`, `offset: u64`, `length: u32`），保证 V2 读写器逻辑结构零破坏。

### 3.1 文件头（16 Bytes）

```text
Offset  Size  Type   Field     Value / Notes
0x00    4     [u8;4] magic     "CVCF"
0x04    2     u16    version   1 (保持 v1 兼容；新增特性通过 codec 与 flags 区分)
0x06    2     u16    codec     1 = WebP (VP8L)
                               2 = QOI
                               3 = ZPNG (V3 默认)
                               4 = LZ4  (V3 极速临时模式)
0x08    4     u32    width     画布像素宽度
0x0C    4     u32    height    画布像素高度
```

### 3.2 `cvf-tile-zpng`（`codec = 3`）瓦片净荷精确规范

对每个关键帧（整帧视作 1 个大矩形或按 `tileSize` 切分并行编码）与每个 `DELTA_TILES` 脏瓦片，执行以下步骤：

1. **输入像素**：严格保持 `RGBA 4:4:4`（`width * height * 4` 字节，绝不做 4:2:0 色度抽样）。
2. **PNG 轻量行预测滤波**：对瓦片内每一行 `y ∈ [0, tileH)`，逐字节（按 4 字节 pixel stride）计算预测残差。V3 支持三种低开销自适应行滤波（避免完整 PNG 5 种启发式遍历的高 CPU 开销）：
   - `filter = 0` (`None`)：纯色或极大梯度噪声块直接旁路；
   - `filter = 1` (`Sub`)：左邻像素差分 `raw[x] - raw[x - 4]`，适合水平文字与表格线条；
   - `filter = 2` (`Up`)：上邻行像素差分 `raw[x] - prevRow[x]`，适合垂直菜单栏；
   - `filter = 4` (`Paeth`)：经典 Paeth 预测，适合抗锯齿字体与渐变 UI（可选用于关键帧或高质量档）。
   - 每行头部写入 1 字节 `rowFilterId`，总滤波缓冲大小为 `tileH * (1 + tileW * 4)`。
3. **Zstandard 压缩**：使用 `zstd`（level `1`–`3`，默认 `level = 1` 保证实时吞吐），可选挂载**预训练 UI 瓦片字典**（`dictId != 0` 时加载 `packages/cvcap/dicts/ui_v1.zstd`，大幅提升 128px 小块字体与深/浅主题背景重复段的压缩率）。
4. **Chunk 内单瓦片二进制封装**（兼容原有 `[col: u16, row: u16, tileLen: u32, tileBytes...]` 外壳）：

```text
tileBytes 内部布局 (ZPNG Payload):
┌─────────────┬──────────────┬────────────────┬──────────────┬───────────────┬──────────────────────┐
│ tileW: u16  │ tileH: u16   │ filterMode: u8 │ zstdLevel:u8 │ dictId: u16   │ zstdCompressedStream │
│ (LE, px)    │ (LE, px)     │ (0=Auto/1/2/4) │ (1..=3)      │ (0 = no dict) │ ([u8; tileLen - 8])  │
└─────────────┴──────────────┴────────────────┴──────────────┴───────────────┴──────────────────────┘
```

5. **多核并行流水线（Rust）**：在采集编码线程中，将脏瓦片切片交由 `rayon::par_iter()` 并行执行「行滤波 + Zstd 压缩」，在主写入通道按 `frames.idx` 单调顺序落盘，确保单核突破 157 MB/s、4–8 核下轻松覆盖 4K60 高频滚动流量。

### 3.3 `cvf-tile-lz4`（`codec = 4`）极速模式与离线重压

- **`tileBytes` 布局**：`[tileW: u16, tileH: u16, flags: u8 (bit0=1 表示含 Sub 行滤波, 0 表示原始 RGBA), reserved: u8, lz4CompressedSizePrefixedBlock...]`（使用 `lz4_flex::block::compress_prepend_size`）。
- **定位与闭环**：录屏结束后，ClickCapture 可在空闲后台或用户点击「归档压缩」时调用 `cvcap_cli repack --codec zpng <pkg.cvcap>`，在**零像素损失**前提下将临时 LZ4 流重编为 ZPNG，回收 30%–55% 磁盘空间。

---

## 四、`mkv-ffv1` 高动态全屏兜底规范

当目标窗口正在播放全屏视频、3D 渲染预览或持续大面积滚动（连续 `N >= 8` 帧脏瓦片占比 `> 85%`）时，纯瓦片流失去静止复用优势。V3 在 `packages/cvcap` 中正式实装规格预留的 `mkv-ffv1`：

1. **封装形式**：
   - 录屏初始化或片段切换时，将画面流落盘为 `screen/screen.mkv`（或在混合录制模式下按 Segment 绑定 `tracks.screenMkv`），`manifest.video.encoding = "mkv-ffv1"`。
2. **FFV1 v3 确定性编码参数**：
   - 强制 `GOP = 1` 全帧内帧（`-g 1`），彻底消除帧间依赖，保住 `getFrameAt(tMs)` `<15ms` 的随机寻帧承诺；
   - 启用 FFV1 Version 3 + 多 Slice 并行 + 帧内 CRC 校验：
     `-c:v ffv1 -level 3 -coder 1 -context 1 -g 1 -slices 16 -slicecrc 1`
   - 像素格式严格锁定无损 RGB 可逆色彩变换（RCT）：`-pix_fmt bgr0` 或 `-pix_fmt rgb24`（见下条回归门禁）。
   - **硬件加速探测**：若运行主机具备支持 FFV1 Vulkan 视频编码的驱动与新版 FFmpeg，优先探测 `ffv1_vulkan`（公开实测 RTX 4090 上 1080p24 达 198 fps / 7.91× 实时），否则无缝回落至 16-slice CPU 多核编码。
3. **FFmpeg Ticket #8635 无损回归门禁**：
   - 历史版 FFmpeg 在特定版本的 `bgr0` → `ffv1` 路径中曾出现过非零误差（#8635）。因此 `packages/cvcap` 测试套件必须内置 **FFmpeg `framemd5` 像素级往返测试**：生成含边界色值的合成 RGBA 帧 → 写入 `mkv-ffv1` → 解码还原 RGBA → 校验原始字节与解码字节 `SHA-256` / `framemd5` 100% 一致，否则拒绝启用 `bgr0` 并自动切换已验证的无损像素路径（如 `gbrp` / `rgba`）。
4. **上层透明性**：`CvcapReader`（Node 与 Rust）对 `cvf-tile-*` 与 `mkv-ffv1` 暴露完全一致的 `getFrameAt(timeMs)` 接口，`ClickCapture` 工作台与 `ClickMotion` 原语无需关心底层存储形态。

---

## 五、`manifest.json` 与 `edit.json` V3 向后兼容 Schema

V3 严守 `clickvideo.cvcap/1` 与 `clickvideo.edit/1` 的增量兼容原则：**所有新增字段均为可选，缺失时解析器自动填充 V2 安全默认值**。

### 5.1 `manifest.json` 增量字段

```ts
export interface CvcapManifestV3 {
  schema: 'clickvideo.cvcap/1';
  id: string;
  shotId?: string | null;
  createdAt: number;
  source: {
    mode: 'window' | 'region' | 'display';
    appName: string;
    windowTitle: string;
    os: 'windows' | 'macos' | 'linux';
    compositor?: string; // 如 "wgc" | "screencapturekit" | "pipewire-mutter" | "pipewire-hyprland"
  };
  video: {
    width: number;
    height: number;
    dpiScale: number;
    nominalFps: number;
    durationMs: number;
    encoding: 'cvf-tile-zpng' | 'cvf-tile-lz4' | 'cvf-tile-qoi' | 'cvf-tile-webp' | 'mkv-ffv1';
    tileSize: number;
    keyframeIntervalMs: number;
    frameCount: number;
    /** V3 新增：当 Wayland 等合成器无法把光标从画面像素剥离时置 true，禁用前端二次光标绘制 */
    cursorBaked?: boolean;
    /** V3 新增：跨端统一单调纳秒时基标志 */
    clockBase?: 'monotonic-ns';
    /** V3 新增：脏矩形来源审计 */
    dirtySource?: 'wgc-dirty-regions' | 'dxgi-dd' | 'pipewire-damage' | 'cpu-simd';
  };
  tracks: {
    framesIndex: string | null;
    screenStream: string | null;
    screenMkv?: string | null; // V3 新增：mkv-ffv1 媒体路径
    cursor: string | null;
    events: string | null;
    micAudio: string | null;
    systemAudio: string | null;
    camera: string | null;     // V3 启用：独立人像流 (如 camera.webm / camera.mp4)
    edit: string | null;
  };
}
```

### 5.2 `edit.json` (`clickvideo.edit/1`) 增量字段

```ts
export interface CvcapEditRecipeV3 {
  schema: 'clickvideo.edit/1';
  aspectRatio: '16:9' | '9:16' | '1:1';
  themeId?: string; // V3 新增：关联声明式 cvcap-theme.json 预设 ID
  frame: {
    background: { type: 'gradient' | 'solid'; from?: string; to?: string; color?: string };
    padding: number;
    radius: number;
    shadow: number;
  };
  cursor: {
    scale: number;
    smoothing: number;
    hideWhenIdleMs: number;
    clickRipple: boolean;
    /** V3 新增：二阶弹簧参数与速度倾斜开关 */
    springOmega?: number;      // 默认 20.0 rad/s
    springZeta?: number;       // 默认 0.92
    velocityTilt?: boolean;    // 默认 true
  };
  /** V3 新增：虚拟相机二阶弹簧与运动模糊配置 */
  cameraPhysics?: {
    stiffnessOmega: number;       // 默认 12.0 rad/s
    dampingZeta: number;          // 默认 0.92
    motionBlurEnabled: boolean;   // 默认 true
    motionBlurThresholdPx: number;// 默认 18 px/frame
    motionBlurSamples: number;    // 8..=12
  };
  /** V3 新增：按键组合浮层 */
  keystrokeHud?: {
    enabled: boolean;
    position: 'bottom-center' | 'bottom-left' | 'bottom-right';
    durationMs: number;           // 默认 1400
  };
  /** V3 新增：摄像头画中画设置 */
  cameraPip?: {
    enabled: boolean;
    corner: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
    sizeRatio: number;            // 占画布宽度比例，默认 0.18
    radius: number;               // 圆形或圆角半径
    backgroundRemoval: 'none' | 'onnx-portrait';
  };
  zooms: Array<{ id: string; startMs: number; endMs: number; fx: number; fy: number; scale: number; source?: 'auto' | 'manual'; focusPoints?: Array<{ t: number; fx: number; fy: number }> }>; // t 为源时间（毫秒），仅用于自动镜头内的平移
  speedRamps: Array<{ id: string; startMs: number; endMs: number; rate: number }>;
  cuts: Array<{ id: string; startMs: number; endMs: number; reason?: 'transcript' | 'silence' | 'manual' }>;
  redactions: Array<{
    id: string;
    x: number; y: number; w: number; h: number;
    mode: 'gaussian-blur' | 'blur' | 'mosaic' | 'solid'; // V3 区分真高斯模糊与马赛克，向后兼容 'blur'
    startMs: number; endMs: number;
  }>;
  captions: {
    style: 'editorial-serif' | 'cinema-subtitle' | 'apple-glass' | 'minimal-outline';
    cues: Array<{ id: string; word: string; startMs: number; endMs: number; emphasis?: boolean }>;
  };
  audio: { micVolume: number; systemVolume: number };
}
```

---

## 六、OS 级脏矩形采集与降级决策树

为消除全帧 BGRA 扫描带来的无效 CPU 占用，采集后端必须在会话启动时执行**运行时系统能力探测**：

```mermaid
flowchart TD
  Start["启动桌面采集会话"] --> OS{"当前操作系统?"}

  OS -- "Windows" --> WinBuild{"Win11 Build >= 26100 (24H2+)?"}
  WinBuild -- "是" --> WgcDirty["启用 WGC GraphicsCaptureDirtyRegionMode\n读取 Direct3D11CaptureFrame.DirtyRegions"]
  WinBuild -- "否 (Win10 / Win11 <=23H2)" --> TargetMode{"采集目标类型?"}
  TargetMode -- "全屏 Display" --> DxgiDD["使用 DXGI Desktop Duplication\n读取 DirtyRects + MoveRects (滚动矢量)"]
  TargetMode -- "单窗口 / 区域" --> SimdDiff["WGC 采集 + AVX2/SIMD 分块并发比对"]

  OS -- "macOS 12.3+" --> SCK["ScreenCaptureKit (showsCursor=false)\nIOSurface 零拷贝 + 脏区/SIMD 分块比对"]
  OS -- "Linux Wayland" --> PipeWire["lamco-pipewire DMA-BUF + damage 元数据\n检测合成器是否支持硬件光标分离"]

  WgcDirty --> TileMap["脏矩形映射至 tileSize 网格 -> rayon 并行 ZPNG 编码"]
  DxgiDD --> TileMap
  SimdDiff --> TileMap
  SCK --> TileMap
  PipeWire --> TileMap
```

**关键工程细节**：
- **Win11 23H2 及更早版本规避**：旧版 WGC 虽然部分头文件可见，但 `DirtyRegions` 在 24H2 之前不会下发真实局部矩形（整帧失效），必须以 `RtlGetVersion` 精确判定 `BuildNumber >= 26100` 后再开启，否则严格走 DXGI DD 或 SIMD Diff 降级路径。
- **`MoveRects` 滚动优化**：当用户在 VS Code / 浏览器长页面滚动时，DXGI `MoveRects` 指示整块区域仅做了平移。V3 写入器预留将纯平移块标记或快速复用上一帧工作区矩形的能力，进一步压缩滚动场景的脏瓦片数量。

---

## 七、浏览器 / WebView2 高性能预览管线（Rust-WASM + WebWorker + WebGPU）

V3 彻底淘汰 `packages/cvcap/src/browser.js` 的主线程纯 JS 解码模式，确保 4K60 时间轴拖动全程 `60fps` 无卡顿：

```text
[ClickCapture asset_server.rs]
   ├── HTTP 静态响应附加 COOP/COEP 响应头 (激活 SharedArrayBuffer)
   └── 二进制 WebSocket (/ws/cvcap/:id) 按 Seek 请求或帧范围流式推送 frames.idx + 脏瓦片 Chunk
          │
          ▼
[WebWorker: cvcap-decode.worker.ts]
   ├── 加载 packages/cvcap/rust 编译的 cvcap-wasm (ZPNG / QOI / LZ4 / 帧 LRU)
   └── 将解码后的 DirtyTile RGBA 或整帧写入 SharedArrayBuffer（或零拷贝 Transferable）
          │
          ▼
[主线程 / OffscreenCanvas WebGPU 合成器]
   ├── 首帧/关键帧：device.queue.writeTexture 上传整帧 RGBA 纹理
   ├── 增量帧：仅对脏瓦片包围盒调用 queue.writeTexture 局部覆写显存纹理
   └── 片段着色器同屏执行圆角、投影、高动态缩放与高亮（不支持 WebGPU 时自动降级 Canvas2D）
```

---

## 八、P2 开放标准生态演进（`packages/cvcap` 独立输出）

当 `M2` 阶段 `ZPNG`、`FFV1` 兜底与 WASM/WebGPU 播放器通过全套回归验证后，在 P2 阶段按 MIT/Apache-2.0 独立发包，把 `.cvcap` 打造为桌面无损操作记录领域的 **「asciinema `.cast`」**：

1. **双语言标准库发布**：
   - npm：`@cvcap/core`（Node + Browser + WASM 绑定）
   - crates.io：`cvcap`（读写库 + 编解码 trait + 校验器）
2. **独立 CLI 工具 `cvcap-cli`**：
   - `cvcap-cli inspect <pkg.cvcap>`：输出轨道信息、跳过帧占比、体积节省率；
   - `cvcap-cli verify <pkg.cvcap>`：完整性与 `framemd5` / CRC 校验；
   - `cvcap-cli repack --codec zpng <pkg.cvcap>`：LZ4/QOI 无损重压为 ZPNG；
   - `cvcap-cli import-mp4 <in.mp4> -o <out.cvcap>`：外部 OBS/屏幕录制 MP4 导入包装（标记 `cursorBaked: true`）；
   - `cvcap-cli export-otio <pkg.cvcap> -o <proj.otio>`：导出 **OpenTimelineIO (`.otio`)** / FCPXML（自动预先将 `.cvcap` 扁平化转码为无损或 ProRes/FFV1 代理片，供 DaVinci Resolve / Premiere Pro / Final Cut 接力精剪）。
3. **开发者生态入口**：
   - **GitHub Action (`cvcap-render-action`)**：开源仓库 PR 提交 `.cvcap` 后自动渲染带微距缩放的高清 MP4/GIF 预览评论；
   - **VS Code `.cvcap` 预览插件**：在 IDE 内直接双击打开并拖动回放录屏包与 UIA 事件点。
