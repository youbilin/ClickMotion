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

## 浏览器 CVF 预览的 Web Worker 解码

- `openCvcapFromBuffers` 在浏览器支持模块 Worker 时，将索引和解码任务交给 `cvcap-decode.worker.js`。Worker 接收可转移的索引字节并自行解析帧记录，避免结构化克隆大量索引对象。它按恢复帧所需范围向主线程请求 CVF chunk，避免把完整 `.cvf` 文件再复制一份到 Worker。
- 主线程向 Worker 转移索引副本和请求的 chunk。内存流按区间复制，文件和 HTTP 读取直接转移独立缓冲区。Worker 将解码后的 RGBA 帧复制为快照再转移所有权，保留原帧供 LRU 和并发请求复用。关闭 Reader 会立即终止 Worker，并取消尚未完成的请求。ClickCapture 切换或关闭素材时释放旧 Reader，返回同一份采录单时保留仍在使用的 Reader。
- Worker 创建、初始化、通信或运行时发生基础设施错误时，Reader 自动切换到现有主线程解码器。文件格式错误和解码错误仍正常向调用方抛出，避免被静默掩盖。
- 无 Worker 环境继续直接使用主线程解码器。保留 `decodeInWorker: false` 显式关闭能力，便于集成回归和故障排查。
- ClickCapture 使用 ES 模块构建 Worker，入口从约 1.8 MB 降至约 15 KB。仅 ZPNG 路径按需加载约 1.8 MB 的 Zstandard 模块。主线程回退和 Worker 各生成一份该依赖，分发体积仍有优化空间。
- 桌面工作台保留原生预览优先级。浏览器及桌面软件回退路径使用上述 JavaScript 解码器，WebP 仍依赖浏览器原生解码。

## 按需读取 CVF

- ClickCapture 的本地 Rust 服务支持单区间 HTTP Range。有效请求用 `206` 返回所选区间，越界返回 `416`，普通 GET 仍返回完整内容。两条读取路径都从文件流式发送。响应向 WebView2 暴露 `Content-Range` 和 `Accept-Ranges`。
- `openCvcapFromBaseUrl` 首次只请求 CVF 的前 16 字节。按索引跳转时，Worker 与主线程回退路径使用相同的读取逻辑，核对每次返回的区间、流总长和实际字节数。关闭 Reader 会取消未完成的 HTTP 请求。旧服务若直接返回 `200`，Reader 复用该完整响应。当前 ClickMotion 静态服务使用这条兼容路径。
- 浏览器文件夹导入通过 `openCvcapFromBlob` 读取 File 切片。已有的 `openCvcapFromBuffers` 继续同步创建 Reader。索引、光标和事件文件仍完整读取。
- 本次采用已有的本地 HTTP 服务实现按需读取。规格中规划的二进制 WebSocket 尚未接入。

## 自动化验证

- `node --test tests/v3-cvcap-codecs.test.mjs`：5 项通过，包括强制 WASM 后端的 ZPNG 回环和 FFV1 边界值回环。
- 跨语言包验证覆盖 Node 写、Rust 读，以及 Rust 写、Node 读。ZPNG 和 LZ4 均逐像素比对合成样本。
- `node scripts/v2-rust.mjs test packages/cvcap/rust/Cargo.toml`：4 项 Rust 测试通过。
- ClickCapture Rust 测试共 32 项通过，3 项按需测试跳过。覆盖超过 4 GiB 的偏移计算以及本地 HTTP 服务的完整读取、区间和越界响应。
- `npm run check`：通过。
- 工作台生产构建和 ClickCapture Rust 检查通过，`npm test` 共 58 项通过。
- `node --test tests/v3-cvcap-worker.test.mjs` 通过 11 项。覆盖关键帧和增量帧恢复、并发 SKIP、逆向跳转、缓存复用、启动失败、运行中断、关闭取消、HTTP 响应校验、旧服务器回退和 Blob 切片。Chromium 在生产构建中逐字节验证四种 CVF 编码的 Worker 首帧，并检查 Zstandard 按需加载和离开工作台后的 Worker 释放。

## 浏览器联调与验收范围

- Chromium 连接本地 Rust 服务，直接跳转至 3840×2160 合成 QOI 样本的 366 ms 静止帧。三次 `206` 响应分别读取文件头、最近的关键帧及一帧增量，共 134,109 字节，完整 CVF 为 267,921 字节。恢复后的 RGBA 与原始帧 SHA-256 一致。
- 需要在实际 WebView2 中以真实 4K 包测量 seek 延迟、主线程长任务和内存占用。Chromium 小样本回归只验证功能。

## 尚未验收的指标与剩余工作

- 尚未执行 V3 规格中与 WebP-m1、QOI 的正式速度和体积基准，因此不宣称达到 `>20×` 或体积减少 `≥20%` 目标。当前适配自动化测试确保格式互通和无损。
- ZPNG 当前不支持训练字典，关键帧暂按单个 RGBA 图像编码。高分辨率基准后再确定关键帧分块策略和是否增加字典。
- DXGI MoveRects、Rust-WASM 帧解码、SharedArrayBuffer 与 WebGPU 增量纹理上传尚未实现。DirtyRegions 已完成能力探测、WGC 读取和 tile 映射，仍需真实设备上的压缩率与 CPU 基准。

## 复现

```powershell
npm ci --prefix packages/cvcap
npm ci --prefix apps/motion-engine
npm ci --prefix apps/capture-studio/ui
npx --prefix apps/motion-engine playwright install chromium
npm run build:capture
npm run check
node --test tests/v3-cvcap-worker.test.mjs
node --test tests/v3-cvcap-codecs.test.mjs
node scripts/v2-rust.mjs test packages/cvcap/rust/Cargo.toml
npm test
```
