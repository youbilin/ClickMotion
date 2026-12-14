# ClickVideo V2 双项目解耦架构总览与迁移路线图

> **状态：** V2 架构重构设计基准（取代 V12 大一统堆叠方案）  
> **核心目标：** 将「顶级干净的桌面录屏与润色工作台（**ClickCapture**）」与「深度脚本 + 去 PPT 化动画合成引擎（**ClickMotion**）」彻底解耦，通过极薄的共享格式协议 **`packages/cvcap`**（`.cvcap` 无损分层采集包 + `shotlist.json` 采录单）实现**独立演进、各做各的顶级体验、成片无缝协同**。

---

## 文档导航

| 文档 | 目标读者 | 核心内容 |
|---|---|---|
| **总览与路线图（本文）** | 全体架构与开发者 | 病灶复盘、双项目解耦全景、资产迁移清单、Phase 0–3 实施计划 |
| [CVCAP_PROTOCOL.md](./CVCAP_PROTOCOL.md) | 两端引擎 / Rust / Node 开发者 | 为什么放弃 MP4 存储录屏、`.cvcap` 无损差异块存储格式、读写 SDK 与 `shotlist.json` 规范 |
| [CLICKCAPTURE_SPEC.md](./CLICKCAPTURE_SPEC.md) | 桌面端 / 工作台 UI 开发者 | **ClickCapture** 极简录屏工作台设计、反目标清单、UI 控件预算、Rust 采集层改造 |
| [CLICKMOTION_SPEC.md](./CLICKMOTION_SPEC.md) | AI 写稿 / 动效 / MCP 开发者 | **ClickMotion** 深度内容管线、5 大非 PPT 电影级动效原语、6 工具 MCP、终版合成流水线 |

---

## 1. 病灶复盘：为什么 V12 必须停止堆叠、直接解耦重写

基于当前仓库（约 7.3 万行代码）与实际界面/成片源码的审视，V12 存在的是**结构性产品定位分裂**，而非局部参数没调好：

1. **一套壳子硬塞 4 个互扯后腿的产品**：
   - 步进截图导览与博客生成器（`apps/extension` + 老版 `packages/studio/`）
   - 类 Screen Studio 桌面录屏器（`apps/desktop/src-tauri`）
   - AI Agent / MCP 制片厂（`packages/engine` + `packages/visual-skills` + `mcp`）
   - 外围小工具合集（封面工坊 `CoverWorkshop.tsx`、图文互动 `Article.tsx`、像素/音频质检台 `QaReview.tsx`）
2. **两套工作台同时在线，互相拖拽**：`scripts/build-desktop-web.mjs` 同时打包约 1 万行的老版 `packages/studio/` 与新版 React `packages/studio-app/`，导致大量兼容包袱与冗余状态。
3. **动画从底层就是「PPT 母版」**：
   - `packages/visual-skills/scene-shared.js` 的 `mountSceneShell` 给几乎所有场景强制套入「背景底板 + 顶部 HUD/角标 + 标题 + 卡片容器」。
   - `hero-title`、`problem-solution-split`、`bento-feature-grid`、`flow-architecture` 等 25 个预设场景的核心逻辑几乎都是「元素淡入上移 + 卡片逐个高亮」，每 4–6 秒整页 `<iframe>` 翻页一次，视觉观感必然像幻灯片。
4. **内容稿把「形式合规」当成「写作深度」**：
   - `packages/engine/script-audit.mjs` 与 `production-planner.mjs` 重点审计的是「是否出现禁词、单句是否超过 22 字、语速是否在 2.4–5.4 字/秒、是否填满 `role / question / visualAnchor`」。
   - Agent 的注意力被消耗在过检与填表上，缺少先调研真实源码/数据/反常识对比的机制，产出自然流于表面提纲。
5. **工作台把「工程调试台」直接端给普通用户**：
   - `packages/studio-app/src/editor/Editor.tsx`、`PropsPanel.tsx`、`ScriptPanel.tsx`、`ExportPanel.tsx` 将大量研发内部概念（如 `拍片四旋钮 (V12)`、`V9/V10 网页实景素材`、`V12 叙事锚点`、`0.82H 安全线`、`运动模糊快门采样`、`秒换音轨重封装 (-c:v copy)`、`20s 便携试片`）堆进 248px 窄栏与 9 宫格导出窗；
   - `styles.css` 中充斥 `9px/10px/11px` 小字和多层 `1px` 嵌套边框，人工刚录完视频打开工作台就会面对 4 条空轨道黑洞与 40+ 个控件。
6. **盲目自动桌面录屏 + MP4 提前烤死素材**：
   - `packages/engine/desktop-flow.mjs` 尝试让 AI 在缺少上下文的情况下驱动未知桌面软件，既不稳定又不知该录哪些片段；
   - `apps/desktop/src-tauri/src/video_capture.rs` 直接把录屏压成有损 H.264 `yuv420p` MP4 且默认把系统光标烤死在画面像素里，导致动画引擎后续二次合成时 UI 小字发虚、无法换光标或重定镜头。

---

## 2. 架构全景：物理分家，双协议「藕断丝连」

**演进策略**：先在仓库内部重构为**三个边界严格隔离的顶层目录**——`apps/capture-studio`（**ClickCapture**）与 `apps/motion-engine`（**ClickMotion**）之间**零代码引用、零 UI 组件共享、各自独立构建**；它们之间唯一的纽带是极薄的格式协议包 `packages/cvcap`。待协议在 Phase 3 跑通稳定后，可随时零成本拆成两个独立 Git 仓库。

```mermaid
flowchart LR
  subgraph Capture["项目 1：ClickCapture (apps/capture-studio)"]
    C_Rust["Rust WGC/WASAPI/UIA 无光标采集"]
    C_UI["极简录屏润色工作台 (React)"]
    C_HUD["接单引导 HUD + 隐身提词器"]
    C_Rust --> C_UI
    C_HUD --> C_Rust
  end

  subgraph Protocol["共享极薄协议层 (packages/cvcap)"]
    P_Shot["shotlist.json 采录单规范"]
    P_Pack[".cvcap 无损分层采集包与读取 SDK"]
  end

  subgraph Motion["项目 2：ClickMotion (apps/motion-engine)"]
    M_Script["Depth-First 深度写稿引擎"]
    M_Prim["5 大非 PPT 电影级动效原语"]
    M_Web["Playwright 网页自动采录"]
    M_Render["Chromium 合成器 + 词级字幕 + MP4 终版编码"]
    M_MCP["6 工具精简 MCP"]
    M_MCP --> M_Script
    M_Script --> M_Prim
    M_Web --> M_Prim
    M_Prim --> M_Render
  end

  M_Script -- "1. 导出桌面实拍需求" --> P_Shot
  P_Shot -- "2. 引导人类 5-8s 精准采录" --> C_HUD
  C_Rust -- "3. 产出纯净分层素材 (非 MP4)" --> P_Pack
  P_Pack -- "4. 零转码原生挂载与运镜" --> M_Prim
```

### 边界铁律
1. **UI 零交叉**：ClickMotion 永远不引入 ClickCapture 的任何编辑面板或门禁按钮；ClickCapture 永远不出现任何 AI 写稿参数、四旋钮、Scene Skill 模板或 G0–G8 状态胶囊。
2. **职责不越界**：
   - **桌面软件怎么录**：永远由 **ClickMotion 写清楚剧本与采录单（`shotlist.json`）**，交给 **ClickCapture 引导人类干净录完**；不再试图让 AI 瞎点未知 Windows 原生界面。
   - **网页演示怎么抓**：仍由 **ClickMotion** 内置 Playwright 自动抓取高分辨率网页状态与 DOM 坐标，必要时也可直接转存为 `.cvcap` 统一渲染。
   - **录屏素材怎么存**：ClickCapture 产出 `.cvcap` 分层目录包（**非 MP4**）；只有当用户主动点击「导出成片」或在 ClickMotion 产出终版总视频时，才做**唯一一次**终版 MP4 压制。

---

## 3. 现有资产去留与迁移映射表

| 当前仓库模块 | V2 决策 | 去向与改造说明 |
|---|---|---|
| `apps/desktop/src-tauri/src/{wgc_capture,audio_capture,uia,input_hook,teleprompter,overlay}.rs` | **核心复用 + 升级** | 迁入 **ClickCapture**：关闭 WGC 系统鼠标捕获，新增 120Hz 光标/形态采集与 `.cvcap` 差异块编码；保留 WASAPI 内录、UIA 控件包围盒与 `WDA_EXCLUDEFROMCAPTURE` 隐身提词器 |
| `apps/desktop/src-tauri/src/{session,video_capture}.rs` | **精简重写** | 移除「步进截图」与「直接压制 MP4」为主的分支，统一为 `.cvcap` 采集会话与 `shotlist.json` 接单流 |
| `packages/studio-app/` | **推倒重做 UI** | 抛弃现有 `Editor.tsx` / `PropsPanel.tsx` / `ScriptPanel.tsx` / `ExportPanel.tsx` / `QaReview.tsx` 布局，在 **ClickCapture** 内重写为 Screen Studio 级极简工作台 |
| `packages/studio/` 与 `apps/extension/` | **归档剥离** | 老版 1 万行工作台与步进截图浏览器扩展不再进入 V2 主线，移入归档分支/目录 |
| `packages/scene-runtime/stage.css` & `packages/core/captions.js` | **核心复用** | 现有词级字幕排版、描边对比度与安全区系统表现优秀，整体保留并迁入 **ClickMotion**（并精选 3 套给 **ClickCapture**） |
| `packages/engine/render/{stage-composer,hw-encoder,audio-mixer,segment-cache}.mjs` | **核心复用 + 适配** | 迁入 **ClickMotion** 合成层，增加 `.cvcap` 原生图层与时间映射挂载 |
| `packages/engine/ai-router/`（TTS / ASR / `split-take.mjs`） | **核心复用** | 迁入 **ClickMotion**（配音与字幕对齐）及 **ClickCapture**（录音转字幕与点字删剪） |
| `packages/engine/auto-recorder/`（Playwright `web_capture`） | **核心复用** | 保留作为 **ClickMotion** 的网页自动化取证工具 |
| `packages/visual-skills/scenes/`（25 个模板）& `scene-shared.js` | **废弃重写** | 彻底废除统一 PPT 母版与 25 个卡片模板，在 **ClickMotion** 中重写为 5 大电影级无卡片原语 |
| `packages/engine/{production-planner,storyboard-planner,script-audit,desktop-flow}.mjs` | **废弃重写** | 废除八股审查、G0–G8 机械流与盲目桌面自动化；重写为 `research.md` 驱动的深度写稿与 `shotlist.json` 生成器 |
| `cover-engine/`、`blog-exporter.js`、`html-exporter.js`、`QaReview.tsx` | **移出主线** | 不再作为主产品耦合，如有需要可作为独立小插件按需外挂 |

---

## 4. 分阶段实施路线图（Phase 0 ~ Phase 3）

| 阶段 | 核心目标 | 关键交付物 | 验收标准 |
|---|---|---|---|
| **Phase 0：立协议与共享读取层** | 先锁死边界契约，确保两边永远不再纠缠数据结构 | 1. `packages/cvcap/`：JSON Schema（`cvcap` + `shotlist`）、读写 SDK（Node/Browser）<br>2. Rust 侧与 JS 侧一致的瓦片帧编解码原型与基准测试 | 写入一段 5 秒 1080p60 模拟 UI 录屏（静止段 + 局部打字/菜单变化 + 滚动段），验证：<br>- 静止帧 0 字节增量<br>- 任意时间点 `getFrameAt(t)` 像素级 **0 误差**还原<br>- 10 次随机毫秒寻帧平均耗时 `< 15ms` |
| **Phase 1：打造 `ClickCapture`（项目 1）** | 先做出「打开就想用」的顶级干净桌面录屏工作台 | 1. Rust WGC 产出纯净无光标 `.cvcap`（含 `cursor.jsonl`、`events.jsonl`、UIA `bbox`、WAV）<br>2. `shotlist.json` 接单模式（引导 HUD + 隐身提词器 + 一键重录/下一镜）<br>3. 全新极简 React 工作台（70%+ 画布、3 Tab 右侧栏 `≤15` 个控件、单主轴时间线、导出 MP4/GIF/`.cvcap`） | - 工作台零内部研发术语、零 `9-10px` 蚁字、零多轨黑洞<br>- 独立录屏 10 秒并调焦/去气口/导出 MP4 全程流畅<br>- 导入 `shotlist.json` 可连续录出 3 个合规 `.cvcap` 镜头包 |
| **Phase 2：打造 `ClickMotion`（项目 2）** | 彻底解决内容没深度 + 动画像 PPT 两大核心缺陷 | 1. Depth-First 三阶段写稿流程（强制产出带真实证据的 `research.md` 与跨镜衔接标注）<br>2. 5 大非 PPT 动效原语（含原生挂载 `.cvcap` 的 `CVCap Cinema Stage` 与 `Continuous Canvas`、`Code Magic Move`）<br>3. 6 工具精简 MCP 与保留的高质量词级字幕引擎 | - 同一技术主题对比测试：脚本包含可核验证据与明确镜头衔接（`carryOver`）<br>- 连续 40 秒动画无「翻页卡片感」、无顶部装饰 HUD、UI 字体放大至 2.2× 仍像素级锐利 |
| **Phase 3：双项目闭环联调与清债** | 跑通端到端混合成片并清理历史代码债 | 1. 实战混排作品：ClickMotion 出稿 & `shotlist.json` → ClickCapture 采录 3 个桌面操作 `.cvcap` → ClickMotion 与 Playwright 网页、代码动效混排，一次导出终版 1080p60 MP4<br>2. 归档/移除旧 `packages/studio/` 与旧 25 模板 | - 从零完成一部 60–90 秒包含真实桌面操作 + 深度原理动画 + 词级字幕的成片，全过程只编码一次终版 MP4<br>- 旧债目录隔离清理完成，仓库测试全绿 |
