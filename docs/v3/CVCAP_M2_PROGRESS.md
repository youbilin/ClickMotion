# CVCap M2-1 开发与验证记录

## 已交付：ZPNG 与 LZ4 双向瓦片编解码

- 保留 CVF v1 的 16 字节头、帧 chunk、24 字节索引和既有 codec 编号。新增 `codec = 3` 的 `cvf-tile-zpng` 与 `codec = 4` 的 `cvf-tile-lz4`，原 QOI、WebP 编号和读取路径不变。
- ZPNG 每行在 None、Sub、Up、Paeth 预测中确定性选择残差分数最低项，再用 Zstandard level 1 压缩。瓦片头采用 V3 规范中的 8 字节布局，当前不使用字典。
- LZ4 使用 V3 规定的尺寸前缀块格式，当前保存原始 RGBA，不启用 Sub 预滤波。
- Rust 脏瓦片由 Rayon 并行编码。结果按原网格顺序汇总，写入与索引时间顺序保持确定性。Node/WASM 路径提供纯 JavaScript LZ4 块编码器。
- Node Zstandard 优先使用运行时原生实现。Node 20 和浏览器使用 `zstd-codec` 的 MIT WebAssembly fallback。该依赖隔离在 `packages/cvcap`，根 `package.json` 仍不引入依赖。Rust crate 仅增加 MIT、Apache-2.0、BSD 兼容依赖。
- 解码器对 ZPNG 和 LZ4 均设置 512 MiB 输出上限，拒绝超限输入。

## 已交付：FFV1 高动态兜底

- Node `CvcapWriter` 可把 RGBA 帧流式写入 `screen/screen.mkv`，使用 FFV1 v3、GOP 1、16 slices、slice CRC 和 RGBA 像素路径。`manifest.video.encoding` 为 `mkv-ffv1`，轨道使用可选的 `screenMkv` 字段。
- Node `CvcapReader` 与 Rust `CvcapReader` 对 FFV1 暴露相同的 `getFrameAt` 语义，并通过 `CLICKVIDEO_FFMPEG_PATH` 选择随包 FFmpeg。Rust CLI `verify` 已覆盖 MKV 包的首尾帧。
- 回环测试覆盖 RGB 通道边界值 `0, 1, 127, 128, 254, 255`，Node 与 Rust 均逐字节比对。浏览器 buffer reader 会对 FFV1 明确返回未实现错误，避免把 MKV 误当 CVF 流读取。

## 已交付：DirtyRegions 能力探测与 tile 映射

- ClickCapture 使用 `RtlGetVersion` 精确读取 Windows build。只有 `BuildNumber >= 26100` 且 WGC 成功启用 `ReportOnly` 时才消费 `Direct3D11CaptureFrame.DirtyRegions`，确保编码器拿到完整帧。
- 脏矩形会按裁剪、缩放后的输出尺寸映射到 CVF tile 网格，并在采集帧到达快于编码循环时合并。`Some(&[])` 保留静止帧的零字节 `FRAME_SKIP` 语义。元数据缺失或无效时自动退回像素 diff，不会把旧系统的空脏区误判为静止。
- Windows 10 / Windows 11 23H2 及更早版本仍使用现有 SIMD/像素 diff 路径。DXGI `MoveRects` 仍标记为未接入，display capture 不会虚报该能力。

## 自动化验证

- `node --test tests/v3-cvcap-codecs.test.mjs`：5 项通过，包括强制 WASM 后端的 ZPNG 回环和 FFV1 边界值回环。
- 跨语言包验证覆盖 Node 写、Rust 读，以及 Rust 写、Node 读。ZPNG 和 LZ4 均逐像素比对合成样本。
- `node scripts/v2-rust.mjs test packages/cvcap/rust/Cargo.toml`：4 项 Rust 测试通过。
- ClickCapture Rust 测试：30 项通过，3 项 opt-in 测试按其环境要求跳过。
- `npm run check`：通过。
- `npm test`：47 项通过。

## 尚未验收的指标与剩余工作

- 尚未执行 V3 规格中与 WebP-m1、QOI 的正式速度和体积基准，因此不宣称达到 `>20×` 或体积减少 `≥20%` 目标。当前适配自动化测试确保格式互通和无损。
- ZPNG 当前不支持训练字典，关键帧暂按单个 RGBA 图像编码。高分辨率基准后再确定关键帧分块策略和是否增加字典。
- DXGI MoveRects、WASM/WebWorker/WebGPU 高性能预览仍未实现。DirtyRegions 已完成能力探测、WGC 读取和 tile 映射，但尚未完成真实设备上的压缩率与 CPU 基准。

## 复现

```powershell
npm ci --prefix packages/cvcap
npm run check
node --test tests/v3-cvcap-codecs.test.mjs
node scripts/v2-rust.mjs test packages/cvcap/rust/Cargo.toml
npm test
```
