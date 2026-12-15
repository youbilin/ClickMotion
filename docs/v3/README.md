# ClickVideo V3 架构演进总览、边界宪章与实施路线图

> **状态：** V3 工程设计基准（基于 V2 三元架构与 2026 竞品/工程深度调研制定）  
> **核心定位：** 锁定 **ClickCapture（桌面无损精修工作台）**、**CVCap（开放无损分层协议）** 与 **ClickMotion（AI 深度视频引擎）** 的三元物理隔离边界，集中攻坚 **GPU 零拷贝合成、ZPNG/FFV1 屏幕编码、确定性非截帧渲染、ELK+AABB 零幻觉 Agent 编排、离线 ASR/高质量 TTS 与 LGPL 合规分发** 六大升级主线。

---

## 一、V3 规格文档导航

| 文档 | 目标读者 | 核心内容与交付契约 |
|---|---|---|
| **总览与路线图（本文）** | 全体架构师、研发与 AI Agent | V2→V3 瓶颈复盘、全景架构、6 条边界宪章、技术选型与许可矩阵、M0–M3 分阶段路线图 |
| [CVCAP_V3_SPEC.md](./CVCAP_V3_SPEC.md) | 协议层 / Rust / WASM / WebGPU 开发者 | `cvf-tile-zpng` 与 `cvf-tile-lz4` 二进制布局、`mkv-ffv1` 高动态兜底、OS 脏矩形决策树、Rust-WASM + WebGPU 预览与 V3 Schema |
| [CLICKCAPTURE_V3_SPEC.md](./CLICKCAPTURE_V3_SPEC.md) | 桌面端 / Rust / Tauri / 图形音频开发者 | `export.rs` 音画同步修复、`wgpu` + `glyphon` + `D3D11` GPU 合成、二阶弹簧与防晕眩聚类、`sherpa-onnx` 离线 ASR、跨端 `CaptureBackend` |
| [CLICKMOTION_V3_SPEC.md](./CLICKMOTION_V3_SPEC.md) | AI 编排 / 渲染引擎 / MCP / 音频开发者 | 物理核并发 + 片段哈希缓存 + CDP `beginFrame` `FrameDriver`、ELK 超图布局 + DOM AABB 门禁、7 原语与 `@shikijs/magic-move`、TTS/对齐与 LUFS 母带 |
| [DELIVERY_TESTING_AND_COMPLIANCE.md](./DELIVERY_TESTING_AND_COMPLIANCE.md) | 构建发布 / QA / 法务合规工程师 | 许可证边界、`serversideup/ffmpeg-lgpl-builds` 侧载与 `libopenh264` / Media Foundation、SignPath → Azure Artifact Signing、V3 回归测试矩阵与渐进回滚 |
| [ClickCapture M1 开发与验证记录](./CLICKCAPTURE_M1_PROGRESS.md) | 桌面端 / QA | Windows 摄像头分轨与画中画、DX12 与 D3D11 共享纹理、Media Foundation 硬件 MP4 导出、4K60 局部上传与异步回读、逐帧校验与失败回退、离线转写、安装包与签名 |
| [CVCap M2 开发与验证记录](./CVCAP_M2_PROGRESS.md) | 协议层 / Rust / Node / Browser | ZPNG 滚动寻帧、并行 LZ4、FFV1 高动态自动切换与逐帧验证、WGC 增量转换、DXGI 移动矩形、浏览器 Worker 和 WebSocket 按需读取 |
| [ClickMotion M2 开发与验证记录](./CLICKMOTION_M2_PROGRESS.md) | 渲染引擎 / QA | 动态 4K 瓦片与七原语基准、CC0 转场选音、母带复用、内存与并发调度、色彩范围、CDP 帧序复现与缓存校验、暗色颗粒与光晕、共享元素 FLIP、百炼、自部署 Qwen、通用配音网关、Paraformer 与 WhisperX 对齐 |
| [ClickMotion V3 编排技能](../../skills/clickmotion-v3/SKILL.md) | 视频制作 / Agent | 六工具流程、七原语示例、配音与对齐选型、几何报错修复和导出检查 |

---

## 二、从 V2 到 V3：为什么必须升级，以及只改什么

ClickVideo V2 成功跑通了「`packages/cvcap` + `apps/capture-studio` + `apps/motion-engine`」的物理拆解与闭环 E2E，确立了两大难以被商业竞品复制的结构性壁垒：
1. **源头像素与交互语义解耦**：相较于 Screen Studio、FocuSee、Tella 将屏幕直接录成有损 H.264/HEVC、仅在后期叠加虚拟镜头的做法，ClickCapture 在采集端强制关闭系统指针与采集边框，输出无光标 RGB 4:4:4 瓦片流 + 120Hz `cursor.jsonl` + UIA 控件 `bbox` + 双轨 48kHz WAV。
2. **源码证据驱动的 AI 叙事 + Human-in-the-loop Shotlist**：相较于 Remotion / HyperFrames 等纯程序化引擎缺少原生桌面高清素材源，ClickMotion 先做 Stage 1 一手源码取证，再通过 `shotlist.json` / `cvcap://shoot?list=...` 交由人类在隐身提词器引导下花 4–8 秒精准实拍，避免 AI 盲操桌面 GUI 的高失败率。

然而，结合 **2024–2026 竞品基准调研（Cap `cap.so`、Screen Studio、HyperFrames、Remotion、SGA/Code2Video）** 与 V2 代码审计，当前版本存在 **四处明确的高影响工程瓶颈**，这正是 V3 要彻底击穿的目标：

| 模块 | V2 实装现状与代码锚点 | V3 必须解决的核心瓶颈 |
|---|---|---|
| **ClickCapture** (`apps/capture-studio`) | `export.rs` 单线程 CPU 像素合成 + 写死 `libx264`；`Inspector.tsx` 的 `onGenerateMockTranscript` 仍为占位模拟 | 1. 剪辑 `cuts` 与变速 `speed_ramps` 仅作用视频帧、未同步音频导致音画脱节<br>2. 4K60 CPU 合成慢、字幕未烧录、模糊用 14px 马赛克、摄像头 PiP 未落地<br>3. 固定 `260ms` `smoothstep` 缺弹簧物理与运动模糊、缺 Keystroke HUD<br>4. 缺真实离线 ASR、仅支持 Windows、安装包未签名且依赖本机 `ffmpeg.exe` |
| **CVCap 协议** (`packages/cvcap`) | 仅支持 `cvf-tile-qoi`（55.7% 体积）与 `cvf-tile-webp`（单核 5.7 MB/s）；主线程纯 JS 解码 | 1. 速度-体积剪刀差明显，缺乏 157.9 MB/s + 42.9% 体积甜点 `ZPNG`<br>2. 高动态 `mkv-ffv1` 未实装；未接入 Win11 24H2 `DirtyRegions` / DXGI `MoveRects`<br>3. WebView2/Browser 4K 预览主线程解码掉帧，需迁至 Rust-WASM + WebWorker + WebGPU |
| **ClickMotion** (`apps/motion-engine`) | `master-renderer.mjs` 串行 `page.screenshot(png)`；`continuous-canvas.js` 需手算 1080p 坐标；纯正弦 `score-engine.mjs` | 1. 逐帧 PNG 压缩与串行渲染极慢，且局部修改不能复用未变分镜缓存<br>2. Agent 手算坐标易重叠/侵占 `0.82H` 字幕区，缺乏零渲染 AABB 几何自检<br>3. `code-magic-move.js` 仅用轻量正则分词；缺图表/泳道原语与跨镜共享元素 FLIP<br>4. 配乐像电子测试音、无 LUFS 母带、能量包络对齐漂移、缺高自然度中英 TTS |

---

## 三、ClickVideo V3 全景架构

```mermaid
flowchart LR
  subgraph AgentLayer["Coding Agent 协同层 (DeepSeek / Claude / Codex / Gemini)"]
    Skills["V3 模块化 Skills\n(轻路由 + 按需子规范)"]
    MCP["ClickMotion 6 工具 MCP\n(零膨胀: 内嵌几何门禁与缓存)"]
    Skills --> MCP
  end

  subgraph Motion["项目 2: ClickMotion V3 (apps/motion-engine)"]
    M_Script["Stage 1-3 证据门禁\n(Tree-sitter 符号提取 + 5-beat + carryOver)"]
    M_Layout["ELK 超图联合布局 + DOM AABB 几何门禁\n+ contact-sheet.png"]
    M_Prim["7 大非 PPT 原语 + 共享元素 FLIP\n(@shikijs/magic-move + benchmark-motion + sequence-lane)"]
    M_Voice["插件化 TTS (Kokoro-82M / Fish / MiniMax)\n+ WhisperX/Paraformer 对齐 + CC0 Foley/LUFS"]
    M_Render["物理核并发 + segHash 片段缓存\n+ FrameDriver (CDP beginFrame / Seek) + 硬件编码"]
    MCP --> M_Script --> M_Layout --> M_Prim --> M_Render
    M_Voice --> M_Render
  end

  subgraph Protocol["共享开放协议层 (packages/cvcap, MIT/Apache-2.0)"]
    P_Cvf["cvf-tile-zpng / qoi / webp / lz4 + mkv-ffv1\n+ OS DirtyRegions / MoveRects"]
    P_Meta["120Hz cursor.jsonl + UIA events.jsonl\n+ edit.json + clickvideo.shotlist/1"]
    P_Web["Rust-WASM + WebWorker + WebGPU 纹理直传"]
  end

  subgraph Capture["项目 1: ClickCapture V3 (apps/capture-studio)"]
    C_Cap["CaptureBackend Trait\n(WGC/DXGI -> ScreenCaptureKit -> PipeWire)"]
    C_Asr["sherpa-onnx + Silero VAD\n(Paraformer / SenseVoice 离线点字删剪)"]
    C_Gpu["wgpu + glyphon + D3D11/IOSurface 零拷贝\n(二阶弹簧 + 运动模糊 + Keystroke HUD + ssstretch)"]
    C_Enc["LGPLv2.1 FFmpeg (NVENC/QSV/AMF/OpenH264)\n/ 原生 Media Foundation"]
    C_Cap --> P_Cvf
    C_Cap --> P_Meta
    C_Asr --> C_Gpu
    C_Gpu --> C_Enc
  end

  M_Script -- "1. 导出 shotlist.json + cvcap://shoot" --> C_Cap
  P_Cvf -- "2. 零二次压缩挂载 .cvcap" --> M_Prim
```

---

## 四、V3 架构红线（6 条不可破坏的边界宪章）

V3 所有后续开发与 PR 必须接受 `scripts/check.mjs` 与 CI 门禁的刚性约束：

1. **三元物理隔离不可破坏**：`packages/cvcap` 严禁依赖 `apps/`；`apps/capture-studio` 与 `apps/motion-engine` 之间零代码引用、零 UI 组件共享，仅通过 `.cvcap` 与 `shotlist.json` 纯数据契约通信。
2. **开源许可证严格隔离**：
   - `packages/cvcap`（含 Rust Crate 与 JS/WASM 包）必须保持纯 **MIT / Apache-2.0** 许可，以支撑 P2 独立开源发包与商业生态采用。
   - `elkjs` 采用 **EPL-2.0** 许可，必须严格隔离为 `apps/motion-engine` 的可选依赖，绝对禁止渗入 `packages/cvcap` 或 `apps/capture-studio`。
   - 桌面端安装包与随包侧载的 FFmpeg 二进制严禁捆绑 GPL `libx264`，必须走 **LGPLv2.1 动态链接配方** 或系统原生媒体框架（Media Foundation / VideoToolbox）。
3. **ClickCapture 极简工作台预算不变**：严守画布占比 `≥70%`、右侧 `300px` 栏 `≤15` 个属性控件、底部 `120px` 2 轨时间轴、`≥12px` 字体下限、3 出口导出弹窗；所有高级能力（物理弹簧参数、离线 ASR 点字删剪、Keystroke HUD、主题切换）必须在不打破控件预算和极简美学的前提下融入现有 3 个 Tab，严禁引入 AI 写稿参数或工程调试术语。
4. **ClickMotion MCP 6 工具零膨胀**：继续严格维持 `research_and_script`、`export_shotlist`、`capture_web`、`voice_and_captions`、`compose_scenes`、`render_master` 共 **6 个工具**。ELK 排版、DOM AABB 几何门禁、Contact Sheet 生成、片段缓存全部作为内置阶段融入 `compose_scenes` / `render_master`。
5. **反 PPT 视觉宪法不可松动**：彻底禁用 `mountSceneShell`、卡片栅格和伪进度条；V3 仅将原子原语从 5 个扩展为 **7 个高信息密度非卡片原语**（新增 `benchmark-motion` 与 `sequence-lane`）。
6. **V2 → V3 严格向后兼容**：
   - `packages/cvcap` 必须 100% 无损读取 V2 产出的 `cvf-tile-qoi` 与 `cvf-tile-webp` `.cvcap` 包；
   - `edit.json` (`clickvideo.edit/1`) 新增字段（`cameraPhysics`、`keystrokeHud`、`cameraPip`、`themeId`）均为可选字段，缺省时回落至安全默认值；
   - `continuous-canvas` 若输入显式 `x/y` 与 `cameraKeyframes`，仍走兼容渲染路径，仅当缺省坐标或声明 `layout.engine` 时触发 ELK/骨架自动布局。

---

## 五、V3 核心技术选型与许可证审查总表

| 能力域 | V3 选型方案 | 所属模块 | 许可证 | 引入目的与关键约束 |
|---|---|---|---|---|
| **GPU 合成与文本光栅** | `wgpu` + `glyphon` + D3D11 共享纹理 | `apps/capture-studio` | MIT / Apache-2.0 | 取代 `export.rs` CPU 逐像素循环，实现实时预览与导出像素一致、字幕 GPU 烧录；锁定稳定版 `wgpu` 防性能回归 |
| **音频时间拉伸** | `ssstretch`（Signalsmith Stretch Rust 绑定） | `apps/capture-studio` | MIT | 内存 48kHz PCM 不变调时间拉伸与平滑接缝，彻底消除多段变速爆音 |
| **桌面离线 ASR** | `sherpa-onnx` (Rust v2.0.4) + `Silero VAD` + `Paraformer-zh-en-timestamp` / `SenseVoice Small` | `apps/capture-studio` | Apache-2.0 | 替换 `onGenerateMockTranscript`，安装包增重仅 ~8–15 MB，模型按需带 SHA-256 镜像下载，中英词级时间戳 RTF ~0.04 |
| **人像无绿幕抠图** | `ort` (ONNX Runtime Rust) + 轻量分割模型 | `apps/capture-studio` | MIT / Apache-2.0 | 为 `camera.webm` PiP 提供本地可选背景移除（按需下载模型） |
| **跨端屏幕采集** | `screencapturekit` (macOS) / `lamco-pipewire` (Linux) | `apps/capture-studio` | MIT / Apache-2.0 | 保持 `showsCursor = false` / DMA-BUF + 硬件光标元数据；针对 Hyprland 等合成器提供 `cursorBaked` 降级 |
| **桌面导出编码与侧载** | `serversideup/ffmpeg-lgpl-builds` (`nvenc/qsv/amf` + `libopenh264`) / `Media Foundation` | `apps/capture-studio` | LGPLv2.1 + BSD-2-Clause | 摆脱 GPL `libx264` 传染；`libopenh264` 仅 Baseline 且须用 `-b:v` 码率控制 |
| **屏幕瓦片编码** | `zstd` + PNG 行滤波 (`cvf-tile-zpng`)、`lz4_flex` (`cvf-tile-lz4`)、`rayon` | `packages/cvcap` | BSD / MIT / Apache-2.0 | 达到 157.9 MB/s 编码、42.9% 体积甜点，较 WebP-m1 快 27.8×、较 QOI 省 23% 体积 |
| **高动态全屏兜底** | FFV1 v3 (`-g 1 -slices 16 -slicecrc 1` + RCT / Vulkan) | `packages/cvcap` | LGPLv2.1 (FFmpeg) | 全帧内保住 `<15ms` 寻帧；CI 强制 `framemd5` 防色彩回环偏差 |
| **浏览器高速解码** | Rust `cvcap` → WASM (`wasm-bindgen`) + WebWorker + WebGPU | `packages/cvcap` | MIT / Apache-2.0 | 消除 4K 拖动预览主线程卡顿，支持 `SharedArrayBuffer` 与局部纹理上传 |
| **声明式拓扑排版** | `elkjs` (动态隔离导入) + 内置 `linear-spine` | `apps/motion-engine` | **EPL-2.0** | 消除 LLM 手算 1080p 坐标重叠；严格隔离在 `apps/motion-engine` 可选依赖 |
| **代码演进高亮** | `@shikijs/magic-move` (v4.6.0 `ShikiMagicMovePrecompiled`) | `apps/motion-engine` | MIT | 取代正则分词，Node 侧预编译高亮 Token，前端零 Shiki 运行时开销 |
| **确定性无头渲染** | `chrome-headless-shell` + CDP `HeadlessExperimental.beginFrame` | `apps/motion-engine` | BSD | 抽象 `FrameDriver` 接口，虚拟时钟逐帧零漂移，保留传统 Seek 回退 |
| **TTS 与强制对齐** | `Kokoro-82M-v1.1-zh` (本地) / Fish Audio / MiniMax / `WhisperX` & `Paraformer` 对齐 | `apps/motion-engine` | Apache-2.0 / 商用 API | 高自然度中英技术播客音色 + 毫秒级词级对齐；保留 `edge-tts` 与 `synthetic` |

---

## 六、V3 四阶段演进路线图（M0 → M3）

### 阶段 M0（P0 止血与立竿见影提速：1–2 周）
- **目标**：不破坏现有架构与 UI，立竿见影解决「导出音画不同步」「ClickMotion 渲染极慢」「Agent 手算坐标重叠」「代码/配乐质感简陋」四大痛点。
- **关键改动**：
  1. **M0-1 (`apps/capture-studio/src-tauri/src/export.rs`)**：构建 `TimelineSpan[]` 统一调度视频与 FFmpeg `atrim/asetpts/atempo/acrossfade/concat` 滤镜，消除剪辑/变速音画漂移；`hw-encoder.mjs` 与 `export.rs` 默认开启硬件编码自动探测。
  2. **M0-2 (`apps/motion-engine/src/render/master-renderer.mjs`)**：以物理核并发上限替代无上限/逻辑核并发；用 JPEG `q95`/原始流替代逐帧 PNG；上线 `.clickmotion-cache/<segHash>.mp4` + `concat -c copy` 增量重渲。
  3. **M0-3 (`apps/motion-engine/src/{primitives/continuous-canvas.js,script/choreography.mjs,mcp/server.mjs}`)**：引入 `elkjs` 超图联合布局 + `focusNodeId` 运镜；在 `compose_scenes` 内嵌无渲染 DOM/SVG `getBoundingClientRect()` AABB 几何门禁（拦截重叠、越界、`0.82H` 字幕遮挡、微字号、静帧死锁）与 `contact-sheet.png` 生成。
  4. **M0-4 (`apps/motion-engine/src/{primitives/code-magic-move.js,render/score-engine.mjs,render/audio-mixer.mjs}`)**：接入 `@shikijs/magic-move` 预编译高亮；用 `<5 MB` CC0 Foley 采样库 + 两遍 `loudnorm`（`-14/-16 LUFS`）+ `highpass=f=80` 取代正弦波配乐。
- **验收门禁**：`sync_matrix` 音画绝对误差 `≤250ms`、相对漂移 `≤150ms`；ClickMotion 首轮渲染提速 `≥50%`，改单句二次渲染提速 `≥80%`；几何门禁拦截率 100%。

### 阶段 M1（P1 上半：ClickCapture GPU 引擎、离线 ASR 与合规分发：3–5 周）
- **目标**：把 ClickCapture 从「CPU 原型工作台」升级为真正对标 Screen Studio / Cap 的 Windows 高性能精修桌面应用，并打通企业/开源免配置分发。
- **关键改动**：
  1. **M1-1 (`apps/capture-studio/src-tauri/src/gpu/` & `ui/src/renderer/canvasCompositor.ts`)**：落地 `wgpu` + `glyphon` 字幕烧录 + `D3D11` 共享纹理导出 + `ssstretch` 内存音频拉伸；重构二阶弹簧相机与光标物理、速度驱动动态模糊 Shader、真高斯模糊打码、Keystroke HUD 与可选 `ort` 人像 PiP；落地点击时空聚类防晕眩算法。
  2. **M1-2 (`apps/capture-studio/src-tauri/src/asr.rs` & `ui/src/components/Inspector.tsx`)**：集成 `sherpa-onnx` + `Silero VAD` + 按需镜像下载 `Paraformer-zh-en-timestamp` / `SenseVoice Small`，替换 `onGenerateMockTranscript`，真正落地词级点字删剪与一键去气口。
  3. **M1-3 (`tauri.conf.json` & `.github/workflows/release.yml`)**：集成 LGPLv2.1 FFmpeg 侧载（动态 DLL + `libopenh264` 兜底 + LGPL §6 合规声明）或 Media Foundation 直出；配置 SignPath Foundation 签名并准备 Azure Artifact Signing 申请。
- **验收门禁**：4K60 导出耗时较 V2 下降 `5–10×`；离线 ASR 60s 音频 CPU 耗时 `<5s`（RTF `<0.08`）；安装包增量 `<15 MB`（不含按需下载模型），零外部 `ffmpeg.exe` 依赖开箱即用。

### 阶段 M2（P1 下半：CVCap 协议升级与 ClickMotion 深度增强：3–5 周）
- **目标**：彻底解决 4K60 `.cvcap` 体积/吞吐与预览卡顿问题，并将 ClickMotion 推向确定性虚拟时钟、高自然度语音与 7 原语全视觉体系。
- **关键改动**：
  1. **M2-1 (`packages/cvcap/` & `wgc_capture.rs`)**：实装 `cvf-tile-zpng`（`rayon` 并行）、可选 `cvf-tile-lz4` 与 `mkv-ffv1` 高动态兜底（强制 `framemd5` 测试）；接入 Win11 24H2 `DirtyRegions` 与 DXGI `MoveRects` 降级树；迁移浏览器端预览至 Rust-WASM + WebWorker + `SharedArrayBuffer` + WebGPU。
  2. **M2-2 (`apps/motion-engine/`)**：抽象 `FrameDriver` 并实装 `chrome-headless-shell` + CDP `HeadlessExperimental.beginFrame`；重构 `voice/providers/` 支持 `Kokoro-82M-v1.1-zh`、`Fish Audio`、`MiniMax` 及 `WhisperX`/`Paraformer` 强制对齐；新增 `benchmark-motion` 与 `sequence-lane` 原语、共享元素 `data-shared-id` FLIP 桥接与 Film Grain；更新 `skills/clickmotion-v3/`。
- **验收门禁**：`ZPNG` 较 WebP-m1 编码提速 `>20×`、较 QOI 体积下降 `≥20%`；`mkv-ffv1` `framemd5` 像素 0 误差；4K `.cvcap` WebView2 拖动不掉主线程帧；CDP `beginFrame` 帧序 100% 确定性。

### 阶段 M3（P2 长期：跨端采集与开放标准护城河）
- **目标**：破除 Windows 单平台限制，将 `.cvcap` 沉淀为业界通用桌面无损操作标准。
- **关键改动**：
  1. **M3-1（跨端采集）**：抽象 `CaptureBackend` / `AccessibilityProvider` / `AudioBackend` Trait；落地 macOS `screencapturekit` + `AXUIElement` + CoreAudio，以及 Linux Wayland `lamco-pipewire`（带 `cursorBaked` 降级标志）与全平台单调纳秒时钟归一。
  2. **M3-2（开放标准生态）**：在 `cvcap/1` 完全稳定后，独立发布 `@cvcap/core` (npm) 与 `cvcap` (crates.io)；交付独立 `cvcap-cli`、PR 演示自动化 GitHub Action、VS Code `.cvcap` 预览扩展、外部 MP4 导入器与 `.otio` / FCPXML 导出器。
