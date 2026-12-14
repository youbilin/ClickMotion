# 共享契约规范：`.cvcap` 无损分层采集包 & `shotlist.json` 采录单 (v1)

> **所属模块：** `packages/cvcap`  
> **定位：** **ClickCapture（项目 1）** 与 **ClickMotion（项目 2）** 之间唯一的耦合面。双方通过文件系统与这两套纯数据协议交互，不共享 UI、不共享工程状态、不依赖彼此运行进程。

---

## 1. 为什么放弃 MP4 作为录屏分项目的存储与交换格式

传统桌面录屏工具直接把采录结果压成 H.264 `yuv420p` MP4（例如现行 `apps/desktop/src-tauri/src/video_capture.rs` 中的 `clips/clip_01.mp4`），但在需要「**工作台独立润色 + 动画引擎再编排合成**」的双项目体系中，MP4 存在四个结构性缺陷：

| 对比维度 | 普通 MP4 (`H.264 yuv420p`) | `.cvcap` 无损分层采集包 |
|---|---|---|
| **文字与 UI 锐度** | `yuv420p` 色度 4:2:0 半分辨率采样，彩色细字体与 1px 边框天生发糊；进入动画引擎再压一次成片后产生明显二次压缩伪影 | **RGB 4:4:4 无损瓦片**（Lossless WebP / QOI），界面文字与边框放大 2.5× 依然像素级锐利；全流程只在终版成片时压制**唯一一次** MP4 |
| **随机寻帧精度** | `<video>` 按毫秒随机 `seek(t)` 依赖关键帧解码与 GOP 回溯，既慢又容易在 Chromium 离线抓帧时出现首帧黑屏或时间漂移 | 基于 `frames.idx` 索引的**确定性 O(1)/二分还原**，`getFrameAt(tMs)` 每次返回像素完全一致的 RGBA 帧，100% 适配确定性渲染 |
| **光标与要素可控性** | 系统光标、鼠标阴影被烤死在画面像素里，无法更换风格、隐藏静止光标、单独加速或独立做点击特写 | 画面层 **100% 无鼠标**（WGC 关闭指针采集）；光标轨迹独立存于 `cursor.jsonl`（120Hz）、控件包围盒存于 `events.jsonl`、音轨独立存 WAV |
| **桌面 UI 存储效率** | 即使屏幕连续 3 秒完全静止，H.264 依然要维持码率、编码空帧与定时全帧 | 桌面操作 85%–95% 时间静止或仅有局部控件变化：**静止帧占 0 字节**，局部打字/菜单只写变化瓦片（Dirty Tiles） |

---

## 2. `.cvcap` 目录包结构与核心 Schema

一个 `.cvcap` 采集包是一个自包含的标准目录（命名约定 `<slug>.cvcap/`），结构如下：

```text
demo_settings.cvcap/
├── manifest.json          # 包元数据：格式版本、画布尺寸、DPI、FPS、编码格式、包含轨道
├── screen/
│   ├── frames.idx         # 帧索引表：tMs -> 帧类型 / 字节偏移 / 关键帧锚点
│   └── screen.cvf         # 纯净无鼠标的屏幕图像流（Keyframe + Dirty Tiles）
├── cursor.jsonl           # 120Hz 独立光标流（坐标、可见性、指针形态、按键态）
├── events.jsonl           # 离散语义事件流（点击、快捷键、滚轮、UIA 控件真实包围盒）
├── audio/
│   ├── mic.wav            # （可选）独立无损 48kHz PCM 麦克风音轨
│   └── system.wav         # （可选）独立无损 48kHz PCM WASAPI 系统内录音轨
├── camera.webm            # （可选）独立摄像头人像流
└── edit.json              # 非破坏性编辑配方（缩放关键帧、变速、删剪、打码、外观）
```

### 2.1 `manifest.json`（包清单）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `string` | 是 | 固定 `"clickvideo.cvcap/1"` |
| `id` | `string` | 是 | 唯一采集包 ID（如 `cap_20261215_01`） |
| `shotId` | `string \| null` | 否 | 若由 `shotlist.json` 接单录制生成，记录对应的 `shotId` |
| `createdAt` | `number` | 是 | UTC 毫秒时间戳 |
| `source` | `object` | 是 | `{ mode: "window" \| "region" \| "display", appName, windowTitle, os: "windows" }` |
| `video` | `object` | 是 | `{ width, height, dpiScale, nominalFps, durationMs, encoding, tileSize, keyframeIntervalMs, frameCount }` |
| `video.encoding` | `enum` | 是 | `"cvf-tile-webp" \| "cvf-tile-qoi" \| "mkv-ffv1"`（主默认 `"cvf-tile-webp"`，为高频满屏视频/游戏预留 `"mkv-ffv1"`） |
| `tracks` | `object` | 是 | 各子文件的相对路径索引（缺失轨道为 `null`） |

**示例：**

```json
{
  "schema": "clickvideo.cvcap/1",
  "id": "cap_vscode_theme_01",
  "shotId": "shot_03",
  "createdAt": 1765731600000,
  "source": {
    "mode": "window",
    "appName": "Code.exe",
    "windowTitle": "settings.json - Visual Studio Code",
    "os": "windows"
  },
  "video": {
    "width": 1920,
    "height": 1080,
    "dpiScale": 1.5,
    "nominalFps": 60,
    "durationMs": 6420,
    "encoding": "cvf-tile-webp",
    "tileSize": 128,
    "keyframeIntervalMs": 2000,
    "frameCount": 148
  },
  "tracks": {
    "framesIndex": "screen/frames.idx",
    "screenStream": "screen/screen.cvf",
    "cursor": "cursor.jsonl",
    "events": "events.jsonl",
    "micAudio": "audio/mic.wav",
    "systemAudio": "audio/system.wav",
    "camera": null,
    "edit": "edit.json"
  }
}
```

### 2.2 `cursor.jsonl`（120Hz 独立光标流）

每行一条 JSON 记录，由 Rust 采集线程独立高频轮询（约 8ms 一次，支持事件驱动去重）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `t` | `number` | 相对录制起点的单调时间（ms） |
| `nx`, `ny` | `number` | 相对采集画布的归一化坐标 `[0.0, 1.0]` |
| `visible` | `boolean` | 指针当前是否落在采集目标区域内 |
| `shape` | `string` | 系统光标形态：`"arrow" \| "hand" \| "ibeam" \| "wait" \| "ew-resize" \| "ns-resize" \| "crosshair"` |
| `down` | `boolean` | 鼠标左/右键是否处于按下状态 |

```jsonl
{"t":0,"nx":0.412,"ny":0.531,"visible":true,"shape":"arrow","down":false}
{"t":8,"nx":0.425,"ny":0.528,"visible":true,"shape":"arrow","down":false}
{"t":16,"nx":0.438,"ny":0.522,"visible":true,"shape":"hand","down":true}
```

### 2.3 `events.jsonl`（交互事件与 UIA 真实控件包围盒）

记录离散语义事件，复用并扩展现有 `apps/desktop/src-tauri/src/uia.rs` 的 `normalize_uia_rect` 与 `is_useful_uia_rect` 能力：

| 字段 | 类型 | 说明 |
|---|---|---|
| `t` | `number` | 相对时间（ms） |
| `kind` | `enum` | `"click" \| "dblclick" \| "rightclick" \| "key" \| "wheel" \| "typing-burst"` |
| `nx`, `ny` | `number` | 触发时归一化坐标 |
| `keys` | `string[]?` | 快捷键组合或键名（如 `["Ctrl", "K"]`） |
| `deltaY` | `number?` | 滚轮位移 |
| `target` | `object?` | UIA 抓取到的真实控件元数据：`{ name, controlType, bbox: { x, y, w, h }, source: "uia" \| "contour", isPassword }` |

```jsonl
{"t":1240,"kind":"click","nx":0.032,"ny":0.941,"target":{"name":"管理","controlType":"Button","bbox":{"x":0.014,"y":0.918,"w":0.036,"h":0.044},"source":"uia","isPassword":false}}
{"t":2180,"kind":"key","nx":0.112,"ny":0.640,"keys":["Ctrl","Shift","P"]}
```

> **隐私保护红线**：若 `uia.rs` 检测到 `is_password == true` 或命中 PII 检测，事件层不得记录具体按键文本，`edit.json.redactions` 自动预置对应区域模糊框。

### 2.4 `edit.json`（非破坏性编辑配方）

**ClickCapture** 的所有润色编辑均只修改 `edit.json`，绝不改动 `screen/` 原始像素与原始 WAV：

```json
{
  "schema": "clickvideo.edit/1",
  "aspectRatio": "16:9",
  "frame": {
    "background": { "type": "gradient", "from": "#161B26", "to": "#0B0D12" },
    "padding": 48,
    "radius": 16,
    "shadow": 0.65
  },
  "cursor": {
    "scale": 1.15,
    "smoothing": 0.82,
    "hideWhenIdleMs": 2200,
    "clickRipple": true
  },
  "zooms": [
    { "id": "z1", "startMs": 1050, "endMs": 3200, "fx": 0.08, "fy": 0.88, "scale": 1.75, "source": "auto" }
  ],
  "speedRamps": [
    { "id": "sr1", "startMs": 3600, "endMs": 4900, "rate": 2.5 }
  ],
  "cuts": [
    { "id": "cut1", "startMs": 500, "endMs": 900, "reason": "transcript" }
  ],
  "redactions": [
    { "id": "red1", "x": 0.72, "y": 0.04, "w": 0.24, "h": 0.05, "mode": "blur", "startMs": 0, "endMs": 6420 }
  ],
  "captions": {
    "style": "editorial-serif",
    "cues": []
  },
  "audio": {
    "micVolume": 1.0,
    "systemVolume": 0.75
  }
}
```

---

## 3. 画面层核心设计：`screen.cvf` + `frames.idx` 差异块无损帧流

### 3.1 Rust WGC 采集前提
在 `wgc_capture.rs` 中强制设置：
- `session.SetIsCursorCaptureEnabled(false)` —— 画面层彻底剔除操作系统鼠标指针；
- `session.SetIsBorderRequired(false)` —— 剔除 Windows 黄色捕获边框。

### 3.2 瓦片网格与三类帧定义
将 `width × height` 画面划分为 `tileSize × tileSize` 网格（默认 `tileSize = 128`，边缘不满一块按实际剩余宽高裁剪）：
- 计算总网格数：`cols = ceil(width / tileSize)`，`rows = ceil(height / tileSize)`。
- 每采集到一帧 BGRA 数据，逐瓦片与上一已写入帧对比（使用 SIMD / `u64` 步长内存比对，1080p 耗时 < 1.2ms）：

| 帧类型 | 触发条件 | 写入 `screen.cvf` 的负载 |
|---|---|---|
| `SKIP` (0) | 变化瓦片数为 `0` | **0 字节**（仅在 `frames.idx` 记录时间戳与上一帧关联，或完全省略未变化心跳帧） |
| `DELTA_TILES` (1) | `0 < dirtyCount <= floor(totalTiles * 0.60)` 且距上一个关键帧 `< keyframeIntervalMs` | 依次写入每个脏块：`[col: u16, row: u16, payloadLen: u32, tileBytes: ...]`（RGB 4:4:4 Lossless WebP 或 QOI） |
| `KEYFRAME` (2) | 首帧（`t = 0`）、距上一个关键帧 `>= keyframeIntervalMs`（默认 `2000ms`）、或变化瓦片占比 `> 60%` | 整帧无损图像负载（Lossless WebP / QOI），作为独立随机寻帧锚点 |

> **扩展编码位（高动态内容兜底）**：当目标窗口内正在播放全屏视频或 3D 连续渲染（连续多帧变化 > 85%），采集器或导入器可将 `manifest.video.encoding` 设为 `"mkv-ffv1"`，落盘 `screen/screen.mkv`（All-Intra 无损 FFV1，依然保持 RGB 4:4:4 与逐帧精确寻址），上层 `packages/cvcap` Reader 对外接口保持完全透明。

### 3.3 `screen.cvf` 二进制封装与 `frames.idx` 索引格式

**`screen.cvf` 流格式（Little-Endian）：**
- 文件头（16 bytes）：Magic `"CVCF"` (4B) + Version `1` (u16) + Codec `1=WebP, 2=QOI` (u16) + Width (u32) + Height (u32)。
- 连续 Chunk 列表，每个 Chunk 头部：`[chunkType: u8 (1=Delta, 2=Keyframe), tileCount: u16, reserved: u8, payloadBytes: u32]`。
  - 若 `chunkType == 2`（Keyframe）：紧跟 `payloadBytes` 字节整帧无损图像。
  - 若 `chunkType == 1`（Delta）：连续 `tileCount` 个瓦片记录 `[col: u16, row: u16, tileLen: u32, tileBytes...]`。

**`frames.idx` 索引格式（JSON Lines 或定长 24B 二进制记录，v1 推荐定长二进制 + 可读调试导出）：**
每帧一条记录（按 `tMs` 严格递增排序）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `tMs` | `u32` | 当前帧时间点（ms） |
| `kind` | `u8` | `0 = SKIP`（复用上一非空帧）, `1 = DELTA_TILES`, `2 = KEYFRAME` |
| `keyframeIndex` | `u32` | 所属最近关键帧在 `frames.idx` 中的下标（加速随机寻帧） |
| `offset` | `u64` | 该帧 Chunk 在 `screen.cvf` 中的字节偏移（`SKIP` 为 `0`） |
| `length` | `u32` | 该帧 Chunk 总字节数（`SKIP` 为 `0`） |

### 3.4 确定性帧还原算法 (`getFrameAt(timeMs)`)
1. 在 `frames.idx` 中通过二分查找，定位满足 `frame.tMs <= timeMs` 的最后一条索引 `targetIdx`。
2. 若 `targetIdx` 命中**帧 LRU 缓存**，直接返回 RGBA `Uint8Array`（零解码开销）。
3. 否则读取 `targetIdx.keyframeIndex`（若其本身就是关键帧则 `kfIdx = targetIdx`）：
   - 解码 `kfIdx` 的整帧图像到工作缓冲（若 `kfIdx` 在缓存中则直接 `memcpy`）；
   - 顺次读取 `(kfIdx + 1) .. targetIdx` 之间所有 `kind === DELTA_TILES` 的 Chunk，解码对应脏块并覆盖写入工作缓冲的 `(col * tileSize, row * tileSize)` 区域；
   - 写入缓存并返回完整 RGBA 帧。
4. **性能保证**：由于每 `<= 2000ms` 必有一个关键帧，顺序回放单步只需增量解码几个脏块（< 1ms），随机跳转最坏只需回溯不超过 2 秒的局部脏块。

---

## 4. 共享读取 SDK 契约 (`packages/cvcap`)

**ClickCapture（Electron/Tauri WebView + 本地服务）** 与 **ClickMotion（Node/Chromium 合成器）** 均只依赖 `packages/cvcap` 提供的纯 SDK，禁止各自重新解析 `screen.cvf`：

```ts
export interface CvcapReader {
  readonly manifest: CvcapManifest;
  readonly durationMs: number;

  /** 确定性获取任意毫秒画面（返回无光标 RGBA 像素缓冲） */
  getFrameAt(timeMs: number): Promise<CvcapFrame>;

  /** 线性插值获取任意毫秒的光标位置、可见性、形态与按下态 */
  getCursorAt(timeMs: number): CursorSample;

  /** 获取点击、快捷键与 UIA 控件包围盒事件 */
  getEvents(range?: { startMs?: number; endMs?: number }): Promise<CvcapEvent[]>;

  /** 获取独立无损音轨与可选摄像头流路径 */
  getMediaPaths(): { micAudio: string | null; systemAudio: string | null; camera: string | null };

  /** 读取或持久化 edit.json */
  getEditRecipe(): Promise<CvcapEditRecipe>;
  saveEditRecipe(recipe: CvcapEditRecipe): Promise<void>;

  close(): Promise<void>;
}

export function openCvcap(packageDir: string, options?: { cacheFrames?: number }): Promise<CvcapReader>;
export function validateCvcap(packageDir: string): Promise<{ ok: boolean; errors: string[] }>;
export function validateShotlist(json: unknown): { ok: boolean; errors: string[] };
```

---

## 5. `shotlist.json` 采录单规范（解决「不知录什么」）

当 **ClickMotion** 需要桌面原生软件的真实画面时，不再调用不稳定的自动化模拟点击，而是生成一份 `shotlist.json` 交给 **ClickCapture** 接单采录：

### 5.1 字段结构

| 字段 | 类型 | 说明 |
|---|---|---|
| `schema` | `string` | 固定 `"clickvideo.shotlist/1"` |
| `projectId` | `string` | ClickMotion 总项目 ID |
| `projectTitle` | `string` | 总项目标题（显示在 ClickCapture 接单顶栏） |
| `outputDir` | `string` | 采录完成的 `.cvcap` 期望落盘目录 |
| `shots` | `ShotItem[]` | 待采录的桌面实拍镜头列表 |
| `shots[].shotId` | `string` | 镜头唯一 ID（回填索引，如 `"shot_03"`） |
| `shots[].title` | `string` | 一句话镜头任务标题 |
| `shots[].appHint` | `string` | 建议打开的目标软件/窗口提示（如 `"VS Code"`） |
| `shots[].captureMode` | `enum` | 推荐范围：`"window" \| "region" \| "display"` |
| `shots[].durationTargetSec` | `number` | 建议操作时长（通常 4–12 秒） |
| `shots[].steps` | `string[]` | 最多 3–4 条极简操作动作清单，直接渲染在悬浮 HUD 上 |
| `shots[].expectedEndState` | `string` | 完成标志，告诉用户「画面停在哪里算录对」 |
| `shots[].teleprompter` | `string?` | 可选口播提词（需要人声同步时显示在隐身提词器里） |
| `shots[].status` | `enum` | `"pending" \| "recorded" \| "approved"`（由 ClickCapture 更新） |
| `shots[].cvcapPath` | `string?` | 录完后回写的相对或绝对 `.cvcap` 路径 |

### 5.2 示例 `shotlist.json`

```json
{
  "schema": "clickvideo.shotlist/1",
  "projectId": "proj_vscode_tips",
  "projectTitle": "为什么团队配置总冲突？",
  "outputDir": "./captures",
  "shots": [
    {
      "shotId": "shot_03",
      "title": "演示工作区设置即时覆盖用户全局设置",
      "appHint": "Visual Studio Code",
      "captureMode": "window",
      "durationTargetSec": 7,
      "steps": [
        "打开左侧 .vscode/settings.json",
        "将 tabSize 从 2 改为 4 并按 Ctrl+S 保存",
        "停顿 1.5 秒，展示右下角状态栏瞬时变为 Spaces: 4"
      ],
      "expectedEndState": "底部状态栏清晰显示 Spaces: 4，无报错弹窗",
      "teleprompter": "注意看右下角状态栏，保存瞬间工作区规则立刻接管了全局默认值。",
      "status": "pending",
      "cvcapPath": null
    }
  ]
}
```

### 5.3 跨项目唤起与回写闭环

```mermaid
sequenceDiagram
  participant CM as "ClickMotion (动画与脚本引擎)"
  participant SL as "shotlist.json"
  participant CC as "ClickCapture (桌面录屏工作台)"
  participant User as "操作者"

  CM->>SL: 1. 导出桌面实拍镜头清单 (status=pending)
  CM-->>CC: 2. 通过 CLI 参数或 cvcap://shoot?list=... 唤起
  CC->>User: 3. 弹出极简逐镜引导条与隐身提词器
  User->>CC: 4. 花 6 秒完成真实操作并点击停止
  CC->>SL: 5. 落盘 shot_03.cvcap 并回写 status=recorded 与 cvcapPath
  CM->>SL: 6. 检测到所有镜头就绪，自动加载 .cvcap 进入终版合成
```
