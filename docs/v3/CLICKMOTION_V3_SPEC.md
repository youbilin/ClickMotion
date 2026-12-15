# 项目 2：ClickMotion V3 确定性渲染、零幻觉 Agent 编排与 7 原语规范

> **所属模块：** `apps/motion-engine/` + `skills/`  
> **核心定位：** 面向 Coding Agent（DeepSeek Harness / Claude Code / Codex / Gemini）的高密度技术视频引擎——**严守 6 工具 MCP 零膨胀与反 PPT 视觉宪法**，在 V3 彻底击穿单帧截帧吞吐瓶颈、大模型手算坐标错位、VLM 审片盲区以及配乐声学质感四大瓶颈。

---

## 一、V3 不变基石与核心突破

- **严格锁定 6 工具 MCP 表面**：`research_and_script`、`export_shotlist`、`capture_web`、`voice_and_captions`、`compose_scenes`、`render_master`（零新增冗余工具）。
- **延续 Stage 1–3 深度写稿门禁**：`evidence-mining.mjs`（反直觉洞察 + ≥2 带锚点硬证据 + 代价边界）→ `argument-spine.mjs`（5-beat 主轴 + 口播三纪律）→ `choreography.mjs`（强制 `carryOver` 视觉衔接）。
- **V3 四大核心升级**：
  1. **渲染引擎**：从单线程串行 `page.screenshot(png)` 升级为 **物理核并发 + 去 PNG + 内容寻址片段缓存 + `FrameDriver`（CDP `HeadlessExperimental.beginFrame`）**；
  2. **Agent 零幻觉编排**：引入 **ELK.js 超图联合排版（`focusNodeId`）+ 内置零渲染 DOM/SVG AABB 几何门禁 + `contact-sheet.png`**；
  3. **视觉体系**：从 5 原语扩展至 **7 个非卡片原子原语**（新增 `benchmark-motion` 与 `sequence-lane`），接入 **`@shikijs/magic-move`** 预编译高亮与 **共享元素 `data-shared-id` FLIP 转场**；
  4. **声音与语音**：插件化中英高自然度 TTS（`Kokoro-82M-v1.1-zh` / `Fish Audio` / `MiniMax`）+ `WhisperX` / `Paraformer` 强制对齐 + CC0 质感 Foley 音效与 EBU R128 两遍 `loudnorm`。

---

## 二、M0（P0-2）+ M2（P1-4）高吞吐确定性渲染管线

### 2.1 实证瓶颈与 P0 止血重构（`master-renderer.mjs`）

V2 目前对每一帧串行执行 `page.evaluate(seek)` → `page.screenshot({ type: 'png' })` → `stdin` 管道喂给 FFmpeg，默认走 CPU `libx264`。根据 Remotion 社区 Windows 实机基准（`remotion-dev/remotion#7772`）：无头浏览器 DOM/CSS 绘制本身仅 `3–7ms/帧`，真正黑洞是 **PNG 压缩编码** 与 **按逻辑线程数超配并发引起的解码器争抢**（16 线程 PNG 耗时 655s/461s，收敛至 8 物理核 + JPEG q95 后直接降至 323s `-50.7%` / 288s `-37.5%`）。

V3 在 M0 阶段实施三项立竿见影的改造：

1. **物理核精准并发调度（`physicalCpuCount()`）**：
   - 按分镜或时间切片启动不超过主机**物理核心数**（非 `os.cpus().length` 逻辑超线程数）的无头浏览器渲染 Worker，上限默认 `Math.min(8, physicalCores)`，避免 Windows Chromium 解码线程争抢退化。
2. **废除逐帧 PNG + 默认自动硬件编码**：
   - `master-renderer.mjs` 主渲染循环改用低开销 `type: 'jpeg', quality: 95`（针对包含 `2.2x+` 细小桌面 UI 文字的 `cvcap-stage` 分镜保留 `renderQuality: 'lossless'` 开关以支持原始像素/BMP 管道），消除无谓的 PNG Deflate 压缩耗时；
   - `hw-encoder.mjs` 将 `resolveEncoder({ preferred: 'auto' })` 设为**默认自动探测启用**（不再要求手动设 `CLICKMOTION_HW_ENCODER=1`），依次探测 `h264_nvenc` / `h264_qsv` / `h264_amf` / `h264_videotoolbox`，失败或驱动异常时自动无缝回退 `libx264`。
3. **内容寻址分镜增量缓存（`.clickmotion-cache/<segHash>.mp4`）**：
   - 将整条 `timeline` 划分为「独立分镜单元（含其入口/出口 `carryOver` 转场窗口，保证独立段可零重编码无缝拼接）」；
   - 计算每段的确定性哈希：
     ```js
     segHash = sha256({
       schema: 'clickmotion.segcache/1',
       segmentSpec,          // primitive, durationMs, props, carryOver, palette
       captionSlice,         // 所属片段的词级字幕数据
       voiceWavSha256,       // 对应配音 WAV 指纹
       mediaSha256List,      // 关联 .cvcap manifest/frames.idx 或 webCapture 图片哈希
       fontFamilyVersions,   // 字体版本
       renderParams: { width, height, fps, crf, encoder, pixFmt: 'yuv420p' },
     });
     ```
   - 渲染时：命中 `.clickmotion-cache/<segHash>.mp4` 直接复用；未命中段分配给物理核 Worker 池并发渲染并强制锁定一致的帧率、分辨率、`yuv420p` 与起始关键帧；最终使用 `ffmpeg -f concat -safe 0 -i concat.txt -c copy -i audio/master.wav -map 0:v:0 -map 1:a:0 ...` **零视频重编码**一次合成 `master.mp4`。当用户在 `review.html` 仅修改某一段口播或代码步进时，其余段 100% 命中缓存，二次出片提速 `80%–90%`。

### 2.2 M2（P1）`FrameDriver` 抽象与 CDP `beginFrame` 确定性虚拟时钟

为彻底消除实时 `requestAnimationFrame` 与系统负载导致的帧序抖动，将渲染取帧层抽象为统一 `FrameDriver` 接口：

```ts
export interface FrameDriver {
  init(stageUrl: string, timeline: Timeline, viewport: { width: number; height: number }): Promise<void>;
  captureFrameAt(timeMs: number, options: { format: 'jpeg' | 'png'; quality?: number }): Promise<Buffer>;
  close(): Promise<void>;
}
```

提供两套驱动实现（可通过环境变量 `CLICKMOTION_FRAME_DRIVER=auto|cdp|seek` 切换）：
1. **`CdpBeginFrameDriver`（V3 P1 首选）**：
   - 启动 Playwright 配套的 **`chrome-headless-shell`**（注意：不要使用 `--headless=new`，因为 `HeadlessExperimental.beginFrame` 仅在 `chrome-headless-shell` 中可用）；
   - 附加确定性标志：`--deterministic-mode --enable-begin-frame-control --disable-new-content-rendering-timeout --run-all-compositor-stages-before-draw`；
   - 每帧发送精确 `frameTimeTicks` 调用 `cdpSession.send('HeadlessExperimental.beginFrame', { frameTimeTicks, interval, screenshot: { format, quality } })`，由浏览器合成器在虚拟时间下一次完成 CSS/SVG/Canvas 更新与像素抓取，实现 100% 确定性与零音画漂移。
2. **`PlaywrightSeekDriver`（默认回退驱动）**：
   - 若未来 Chromium 移除实验性的 `HeadlessExperimental.beginFrame` 或运行环境不支持，自动回落至 `window.__CLICKMOTION_STAGE__.seek(tMs)` + `page.screenshot()`，保障流水线永不中断。
3. **WebCodecs 演进评估**：对于纯 Canvas/WebGL 场景，预留评估页面内 `WebCodecs VideoEncoder` 直出并按块落盘（避免 4K 长片浏览器内存溢出，且须在 Windows 多 Tab 并发下实测规避解码争抢）。

---

## 三、M0（P0-3）零幻觉 Agent 编排协议与确定性几何门禁

根据 2026 年代码生成视频最新实证（SGA `arXiv:2607.18116v1` 与 `arXiv:2611.40472`）：像素级 VLM 评委在密集画布上评分压缩在窄带内（与真实空间完整度相关性仅 $\rho = +0.24, p = 0.27$），且会把大量 Token 耗费在机械核对；而基于 **AABB 包围盒的确定性几何门禁** 无需触发视频渲染即可稳定提升空间质量。

### 3.1 `continuous-canvas.js` 升级：ELK 超图联合布局 + `focusNodeId`

V3 废除强制 DeepSeek/Claude 手算 `1920x1080` 绝对像素坐标的脆弱设计，升级为**声明式语义拓扑**（同时向后兼容 V2 手工坐标）：

```json
{
  "primitive": "continuous-canvas",
  "durationMs": 9000,
  "props": {
    "layout": {
      "engine": "elk",
      "direction": "RIGHT",
      "nodeSpacing": 64,
      "layerSpacing": 120
    },
    "nodes": [
      { "id": "wgc", "label": "WGC Capture", "sublabel": "SetIsCursorCaptureEnabled(false)", "group": "capture", "appearAtMs": 0 },
      { "id": "zpng", "label": "ZPNG Encoder", "sublabel": "157.9 MB/s · 42.9%", "group": "cvcap", "accent": true, "appearAtMs": 900 },
      { "id": "stage", "label": "ClickMotion Stage", "sublabel": "2.2x Macro Zoom", "group": "motion", "appearAtMs": 1800 }
    ],
    "edges": [
      { "from": "wgc", "to": "zpng", "appearAtMs": 700, "pulse": true },
      { "from": "zpng", "to": "stage", "appearAtMs": 1600, "pulse": true, "accent": true }
    ],
    "cameraSteps": [
      { "atMs": 0, "fitAll": true, "padding": 120 },
      { "atMs": 2800, "focusNodeId": "zpng", "zoom": 1.45 },
      { "atMs": 6000, "focusGroupId": "motion", "zoom": 1.3 }
    ]
  }
}
```

**布局工程规范**：
- **超图联合布局（Supergraph Union Layout）**：即使部分节点随时间 `appearAtMs` 逐步显现，排版引擎在 `compose_scenes` 阶段也会**一次性对全部分镜涉及的所有节点、分组（`INCLUDE_CHILDREN`）和边计算稳定世界坐标**，渲染时仅改变显隐与边生长进度，彻底杜绝后续节点出现时整张图位置跳变。
- **双引擎与许可隔离**：
  - 默认使用 **`elkjs`（动态 `import()` 隔离在 `apps/motion-engine` 可选依赖，严防其 EPL-2.0 许可渗入 `packages/cvcap`）**，支持嵌套子图与正交/样条边路由；
  - 对严格线性主干-分支结构或无 `elkjs` 环境，内置零依赖 **`linear-spine` 确定性骨架布局器**；
  - `Yoga` Flexbox 布局仅按需服务于 `editorial-statement` 的矩形/分栏文字排版，不用于拓扑图。
- **语义运镜解析**：支持 `focusNodeId`、`focusGroupId`、`fitAll`，由引擎自动结合节点实际渲染包围盒推算精准相机 `(x, y, zoom)` 关键帧，且默认留出底部 `0.82H` 安全区偏置（聚焦中心落在 `0.41H`）。

### 3.2 内嵌 `compose_scenes` 的零渲染 DOM/SVG AABB 几何门禁 + Contact Sheet

在不新增任何 MCP 工具的前提下，将确定性几何质检直接内嵌进 `compose_scenes`（支持 `skipGeometryAudit: false` 默认开启）：

1. **轻量采样**：使用无头 Chromium 加载当前 `timeline.json`，对每个分镜在 `[startMs + 150, startMs + durationMs * 0.5, endMs - 150]` 及转场峰值时刻执行 `seek()`（不截图、不编码视频，耗时 `<1s`），收集所有标记 `[data-layout-id]`、`text`、`.cm-node`、`.caption-cue` 元素的 `getBoundingClientRect()` 与 `getComputedStyle().fontSize`。
2. **五条程序化硬拦截规则**：
   - **碰撞检测**：同屏可见节点/标签/柱状块任意两者的 AABB 交叉面积 `IoU > 0`（或交集宽/高 `> 4px`）；
   - **画幅越界**：任何前景内容盒 `left < 0 || top < 0 || right > width || bottom > height`；
   - **字幕区侵入（`0.82H` 铁律）**：非背景元素底部 `bottom > height * 0.82` 且与活跃字幕框重叠；
   - **微字号告警**：在目标画布下非装饰正文实际像素字号 `< 14px`（1080p 基准）；
   - **死帧检测**：单一连续静态画面（不含语音/进度变化）持续超出合理阈值时发出警告。
3. **Agent 结构化缺陷闭环**：一旦检测到 `errors.length > 0`，`compose_scenes` 返回 `geometryAudit.ok = false` 与精确缺陷清单，例如：
   ```json
   {
     "geometryAudit": {
       "ok": false,
       "errors": [
         {
           "segmentId": "seg_03",
           "atMs": 14200,
           "rule": "CAPTION_SAFE_ZONE_OVERLAP",
           "elementId": "node_gpu_worker",
           "rect": { "x": 740, "y": 890, "w": 240, "h": 92 },
           "safeBottomLimitPx": 885,
           "suggestedFix": "Use cameraSteps[].focusNodeId or reduce zoom from 1.8 to 1.35 so bottom <= 885px."
         }
       ]
     }
   }
   ```
   DeepSeek/Claude 无需耗费数分钟渲完 MP4 再看图，即可依据精确像素差直接修复 `script.json` 并再次调用 `compose_scenes`。
4. **Contact Sheet 抽审**：门禁全绿后（或用户显式请求时），自动将各分镜中点拼出一张带时间码与 `segmentId` 水印的 **`contact-sheet.png`（3×3 / 4×3 网格）**，供人类或可选 VLM 进行低成本全局构图与连贯性抽检。

### 3.3 Agent Skills 模块化演进（`skills/clickmotion-v3/`）

参考 HyperFrames（62.2K Stars）验证的上下文控制架构，将 Skills 组织为 **轻量化主路由（<250 行）+ 按需加载的模块参考**：
- `skills/clickmotion-v3/SKILL.md`：6 工具状态机、门禁红线、ELK 声明式写法与常见报错修复表；
- `skills/clickmotion-v3/references/primitives.md`：7 大原语完整参数与样例；
- `skills/clickmotion-v3/references/voice-and-audio.md`：TTS / `split-take` / LUFS 配乐配置。

---

## 四、M0（P0-4）+ M2（P1-4）视觉审美跃迁与 7 原语体系

### 4.1 `code-magic-move.js` 升级 `@shikijs/magic-move`

- **Node 侧预编译 + 舞台零运行时**：在 `compose_scenes` 阶段引入 `@shikijs/magic-move`（v4.6.0）与 `shiki`，通过 `codeToKeyedTokens` + `ShikiMagicMovePrecompiled` 将每段多步代码一次性编译为带稳定 `key` 与语法高亮色的纯 JSON Token 序列写入 `timeline.json`，Chromium 舞台零 Shiki 体积开销直接执行 `move / enter / leave` 丝滑形变。
- **视觉精细打磨**：
  - 针对长代码块，支持**自动视口平滑居中跟踪**（根据当前 `activeLine` / `focusLines` 中心用弹簧插值平滑滚动代码窗体）；
  - 非聚焦行自动衰减对比度（`opacity: 0.28`）并施加轻微 `filter: blur(0.6px)`，突出视觉焦平面；
  - Stage 1 `evidence-mining.mjs` 可选结合 **Tree-sitter** AST 抽取目标函数体边界与调用链，防止 LLM 截断或幻觉拼凑代码。

### 4.2 跨镜共享元素确定性 FLIP 桥接（`stage-runtime.js`）

升级 `applyCarryOverTransform`，为元素增加可选 **`data-shared-id`** 属性（如连续画布中的节点 ID 或代码中的关键标识符）：
- 当相邻两段 `seg[i-1]` 与 `seg[i]` 中存在相同 `data-shared-id` 元素时，在转场窗口 `[0, transitionMs]` 内于受控虚拟时间 $u \in [0, 1]$ 下同步测量新旧元素 `getBoundingClientRect()`，对共享元素执行确定性 **FLIP 位移与缩放矩阵插值**，其余非共享背景元素执行景深退隐；
- 不采用浏览器原生 View Transitions API（其异步伪元素合成线程在逐帧 Seek 渲染下不具备帧级确定性）；
- 在暗色舞台底层增加极低不透明度（`2%–3%`）程序化 Film Grain 与动态径向光晕，摆脱纯平暗色背景的塑料感。

### 4.3 新增两大高信息密度非卡片原语（5 → 7 原语）

严格禁用装饰性卡片盒子，新增两款面向工程真相展示的专用原语：

1. **原语 6：`benchmark-motion`（动态性能基准对比原语）**
   - 专门用于可视化 Stage 1 取证得到的真实基准数据（如吞吐 MB/s、压缩率、渲染耗时对比）。
   - **Props Schema**：
     ```json
     {
       "chartType": "bar | line | speedup-ruler",
       "title": "Strict Lossless Encoding Throughput (CLIC2021)",
       "unit": "MB/s",
       "scale": "linear | log",
       "baselineLabel": "Lossless WebP-m1 (5.7 MB/s)",
       "baselineValue": 5.7,
       "series": [
         { "id": "webp", "label": "WebP-m1", "value": 5.7, "muted": true },
         { "id": "zpng", "label": "ZPNG (V3)", "value": 157.9, "accent": true, "badge": "27.8x faster" },
         { "id": "qoi", "label": "QOI", "value": 214.7 }
       ],
       "revealStepMs": 450
     }
     ```
2. **原语 7：`sequence-lane`（跨进程 / 协议并发时序泳道原语）**
   - 专门用于展示多线程流水线、IPC 调用、WGC → ZPNG → FFmpeg 时序重叠与阻塞瓶颈（`continuous-canvas` 静态拓扑难以清晰表达时间轴）。
   - **Props Schema**：
     ```json
     {
       "lanes": [
         { "id": "wgc", "label": "WGC Thread" },
         { "id": "rayon", "label": "Rayon ZPNG Pool", "accent": true },
         { "id": "disk", "label": "screen.cvf I/O" }
       ],
       "timeRangeMs": [0, 100],
       "events": [
         { "atMs": 0, "durationMs": 8, "lane": "wgc", "kind": "block", "label": "Acquire DirtyRegions" },
         { "atMs": 8, "durationMs": 2, "fromLane": "wgc", "toLane": "rayon", "kind": "packet", "label": "BGRA Tiles" },
         { "atMs": 10, "durationMs": 22, "lane": "rayon", "kind": "block", "label": "Parallel Filter + Zstd", "highlight": true }
       ]
     }
     ```

---

## 五、高自然度语音、词级强制对齐与广播级音频母带

### 5.1 插件化 `TtsProvider` 体系（`apps/motion-engine/src/voice/providers/`）

已接入的模型、环境变量和复现命令见 [M2-2 语音配置与验证](./CLICKMOTION_M2_PROGRESS.md#语音提供商)。下表也包括后续规划。

| Provider ID | 部署形态与底层 | 费用与限制 | 适用场景与中英混读适配要点 |
|---|---|---|---|
| `bailian` / `dashscope` | 阿里云百炼原生 HTTP | 使用对应地域的密钥和服务地址 | 按模型选择 Qwen-Audio 3.0/3.1 或 Qwen3-TTS Flash 接口 |
| `qwen-audio-local` / `qwen3-tts-local` | 自托管原生 HTTP / vLLM-Omni 等语音服务 | 需已有推理服务，可免密 | 部署采用哪种请求格式就选择对应入口，可替换模型与声音 |
| `kokoro-local` | 本地 CPU/GPU (`Kokoro-82M-v1.1-zh`, Apache-2.0) | `$0`（中文 ~165 MB，英文 GGUF ~270 MB） | **V3 默认离线升级**：24kHz 输出；借鉴 `Kokoro-FastAPI-zh` 的 `en_callable` 按语种切分中英文片段，术语音素支持自定义词典 |
| `cosyvoice` / `fish-speech-local` | 本地自托管 GPU 服务 | `$0`（需消费级独显如 RTX 4090） | CosyVoice 2 MOS 实测 `4.46`，支持长文本与音色克隆；Fish Open S2 支持开源部署 |
| `fish-audio` | 云端 API (`s3-pro` / `s2.1-pro`) | `$15 / 1M UTF-8 字节`（另有 `$0` `s3-pro-free` 开发档） | 中文技术播客自然度极高；注意纯汉字按 UTF-8 计费实付约 `$45 / 1M 汉字`，在工具日志中主动估算字数成本 |
| `minimax` | 云端 API (`speech-2.8-turbo/hd`) | `$60 / $100 per 1M 字符` | 支持 `(laughs)`、`(sighs)` 等内联情绪标签与快速声音克隆 |
| `elevenlabs` | 云端 API (`v4` / `v4 Turbo`) | `$80 / $40 per 1M 字符` | 纯英文叙事天花板 |
| `openai-compatible` | 任意 `/audio/speech` 兼容网关 | 随网关配置（支持火山引擎豆包 / 阿里 Qwen-TTS 代理） | 仅读取环境变量 `CLICKMOTION_TTS_BASE_URL` / `CLICKMOTION_TTS_API_KEY`，严禁明文落盘 |
| `edge-tts` / `synthetic` | Python CLI / 纯 JS 合成 | 免费 | 保留 `synthetic` 专供离线 CI E2E 测试 |

### 5.2 毫秒级词级强制对齐（取代能量包络猜词）

在 `apps/motion-engine/src/captions/` 中抽象 `ForcedAligner` 接口，不再依赖误差较大的能量包络猜字：
1. **首选对齐引擎**：
   - 对于百炼 Qwen Audio 和自部署的兼容 SpeechSynthesizer，可显式选择 `aligner: "provider"`，使用同一条合成响应中的逐词毫秒时间。详见[百炼原生词级时间戳](./CLICKMOTION_M2_PROGRESS.md#百炼原生词级时间戳)。
   - 本地无缝复用 `sherpa-onnx` **`Paraformer-zh-en-timestamp`**（Node CLI / N-API 或调用同构轻量化对齐二进制），在已知精确台词文本的条件下与识别时间戳对齐，精度达毫秒级且中英混读鲁棒；
   - 或调用 **`WhisperX` CTC Forced Alignment**（Python 可选环境，支持变语速与长句对齐，高精度场景可交叉结合 MFA）。
2. **兜底保留**：零额外依赖环境下自动回退至原有的 `alignKnownScript` 能量包络对齐，确保在无模型 CI 环境下测试照常通过。

### 5.3 CC0 质感 Foley 音效 + EBU R128 广播母带（`score-engine.mjs` & `audio-mixer.mjs`）

1. **淘汰纯正弦波合成器**：替换为内置 `<5 MB` 的 **CC0 免版税声学采样库**（`assets/audio/`：细腻机械键帽微敲、`zoom-dive` 空气感 Whoosh、`token-morph` 轻脆玻璃反馈、低沉 Sub-bass 转折重音，以及 3 套分段循环的环境铺底 Ambient Stems）。
2. **自动化母带滤镜链（FFmpeg）**：
   - 对每条人声轨施加 `highpass=f=80` 滤除喷麦/桌面低频轰鸣 + 轻微动态压缩；
   - 保持 `-18 dB` 侧链闪避压低铺底背景音；
   - 在 `render_master` 最终混音输出时执行 **两遍 EBU R128 `loudnorm` 标准化**：
     - 1st pass 测量 `input_i` / `input_tp` / `input_lra` / `input_thresh`；
     - 2nd pass 应用目标响度：**网络技术视频 `-14 LUFS`（True Peak `-1.0 dBTP`）**（播客/长讲解模式可选 `-16 LUFS`），确保成片音量在 B 站、YouTube、X 上与一线大厂发布片完全齐平。
