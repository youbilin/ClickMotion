# ClickVideo V3 合规分发、自动化测试门禁与渐进迁移手册

> **所属范围：** 全仓库工程质量基建（`scripts/check.mjs`、`tests/`、`.github/workflows/`、`apps/capture-studio/src-tauri/nsis/`）  
> **核心目标：** 在不引入 GPL 传染风险与用户运行门槛的前提下，让 **ClickCapture** 开箱即用并通过 Windows 智能应用控制（SAC/SmartScreen），同时为 **ClickVideo V3** 的全部性能与几何特性建立不可退化的自动化门禁。

---

## 一、V3 开源许可证矩阵与隔离治理

### 1.1 各单元允许与禁止的许可证清单

| 仓库单元 | 对外/目标协议 | 允许引入的依赖协议 | 严禁引入 / 捆绑的依赖 |
|---|---|---|---|
| **`packages/cvcap`**（Rust + JS + WASM） | **MIT / Apache-2.0** | MIT、Apache-2.0、BSD-2/3-Clause、ISC、Zlib | 严禁 EPL-2.0（如 `elkjs`）、GPLv2/v3、AGPL |
| **`apps/capture-studio`**（桌面工作台与安装包） | MIT / Apache-2.0（随包侧载 FFmpeg DLL 遵循 LGPLv2.1） | MIT、Apache-2.0、BSD、`wgpu`/`glyphon`/`sherpa-onnx`/`ssstretch`、`FFmpeg LGPLv2.1 动态 DLL` | 严禁捆绑 GPL `libx264`、GPL `libx265`、非自由闭源 SDK (`fdk-aac`) |
| **`apps/motion-engine`**（本地 CLI / MCP 引擎） | MIT（可按需动态挂载可选排版器） | MIT、Apache-2.0、BSD、**隔离的 `elkjs` (EPL-2.0，可选依赖)** | 严禁将 `elkjs` 导入 `packages/cvcap` 或 `apps/capture-studio` |

### 1.2 `scripts/check.mjs` V3 新增静态门禁规则

随着 M0–M3 推进，需在 `scripts/check.mjs` 中新增以下四项静态扫描：
1. **EPL-2.0 隔离扫描**：扫描 `packages/cvcap` 与 `apps/capture-studio` 全部 `Cargo.toml`、`package.json` 与源码，若出现 `elkjs` 字符串直接判失败。
2. **GPL 捆绑禁令扫描**：扫描桌面端打包脚本与 `src-tauri/bundle` 资源清单，禁止在发布包构建配置文件中引入 `gpl` 版 FFmpeg 或静态链接 `x264`。
3. **LGPL §6 合规声明校验**：当 `apps/capture-studio/src-tauri/resources/bin/` 存在随包侧载的 FFmpeg DLL 时，强制要求存在 `THIRD_PARTY_NOTICES.md`（含 FFmpeg LGPLv2.1 原文声明、对应源码压缩包 URL 与 SHA-256 校验值）。
4. **V3 原语与 MCP 上限校验**：校验 `apps/motion-engine/mcp/server.mjs` 仍严格暴露 `TOOLS.length === 6`，校验 `choreography.mjs` 合法原语集合严格等于 V3 7 原语（`cvcap-stage`、`continuous-canvas`、`code-magic-move`、`terminal-trace`、`editorial-statement`、`benchmark-motion`、`sequence-lane`）。

---

## 二、LGPLv2.1 FFmpeg 侧载打包与原生 Media Foundation 方案

V2 阶段 `apps/capture-studio` 依赖用户本机提前安装 `ffmpeg.exe` 且硬编码 `-c:v libx264`。这带来两个问题：**普通用户开箱不能导出**，且若直接把带 `libx264` 的 `ffmpeg.exe` 打进 NSIS 安装包，会触发 **GPLv2+** 传染条款。V3 提供清晰的两阶段合规解法：

### 2.1 方案 A：LGPLv2.1 动态 FFmpeg 侧载（通用兼容 + GIF + FFV1 全覆盖）

- **M1-3 实装**：`scripts/build-capture-media.sh` 按 `THIRD_PARTY_NOTICES.md` 校验源码，交叉编译 Windows x64 动态库。参考项目 `serversideup/ffmpeg-lgpl-builds` 的 `v8.1.2-27` Windows 预编译包使用 `--enable-static --disable-shared`，不能直接用于此方案。这里采用 `--enable-shared --disable-static` 以及下列开关。
  `--disable-gpl --disable-nonfree --disable-version3 --disable-autodetect`
- **开启的合法免费/BSD/MIT 编码器**：
  - 硬件编码包括 `h264_nvenc`（NVIDIA）、`h264_qsv` + `libvpl.dll`（Intel QuickSync）、`h264_amf`（AMD AMF）。
  - 软编码兜底：`libopenh264`（Cisco **BSD-2-Clause** 开源 H.264 编码器，替代 GPL `libx264`）；
  - 无损兜底与音频：`ffv1`（LGPL 原生）、`aac`（FFmpeg 原生 LGPL AAC 编码器）、`gif` / `palettegen`。
- **`libopenh264` 导出参数适配（关键工程细节）**：
  - 随包的 `libopenh264` 使用 `constrained_baseline` 和码率控制。FFmpeg 8.1.2 实测拒绝 `-profile:v baseline`，可用 `ffmpeg -h encoder=libopenh264` 核对支持的名称。
  - 因此在 `apps/capture-studio/src-tauri/src/export.rs` 的参数生成器中必须按编码器分支处理：
    ```rust
    match encoder {
        "h264_nvenc" => args.extend(["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "18"]),
        "h264_qsv"   => args.extend(["-c:v", "h264_qsv", "-global_quality", "20"]),
        "h264_amf"   => args.extend(["-c:v", "h264_amf", "-quality", "quality", "-qp_i", "18", "-qp_p", "18"]),
        "libopenh264" => args.extend([
            "-c:v", "libopenh264",
            "-profile:v", "constrained_baseline", "-rc_mode", "bitrate",
            "-b:v", target_bitrate_arg, // 如 1080p -> "12M", 4K -> "35M"
            "-maxrate", max_bitrate_arg,
            "-bufsize", buf_size_arg,
        ]),
        "libx264" if cfg!(debug_assertions) => args.extend(["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]),
        _ => return Err("No working H.264 encoder".into()),
    }
    ```
- **履行 LGPL §6 义务清单**：
  1. 以动态共享库（`avcodec-*.dll`、`avformat-*.dll`、`avutil-*.dll`、`swresample-*.dll`、`libopenh264.dll` + `ffmpeg.exe`）形式随包放置在 `resources/bin/`，确保最终用户可自行替换底层 LGPL DLL；
  2. 在 ClickCapture 设置/关于页与 NSIS 安装向导 EULA 明确展示 FFmpeg LGPLv2.1 授权声明；
  3. 在 GitHub Release 附带与该构建完全一致的 FFmpeg 源码归档下载链接及对应 `SHA-256` 校验值。

### 2.2 方案 B：Windows 原生 Media Foundation 编码器（极限精简体积）

参照 Cap 的 `enc-mediafoundation` Crate 架构，对于只导出 MP4 的主流 Windows 用户，在 M1–M2 可进一步支持**直连 Windows Media Foundation (`IMFSinkWriter`)** 完成 H.264/AAC 硬件或系统编码：
- **优势**：MP4 导出零外部 FFmpeg 二进制依赖，安装包可压缩 30+ MB，且无需处理第三方 DLL 签名审查；
- **定位**：MP4 主路径优先走原生 Media Foundation（或作为 `CLICKCAPTURE_ENCODER=mf` 可选通道），仅在导出高质量调色板 GIF 或读写 `mkv-ffv1` 时按需调用侧载 LGPL FFmpeg。

---

## 三、Windows 代码签名与发布流水线演进（`.github/workflows/release.yml`）

未签名的 Windows `.exe` 安装包在现代 Windows 11 上会遭到 **SmartScreen 拦截** 甚至 **Smart App Control (SAC) 直接禁止运行**。V3 规划分两步走完签名体系：

| 阶段 | 签名方案 | 费用与接入方式 | 能力边界与必须提前规避的坑 |
|---|---|---|---|
| **阶段 1（纯开源零预算）** | **SignPath Foundation** | 免费（面向合规开源项目）；HSM 云端托管，支持 GitHub Actions 自动触发与 NSIS 内嵌 EXE/DLL 递归签名 | 1. 提供的是开源 **OV 证书**，能缓解部分 SmartScreen 提示，但 **无法自动通过 Windows 11 Smart App Control (SAC)** 拦截<br>2. SignPath 对**打包在内的上游第三方未签名二进制 DLL**（如 FFmpeg DLL）有严格审查限制，务必保留纯净编译来源证明与 SHA-256 追溯 |
| **阶段 2（商业可信发布）** | **Azure Artifact Signing**（原 Azure Trusted Signing） | 基础档 **`$9.99/月`**（含 5,000 次签名），通过 `azure/artifact-signing-action` 接入 `.github/workflows/release.yml` | 1. 签发带时间戳的 3 天短效证书，背靠微软智能安全图谱，**原生同时通过 SmartScreen 与 Windows 11 SAC**<br>2. **前置审核提醒**：微软目前个人开发者仅限美加地区，企业组织审核覆盖范围正逐步扩大（部分国家/地区仍未开放），且组织身份验证耗时 **`1–30` 个工作日**，必须在正式对外大规模发版前至少提前 1 个月提交主体审核 |

---

## 四、V3 自动化测试与性能回归门禁体系

### 4.1 音画同步测试矩阵（`sync_matrix`）

借鉴 Cap 的 `sync_matrix.rs` 测试范式，在 `apps/capture-studio/src-tauri` 与 `tests/` 中新增音画同步门禁矩阵，覆盖 **时钟抖动、随机丢帧、多段 `cuts` 合并、多段 `speed_ramps`（含 `0.25x` 慢放与 `3.0x` 快进）**：
- 生成在精确时间戳打入视觉闪块（Visual Flash）与 `1kHz` 短促音频脉冲（Audio Beep）的合成 `.cvcap` 工程；
- 导出 MP4 后用 `ffprobe` / FFmpeg 抽取每帧亮度峰值与音频 RMS 峰值位置，强制断言：
  1. **绝对音画偏移** `|t_audio - t_video| <= 250ms`；
  2. **多段拼接累积漂移** `<= 150ms`；
  3. **音轨与视频流总时长差** `|duration_audio - duration_video| <= 150ms`。

### 4.2 `.cvcap` 协议与 `framemd5` 无损回归测试

在 `tests/v2-phase0-cvcap.test.mjs` 与 `packages/cvcap/rust/` 中扩充 V3 用例：
1. **ZPNG & LZ4 双向对齐**：验证 Rust 写入的 `cvf-tile-zpng` / `cvf-tile-lz4` 与 Node/WASM 读出像素 `Buffer.compare === 0`，且 `FRAME_SKIP` 静止帧写入 `0` 字节，`10` 次随机寻帧平均耗时 `< 15ms`；
2. **`mkv-ffv1` `framemd5` 门禁**：专门生成含边缘 RGB 色值（`0`, `1`, `127`, `128`, `254`, `255`）的合成帧写入 `screen/screen.mkv`，对比编码前原始帧与解码输出帧的 `framemd5` 哈希 100% 匹配，彻底防范 FFmpeg Ticket #8635 类色彩回环偏差；
3. **V2 资产前向兼容**：保留读取 V2 历史 `cvf-tile-qoi` / `cvf-tile-webp` 包的集成测试。

### 4.3 ClickMotion 几何门禁、渲染性能与 7 原语 E2E

1. **确定性几何门禁单测**：构造故意重叠两个节点、文字越过 `0.82H` 字幕线、元素出界 `1920x1080` 的坏 `script.json`，断言 `compose_scenes` 拦截并返回结构化 `geometryAudit.errors[]`（包含准确 `segmentId` 与 `rule`）。
2. **渲染缓存命中与 `concat` 测试**：运行同一 `timeline.json` 两次，修改第 2 段口播后重跑，断言未修改的 `seg_01` / `seg_03` 命中 `.clickmotion-cache/<segHash>.mp4`，且拼出的 `master.mp4` 音画轨数、编码格式（H.264/AAC）与时长通过 `ffprobe` 校验。
3. **7 原语全集渲染测试**：在原有 5 原语测试基础上扩充 `benchmark-motion` 与 `sequence-lane`、ELK 自动排版 + `focusNodeId`、共享元素 `data-shared-id` FLIP 与 `@shikijs/magic-move` 预编译渲染帧非空及 `pageErrors === []` 断言。

### 4.4 离线 ASR 与强制对齐契约测试

- CI 环境不下载数百 MB 大型语音模型：通过轻量 Rust/Node 合成语音夹具（或极小测试 Stub）验证 `Silero VAD` 静音分段逻辑、`Paraformer` / `WhisperX` JSON 解析适配器以及时间戳单调递增校验（`cue[i].startMs <= cue[i].endMs <= cue[i+1].startMs`）。

---

## 五、V2 → V3 渐进式实施与零中断回滚开关

所有 V3 特性按 **M0 → M1 → M2 → M3** 分批合入 `main`，并通过环境变量与配方开关保留瞬间回滚路径，确保任何新后端在极端显卡/驱动环境下均可立即退回经过验证的 V2 基线：

| 子系统 | V3 控制开关（环境变量 / 配置） | V3 默认值 | V2 安全回退值 |
|---|---|---|---|
| **ClickMotion 渲染驱动** | `CLICKMOTION_FRAME_DRIVER` | `auto`（M2 起优先 `cdp`） | `seek`（传统 Playwright `seek + screenshot`） |
| **ClickMotion 片段缓存** | `CLICKMOTION_SEG_CACHE` | `1`（开启） | `0`（整片单进程直出） |
| **ClickMotion 硬件编码** | `CLICKMOTION_HW_ENCODER` | `auto`（自动探测） | `0` / `libx264` |
| **ClickMotion 拓扑排版** | `props.layout.engine` | `elk`（缺省坐标时） | `manual`（显式 `x/y`）或 `linear-spine` |
| **ClickCapture 合成器** | `CLICKCAPTURE_COMPOSITOR` | `wgpu`（M1 起） | `cpu`（软件回退基线） |
| **ClickCapture 编码器** | `CLICKCAPTURE_ENCODER` | `auto`（硬编/MF → OpenH264） | `libx264`（本地开发） |
| **CVCap 默认编码** | `CLICKCAPTURE_CVCAP_CODEC` | `zpng`（M2 起） | `qoi` / `webp` |
