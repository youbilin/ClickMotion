# CVCap M2-1 开发与验证记录

## 已交付：ZPNG 与 LZ4 双向瓦片编解码

- 保留 CVF v1 的 16 字节头、帧 chunk、24 字节索引和既有 codec 编号。新增 `codec = 3` 的 `cvf-tile-zpng` 与 `codec = 4` 的 `cvf-tile-lz4`，原 QOI、WebP 编号和读取路径不变。
- Rust 实时 ZPNG 编码器对相同行直接使用 Up，其余行最多采样 16 个像素，在 None、Sub、Up 之间选择。解码端保留 Paeth，兼容原有包和 JavaScript 写入器。Zstandard 仍使用 level 1，保留 8 字节瓦片头，当前不使用字典。
- Rust 对单瓦片和独立编码调用复用线程本地 Zstandard 上下文及两块暂存缓冲。普通线程保留上限为 9 MiB，Rayon 工作线程为 512 KiB，按滤波缓冲容量判断。录制关键帧另用 Writer 私有缓冲，随包关闭释放。解码 Up 行直接累加上一行，省去逐字节预测器分支。
- LZ4 使用 V3 规定的尺寸前缀块格式，当前保存原始 RGBA，不启用 Sub 预滤波。
- Rust 脏瓦片由 Rayon 并行编码。结果按原网格顺序汇总，写入与索引时间顺序保持确定性。Node/WASM 路径提供纯 JavaScript LZ4 块编码器。
- Node Zstandard 优先使用运行时原生实现。Node 20 和浏览器使用 `zstd-codec` 的 MIT WebAssembly fallback。该依赖隔离在 `packages/cvcap`，根 `package.json` 仍不引入依赖。Rust crate 仅增加 MIT、Apache-2.0、BSD 兼容依赖。
- QOI、ZPNG 和 LZ4 均在分配前校验声明的尺寸，单块 RGBA 或 ZPNG 滤波数据上限为 512 MiB。Rust 解码时还限制实际输出长度。旧版 `zstd-codec` 流式回退的尺寸参数仅作为分配提示，返回后另行核对长度。

## 已交付：FFV1 高动态兜底

- Node `CvcapWriter` 可把 RGBA 帧流式写入 `screen/screen.mkv`，使用 FFV1 v3、GOP 1、16 slices、slice CRC 和 RGBA 像素路径。`manifest.video.encoding` 为 `mkv-ffv1`，轨道使用可选的 `screenMkv` 字段。
- Node `CvcapReader` 与 Rust `CvcapReader` 对 FFV1 暴露相同的 `getFrameAt` 语义，并通过 `CLICKVIDEO_FFMPEG_PATH` 选择随包 FFmpeg。Rust CLI `verify` 已覆盖 MKV 包的首尾帧。
- 回环测试覆盖 RGB 通道边界值 `0, 1, 127, 128, 254, 255`，Node 与 Rust 均逐字节比对。浏览器 buffer reader 会对 FFV1 明确返回未实现错误，避免把 MKV 误当 CVF 流读取。
- `tests/v3-cvcap-codecs.test.mjs` 在常规 CI 中对 4 帧 13×7 的边界色样本执行 `framemd5`。原始 RGBA 和 MKV 均以 RGBA 格式逐帧输出哈希，保持输入帧序，并与 Node 直接计算的字节数、MD5 和帧数核对。本地 4 帧全部一致。该测试只验证样本的无损回环，未测量随机寻帧耗时。

## Windows 录制分辨率和时钟

- 首页和采录单共用「录制分辨率」。默认「标准」沿用宽度 1920 上限。选择「原尺寸」可保留 3840×2160、2160×3840 或 5120×1440 的物理像素。两档均限制在 8,294,400 像素和单边 8192 以内，超出时按比例缩小，宽高保持偶数且至少为 2。源表面上限为 7680×4320 的像素数和单边 16384。大窗口调整尺寸时沿用开录时的输出尺寸。
- `capture_open_selector` 和 `capture_start` 的可选 `resolution` 接受 `standard` 或 `native`。确认和重录保留当前选择，托盘新录制恢复默认。选择器从待录制配置初始化音频开关。按与目标重叠面积最大的显示器记录 `dpiScale`，不重复缩放物理坐标。WGC 无法完整容纳跨屏框选时回退 GDI。
- 录制帧、输入转发、光标和时长使用同一单调时钟，暂停期间冻结。硬件路径目标 60 fps，GDI 启动时为 30 fps。编码超时时跳过错过的采样点，后续帧保留实际时间，首帧对齐 0，包时长仍至少 200 ms。等待下一帧期间收到的输入保留到下一次处理。音频继续使用 WASAPI 采样时钟，共用暂停信号。
- Chromium 生产构建用模拟桌面接口检查首页及采录单发出的录制参数。Rust 在 3840×2160 ZPNG 合成包中验证 93 ms 变化帧、末端像素、160 ms 静止帧与逆向寻帧，另测暂停及恢复、多屏负坐标和混合 DPI。当前主机报告的活动显示模式为 2560×1440，真实 4K60 录制、硬件音画同步和 WebView2 播放仍需单独验证。

## Windows 采集与脏瓦片更新

- ClickCapture 使用 `RtlGetVersion` 精确读取 Windows build。只有 `BuildNumber >= 26100` 且 WGC 成功启用 `ReportOnly` 时才消费 `Direct3D11CaptureFrame.DirtyRegions`，确保编码器拿到完整帧。
- 脏矩形会按裁剪、缩放后的输出尺寸映射到 CVF tile 网格，并在采集帧到达快于编码循环时合并。`Some(&[])` 保留静止帧的零字节 `FRAME_SKIP` 语义。元数据缺失或无效时自动退回像素 diff，不会把旧系统的空脏区误判为静止。
- Windows 10 和 Windows 11 23H2 及更早版本的全屏录制优先尝试 DXGI Desktop Duplication。24H2 及以上版本若 WGC 无法启动或启用 `ReportOnly`，也会尝试 DXGI。只匹配目标显示器的物理坐标、尺寸与所属适配器，旋转屏、首帧超时和不支持的格式回退到 WGC 或 GDI。窗口和区域采集始终跳过 DXGI。
- `dxgi_capture.rs` 在录制线程按帧获取桌面，复用一张 D3D11 暂存纹理和上一帧 RGBA。第一帧完整读取，之后合并 `GetFrameMoveRects` 的源区与目标区及 `GetFrameDirtyRects` 的重绘区。向外取整映射到录制尺寸后，按最近邻采样公式反推每个输出矩形实际读取的首末源像素。通过 `CopySubresourceRegion` 从最终画面复制到暂存纹理的同一位置，再统一映射一次。这样能覆盖非整数缩放和重叠滚动。CVF v1 继续写入标准瓦片。
- 超过 64 个矩形或合计复制面积达到源画面一半时，GPU 整帧复制，有效脏区仍用于 CPU 更新。重叠部分按提交次数计入面积。设置 `CLICKCAPTURE_DXGI_COPY=full` 可强制整帧复制进行对照。上述阈值是初始策略，后续用真实录制数据校准。
- 首帧之后的等待超时或仅指针更新会复用上一帧并写入零负载 SKIP。桌面发生变化但元数据缺失、越界或长度异常时，重新读取完整画面并比较像素。设备丢失、分辨率变化、无法确认当前显示器上的可见指针已分离时，释放 DXGI 并切换到 WGC 或 GDI，沿用本次录制的时间基准。WGC 若不能关闭指针则放弃该会话。
- WGC 裁剪框越过屏幕右侧或下边界时，脏区映射与采样共用实际裁剪尺寸。读取纹理失败、尺寸改变、脏区无效或积压过多时，下一张有效画面会走像素比较。写入失败也会停止光标和音频线程。
- ClickCapture 实时录制默认写入 `cvf-tile-zpng`，保留已有包的读取方式。写入器只比较候选瓦片，排除移动源区和合并矩形中的未变化瓦片，增量帧只更新已写入的参考瓦片。单一后端的录制包增加可选的 `source.compositor` 与 `video.dirtySource`，中途切换后端时省略这两个字段。

### 2026-12-15 D3D11 4K 合成回读

Windows GNU 调试构建用默认硬件 D3D11 设备交替读取两张 3840×2160 BGRA 纹理。变化区为 128×128 和右下角 64×48。两种路径轮换顺序，各预热 3 次再测量 31 次。每次按相同的脏区更新 RGBA，并在计时外和完整参考图逐字节比较，两轮测试均通过。

| 复制方式 | 每次请求字节 | 第一轮 P50 / P95（ms） | 第二轮 P50 / P95（ms） |
|---|---:|---:|---:|
| 完整纹理 | 33,177,600 | 3.340 / 3.527 | 2.772 / 2.979 |
| 两个矩形 | 77,824 | 0.201 / 0.292 | 0.206 / 0.465 |

字节数按提交给 D3D11 的矩形计算。计时从提交复制到 `Map` 返回，包含同步等待，排除桌面获取、CPU 颜色转换和编码写盘。WARP 另测 37×13 的末端像素及 201×101 到 128×64 的移动、重绘和整帧回退。

实际录制时可在启动进程前设置 `CLICKCAPTURE_CAPTURE_STATS=1`，从标准错误输出读取汇总。DXGI 会话报告整帧和局部次数、区域数、累计请求像素与字节、复制到映射总耗时。录制结束报告首尾后端、实际采样帧率、错过的采样点、SKIP 数、关键帧数、平均写帧耗时、最长关键帧耗时和 CVF 文件字节数。帧率包含静止帧，错过的采样点按有效时长和目标间隔推算，和驱动丢帧数含义不同。写帧耗时包含编码及缓冲写入，排除关闭文件时的刷新。

## 浏览器 CVF 预览的 Web Worker 解码

- `openCvcapFromBuffers` 在浏览器支持模块 Worker 时，将索引和解码任务交给 `cvcap-decode.worker.js`。Worker 接收可转移的索引字节并自行解析帧记录，避免结构化克隆大量索引对象。它按恢复帧所需范围向主线程请求 CVF chunk，避免把完整 `.cvf` 文件再复制一份到 Worker。
- 主线程向 Worker 转移索引副本和请求的 chunk。内存流按区间复制，文件和 HTTP 读取直接转移独立缓冲区。Worker 将解码后的 RGBA 帧复制为快照再转移所有权，保留原帧供 LRU 和并发请求复用。关闭 Reader 会立即终止 Worker，并取消尚未完成的请求。ClickCapture 切换或关闭素材时释放旧 Reader，返回同一份采录单时保留仍在使用的 Reader。
- Worker 创建、初始化、通信或运行时发生基础设施错误时，Reader 自动切换到现有主线程解码器。文件格式错误和解码错误仍正常向调用方抛出，避免被静默掩盖。
- 无 Worker 环境继续直接使用主线程解码器。保留 `decodeInWorker: false` 显式关闭能力，便于集成回归和故障排查。
- 桌面工作台保留原生预览优先级。浏览器及桌面软件回退路径优先在 Worker 内使用 Rust-WASM，WebP 仍依赖浏览器原生解码。

## 跨源隔离与增量帧传输

- Tauri 的应用页面、Vite 开发和预览服务、本地 Rust 素材服务均配置 COOP 与 COEP。素材响应还允许跨源媒体嵌入。独立部署时，页面与 Worker 脚本均需满足隔离条件，仅给 CVF 响应加头无法启用共享内存。
- 浏览器 Reader 新增 `getFrameUpdateAt(timeMs, baseFrameIndex)`。传入当前纹理实际对应的帧号，首次或重建纹理时传 `null`。返回的 `regions` 按字节偏移描述连续 RGBA 矩形。前进时合并中间所有脏瓦片，重复帧和纯 SKIP 不返回像素。逆向、跨关键帧或缺少中间记录时返回整帧。瓦片坐标历史和 RGBA 帧缓存使用相同的条目上限。
- 主线程和 Worker 同时支持隔离时，每个 Worker 最多保留一块整帧大小的 SharedArrayBuffer。消费方在同步读取结束后调用 `release()`，之后不能再访问该视图。缓冲区占用中、隔离不可用或共享被拒绝时，Worker 改用独立 Transferable。原 `getFrameAt` 保持整帧语义。

## WebGPU 增量预览

- 桌面端继续优先使用原生预览。浏览器或桌面回退到 Web 预览时，工作台按需创建 WebGPU 设备，维护一张源分辨率的 RGBA 纹理。首帧整张写入，后续按 `regions` 的原点、行宽和偏移分别调用 `writeTexture`。静止帧跳过纹理写入，仍按当前时间更新镜头、光标和字幕。
- WGSL 负责缩放裁剪、圆角、阴影和点击波纹，输出到独立画布。可见画布继续通过 Canvas2D 组合背景、屏幕、矢量指针、字幕和按键提示。脱敏生效时使用原有全分辨率 Canvas2D 路径，在采样前应用遮挡、马赛克或模糊。
- 不支持 WebGPU、初始化失败或上传抛错时使用 Canvas2D。设备丢失后在下一次渲染尝试重建一次，强制整帧刷新。工作台卸载时释放设备、纹理、参数缓冲区与画布配置，即使采录单仍保留 Reader。Worker 交付的共享视图在同步写入结束后归还。
- 每次创建设备时，用纯绿色像素验证 WebGPU 画布能否经 Canvas2D 读取。部分 Linux 无头环境能正常提交纹理更新，跨画布绘制却得到透明像素。探测失败时改用独立 GPU 渲染目标，按输出分辨率异步读回合成结果。该路径仍保留源纹理增量写入，每帧额外读回一张预览图。自动化测试强制模拟透明探测结果，继续验证完整像素哈希。

## Rust-WASM 关键帧与瓦片解码

- ClickCapture 开发和生产构建都会运行 `packages/cvcap/build-wasm.mjs`。脚本用当前 Rust 工具链和锁文件编译 `wasm32-unknown-unknown` 的库目标。文件读写、FFmpeg、Rayon 和原生图像库留在桌面端。Vite 将生成的 `packages/cvcap/dist/cvcap.wasm` 作为带哈希的独立资源打包。CI 和 Windows 发布流程安装对应目标，Tauri 的脚本策略增加 `'wasm-unsafe-eval'` 以允许编译 WASM。
- 每个 Worker 持有独立实例，通过 Rust 导出的三个函数预留输入、解码和取得输出，无需额外的绑定生成器。WASM 和原生端共享 QOI、LZ4 解码及 ZPNG 行还原，WASM 的 Zstandard 解压使用纯 Rust 的 `ruzstd`。ZPNG 在滤波缓冲区中逐行还原，避免分配第二个完整帧。QOI 检查操作码、像素数量和结束标记，LZ4 在解压前核对尺寸前缀。
- WASM 校验帧或瓦片尺寸后解码，Worker 同步复制输出，避免并发跳转或内存增长导致旧视图失效。帧索引、增量合成、LRU 与并发请求合并仍在 Worker 的 JavaScript 中。浏览器默认按 256 MiB 估算缓存帧数，最少 4 帧，最多 64 帧。3840×2160 默认缓存 8 帧，显式 `cacheFrames` 继续生效。此预算仅覆盖缓存的 RGBA，未计入 WASM 内存、传输快照和工作帧。
- 模块下载失败、编译失败或 WASM 运行时陷阱会切回 Worker 内的原有解码器。格式错误会直接上报。生产构建中 Worker 入口约 19 KB，WASM 约 107 KB。正常 Rust-WASM 路径无需加载约 1.8 MB 的 `zstd-codec`。分发包仍包含主线程和 Worker 各一份 Zstandard 回退资源。

## 按需读取 CVF

- ClickCapture 的本地 Rust 服务支持单区间 HTTP Range。有效请求用 `206` 返回所选区间，越界返回 `416`，普通 GET 仍返回完整内容。两条读取路径都从文件流式发送。响应向 WebView2 暴露 `Content-Range` 和 `Accept-Ranges`。
- `openCvcapFromBaseUrl` 首次只请求 CVF 的前 16 字节。按索引跳转时，Worker 与主线程回退路径使用相同的读取逻辑，核对每次返回的区间、流总长和实际字节数。关闭 Reader 会取消未完成的 HTTP 请求。旧服务若直接返回 `200`，Reader 复用该完整响应。当前 ClickMotion 静态服务使用这条兼容路径。
- 浏览器文件夹导入通过 `openCvcapFromBlob` 读取 File 切片。已有的 `openCvcapFromBuffers` 继续同步创建 Reader。索引、光标和事件文件仍完整读取。

### ClickCapture 二进制 WebSocket

- 素材服务移到同一 Rust 工作区的 `apps/capture-studio/src-tauri/asset-server`，桌面端保留 `asset_server::AssetServer`。CI 可在 Linux 独立启动真实服务，无需构建 Tauri。服务绑定 127.0.0.1，发布版握手检查本机 Host 与 Tauri 页面来源，调试版另允许本机 HTTP 开发端口。只从登记目录读取标准索引和画面文件，解析实际路径后校验归属。
- `openCvcapFromBaseUrl` 仅在本机 `/pkg/:id` 的 manifest 响应声明 `X-CVCap-WebSocket: 1` 且两条轨道路径标准时连接 `/ws/cvcap/:id`。可传 `webSocket: false` 强制 HTTP。打开时读取完整索引与 16 字节 CVF 头。Worker 或主线程沿用按时间查索引的逻辑，只请求恢复所需的关键帧及增量，跳过 SKIP。
- 请求为 24 字节，小端顺序为 `CVS1`、请求号 u32、轨道 u32（0 索引、1 画面）、字节数 u32、起始偏移 u64。响应回显请求，追加文件总长 u64 和有效负载。索引的零偏移零长度请求取首段，其余请求需指定准确范围。每段最多 1 MiB，同一帧逐段读取，不同请求可交错。Reader 核对回显、总长和负载长度。
- 握手或索引传输失败时重新走 HTTP。播放中断线、响应错误或超时会关闭连接，核对 HTTP 的文件头和大小后重读受影响的帧块，本次 Reader 后续使用 HTTP。关闭 Reader 会取消待处理请求并阻止发起恢复。Blob 导入和旧版服务保持兼容。
- Chromium 实测通过真实 Rust 服务及 Worker 跳转 80×48 QOI 样本的 366 ms 静止帧，收到索引、CVF 头、300 ms 关键帧和 333 ms 增量，未通过 HTTP 下载索引或 CVF。解码结果与原始 RGBA 逐字节一致。Node 另覆盖乱序响应、关闭取消、断线、错误请求号、偏移与总长、分段组装和显式禁用。

## 自动化验证

- `node --test tests/v3-cvcap-codecs.test.mjs` 共 6 项通过，包括损坏与超限输入、强制 WASM 后端的 ZPNG 回环和 FFV1 边界值回环。
- 跨语言包验证覆盖 Node 写、Rust 读，以及 Rust 写、Node 读。ZPNG 和 LZ4 均逐像素比对合成样本。
- `node scripts/v2-rust.mjs test packages/cvcap/rust/Cargo.toml` 共 10 项 Rust 测试，覆盖跨尺寸复用、透明通道、旧版 Paeth 和 Up 行解码、串并行编码字节一致、快照隔离和损坏增量。
- ClickCapture Rust 常规测试 44 项，另有 4 项按需测试。本机运行常规测试和 D3D11 硬件回读基准共 45 项通过。独立素材服务另有 4 项，覆盖超过 4 GiB 的偏移计算、WebSocket 握手、二进制读取以及本地 HTTP 服务的完整读取、区间和越界响应。
- DXGI 合成测试覆盖多个重叠的移动矩形、源区露出、目标区重绘、非整数缩放、末端像素、无效元数据、SKIP 与 ZPNG 包乱序回读。测试将增量 RGBA 和解码结果分别与完整画面采样逐字节比对。Windows D3D11 WARP 使用 37×13 合成纹理验证行间距、重复映射和最后一个像素的局部更新。后端选择测试覆盖 WGC 能力不足和 DXGI 启动失败。
- `npm run check`：通过。
- 工作台生产构建和 ClickCapture Rust 检查通过，`npm test` 共 74 项通过。
- `node --test tests/v3-cvcap-worker.test.mjs` 共 24 项通过。覆盖关键帧和增量帧恢复、并发 SKIP、逆向跳转、缓存复用、跨帧脏区合并、共享缓冲区占用与拒绝共享、启动失败、运行中断、关闭取消、HTTP 响应校验、旧服务器回退和 Blob 切片。Rust CLI 写出的 QOI、LZ4、ZPNG 包由 WASM 与 JavaScript 乱序读取，逐帧比对 RGBA。Node 内的 Worker 模拟器还使用实际 WASM 模块验证 3840×2160 合成 QOI 的末端瓦片、SKIP 和缓存快照，并单独模拟运行时陷阱。另用 Rust CLI 的 `generate <dir> cvf-tile-zpng --4k` 样本，在 Node 和 WASM Worker 中乱序校验全部 6 帧，包括第二张关键帧、右下角透明像素、增量和 SKIP。
- Chromium 在生产构建中检查四种编码的实际 Worker 后端，逐字节验证首帧和 366 ms 跳转结果。拦截 WASM 下载后，对三种编码重复相同检查。仅 ZPNG 回退请求旧 Zstandard 模块。离开工作台后逐一确认 Worker 释放。

## 浏览器联调与验收范围

- `tests/v3-cvcap-preview.test.mjs` 使用 Vite 生产预览与 Chromium SwiftShader。在跨源隔离页面导入 3840×2160 QOI 文件夹，校验共享缓冲区尺寸、实际纹理写入范围和 1280×720 最终画布的完整像素 SHA-256。首帧写入 33,177,600 字节，样本中的 64×64 和 64×48 两块变化共写入 28,672 字节，静止帧为 0。测试还覆盖脱敏进出、跨关键帧、逆向跳转、主动销毁设备后重建、模拟写入失败、退出并重新打开。测试用的浏览器启动参数仅作用于自动化进程。
- Chromium 连接本地 Rust 服务，直接跳转至 3840×2160 合成 QOI 样本的 366 ms 静止帧。三次 `206` 响应分别读取文件头、最近的关键帧及一帧增量，共 134,109 字节，完整 CVF 为 267,921 字节。恢复后的 RGBA 与原始帧 SHA-256 一致。
- 需要在实际 WebView2 和物理 GPU 中确认隔离状态，以真实 4K 包测量 60 fps 播放、seek 延迟、主线程长任务和内存占用。上述字节数只计算源纹理写入，未计入 Worker 内部整帧恢复、显存分配或最终画布合成。

## 2026-12-15 单线程编码基准

在 Windows build 22631、Intel Core i7-13700H、Rust 1.99.1 x86_64-pc-windows-gnu 上运行独立 CVCap crate 的 release 示例。输入为 41,660,416 字节合成 RGBA。每个场景、每个编码器预热 1 轮，测量 5 轮，分别取编码和解码时间中位数。总吞吐用总原始字节除以各场景中位时间之和，MB 按 1,000,000 字节计算。每轮逐字节核对 RGBA 和尺寸，并检查编码长度稳定。样本生成和断言均在计时外。

| 编码 | 负载字节 | 编码 ms | 解码 ms | 编码 MB/s | 解码 MB/s |
|---|---:|---:|---:|---:|---:|
| ZPNG 优化前 | 11,488,045 | 281.774 | 51.302 | 147.85 | 812.06 |
| ZPNG 优化后 | 11,323,568 | 42.403 | 33.703 | 982.49 | 1,236.10 |
| LZ4 | 19,337,334 | 16.970 | 15.849 | 2,454.90 | 2,628.55 |
| QOI | 17,426,297 | 42.822 | 34.720 | 972.88 | 1,199.91 |
| WebP-m1 | 8,068,044 | 1,008.686 | 78.108 | 41.30 | 533.37 |

优化前基于 `c162fd7` 的编码器运行同一基准。其余三种编码的结果取自优化后的同一次运行。WebP 对照组通过可选的 `webp 0.3.1` 和 `libwebp-sys 0.9.6` 显式设置 `lossless = 1`、`method = 1`、`quality = 75`、`exact = 1`、`thread_level = 0`。WebP 解码走项目原生 `image` 路径。常规桌面构建不启用该基准依赖。

| 场景 | 输入 | ZPNG 编码 ms | WebP-m1 编码 ms | 加速倍数 | 比 QOI 缩小 |
|---|---|---:|---:|---:|---:|
| 静态界面 | 1 张 1920×1080 关键帧 | 9.418 | 67.791 | 7.20× | 49.54% |
| 逐字输入 | 128 块 128×128 瓦片 | 4.538 | 98.946 | 21.80× | 40.99% |
| 列表滚动 | 128 块 128×128 瓦片 | 10.564 | 126.774 | 12.00× | 41.79% |
| 动态渐变与颗粒 | 2 张 1920×1080 关键帧 | 17.884 | 715.175 | 39.99× | 33.97% |

这组混合样本中，ZPNG 编码速度达到 WebP-m1 的 23.79 倍，负载比 QOI 小 35.02%。动态样本对综合倍数影响很大，前三个 UI 场景合计 11.97 倍。固定输入只比较编解码器，未包括桌面采集、瓦片查找、文件写入和整包索引。CI 用 `--smoke` 核对小尺寸样本的四种回环，不按耗时判定成败。

## 2026-12-15 原生整包基准

`package_bench` 复用上面的合成图案，以 60 Hz 时间戳连续写 128 帧。每 32 帧包含桌面、静止、逐字输入、右侧三分之一列表滚动、4 帧全屏动态及静止尾帧。共 20 个关键帧、72 个增量和 36 个 SKIP。使用默认 128 像素瓦片、2 秒关键帧间隔、60% 阈值和有效脏矩形。逐帧核对索引连续性、零负载 SKIP 和完整 RGBA。CI 运行 515×257 边缘瓦片样本，不设耗时门槛。

写入时间累加创建、每次写帧和完成包的耗时，包含文件缓冲刷新，未强制物理落盘。帧率是 128 除以该时间，包含静止帧，不含输入生成、采集、音频和回读校验。整包计入 CVF、3,072 字节索引、manifest、edit 和空事件与光标轨道。寻帧按固定乱序抽取 32 个位置，覆盖周期内全部相位。每个位置新开 Reader（计时不含打开），先在空的 4 帧 LRU 上读取，再立即重读，均逐字节校验。未清空系统文件缓存。

下表是同一 Windows 主机上 `c11fb45` 的编解码实现，单次运行。独立 crate 的 `capture` 配置复刻桌面发行参数（`opt-level = "z"`、thin LTO、单代码生成单元、strip、panic abort），不含 Tauri 进程。线程数为 Rayon 池大小，不绑定物理核心。延迟单位均为毫秒。

| 编码 / 分辨率 | 构建 / 线程 | 整包字节 | 写入 fps | 关键帧 P50 / P95 / 最大 | 增量 P95 | 冷 / 热平均寻帧 |
|---|---|---:|---:|---|---:|---|
| ZPNG 1080p | release / 20 | 88,858,523 | 418.67 | 11.77 / 14.93 / 15.08 | 2.02 | 11.32 / 1.33 |
| LZ4 1080p | release / 20 | 150,003,865 | 635.97 | 6.47 / 6.92 / 7.42 | 2.55 | 7.45 / 1.33 |
| ZPNG 4K | release / 1 | 314,909,353 | 73.20 | 56.01 / 60.60 / 62.40 | 21.95 | 46.16 / 4.98 |
| ZPNG 4K | release / 20 | 314,909,353 | 95.06 | 58.33 / 66.12 / 66.64 | 5.62 | 46.36 / 5.05 |
| LZ4 4K | release / 20 | 602,716,628 | 142.39 | 38.37 / 40.29 / 41.46 | 6.21 | 32.18 / 5.07 |
| ZPNG 4K | capture / 20 | 314,909,353 | 72.54 | 80.78 / 86.80 / 89.99 | 6.24 | 59.38 / 5.03 |
| LZ4 4K | capture / 20 | 602,716,628 | 128.61 | 36.55 / 48.95 / 50.25 | 6.66 | 49.13 / 5.06 |

两种编码的 4K 冷寻帧均超过 15 ms。多线程显著缩短滚动增量的 P95，关键帧仍超过 60 fps 的单帧预算。混合吞吐不能代表持续 4K60 录制或 WebView2 拖动体验。

### 4K 写入与原生寻帧优化

- Writer 为不超过 32 MiB RGBA 的 ZPNG 关键帧复用滤波和压缩缓冲，3840×2160 时两块合计约 63.4 MiB。压缩输出直接写入 CVF，参考帧原地更新。滤波数据达到 4 MiB 且线程池有多个工作线程时，以约 256 KiB 的完整行组并行计算，每组从原图读取前一行。关键帧仍只有一条标准 Zstandard 数据流，未修改 CVF v1、预测器、瓦片尺寸、关键帧间隔和脏区阈值。增量按顺序写入 256 KiB 文件缓冲，省去整帧负载拼接。
- Rust Reader 新增 `get_frame_shared_at`，缓存命中和 SKIP 共用不可变快照，应用增量时写时复制。旧 `get_frame_at` 保持独立 Vec。对至少 8 块、边长不超过 256 的 ZPNG 和 LZ4 增量，先校验瓦片边界和声明尺寸，再分批并行解码，单批有效 RGBA 最多 8 MiB，按文件顺序回填。错误不覆盖旧快照。原生预览与导出接入共享接口。MP4 和 GIF 顺序导出的缓存改为 4 帧，4K 时最多约 127 MiB 的缓存像素，不含正在使用的快照或编解码和合成缓冲。
- 桌面发行和独立 `capture` 配置仅将 `cvcap`、`zstd-sys`、`lz4_flex` 改为 `opt-level = 3`，应用其他部分仍为 `"z"`。保留旧编译参数仅应用代码优化时，4K ZPNG 关键帧 P50 为 45.85 ms，共享冷寻帧均值为 43.28 ms。要复现上表原始基线，请使用基准提交 `03e71f5`。

相同样本优化后各分辨率和编码的 CVF、索引及整包字节数均与基线相同。每行一次完整运行，时间单位为毫秒。旧接口和共享接口分别新开 Reader，立即重复读取命中共享缓存只取得引用，不包含上传、合成及显示。

| 编码 / 分辨率 | 构建 / 线程 | 写入 fps | 关键帧 P50 / P95 / 最大 | 增量 P95 | 旧接口冷 / 热均值 | 共享冷 / 热均值 |
|---|---|---:|---|---:|---|---|
| ZPNG 1080p | release / 20 | 477.35 | 10.54 / 12.31 / 13.92 | 2.03 | 11.07 / 1.47 | 9.53 / 0.00090 |
| LZ4 1080p | release / 20 | 685.03 | 6.10 / 6.98 / 7.01 | 2.11 | 7.29 / 1.34 | 5.52 / 0.00092 |
| ZPNG 4K | release / 1 | 81.50 | 43.46 / 47.70 / 52.21 | 23.76 | 53.62 / 5.88 | 46.53 / 0.00121 |
| ZPNG 4K | release / 20 | 125.00 | 39.81 / 58.51 / 71.58 | 6.40 | 39.34 / 5.10 | 34.07 / 0.00104 |
| LZ4 4K | release / 20 | 156.99 | 34.98 / 38.51 / 39.00 | 6.18 | 27.89 / 5.49 | 22.79 / 0.00123 |
| ZPNG 4K | capture / 20 第一次 | 129.44 | 40.48 / 52.79 / 55.73 | 5.35 | 39.23 / 5.28 | 33.74 / 0.00098 |
| ZPNG 4K | capture / 20 第二次 | 119.70 | 44.76 / 48.84 / 55.79 | 5.62 | 45.83 / 6.50 | 38.87 / 0.00118 |
| LZ4 4K | capture / 20 第一次 | 163.87 | 33.15 / 41.91 / 46.29 | 4.49 | 26.57 / 5.03 | 21.17 / 0.00097 |
| LZ4 4K | capture / 20 第二次 | 120.41 | 44.20 / 58.50 / 61.29 | 4.81 | 27.65 / 5.56 | 22.49 / 0.00101 |

同机不同轮次有波动。LZ4 4K release 另一次写入仅 97.90 fps，关键帧 P95 达 146.18 ms。单线程 ZPNG 的旧接口冷寻帧耗时较基线上升。两轮桌面参数下 ZPNG 写入和共享寻帧均有改善，LZ4 写入速度未稳定提升。4K 冷寻帧仍未达到平均 15 ms，需继续分解关键帧解压和多帧滚动恢复成本。

### 4K 冷寻帧分段计时

可选的 `seek-profile` 特性在 Reader 内按阶段累计墙钟耗时，默认构建不采集。基准沿用原有 32 个乱序位置，按有效画面把静止尾帧归到对应关键帧，分别统计独立 Vec 与共享接口。下表为优化前同机 `capture` 配置、20 线程单轮实测，单位为毫秒。分段数据为共享冷寻帧均值，未计入分段的开销包括索引定位、缓存操作和释放临时缓冲。解码列对 ZPNG 只计瓦片头检查和 Zstandard 解压，行还原另含紧凑化。增量应用含解析、解码和回填。

| 编码 / 场景 | 样本 | 独立 / 共享 | 关键帧读取 | 解码 | 行还原 | 参考帧复制 | 增量读取 | 增量应用 |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| ZPNG 桌面 | 6 | 36.94 / 26.76 | 0.45 | 23.34 | 2.91 | 0 | 0 | 0 |
| ZPNG 输入 | 10 | 38.47 / 32.01 | 0.44 | 22.61 | 2.92 | 5.84 | 0.06 | 0.09 |
| ZPNG 滚动 | 8 | 69.29 / 65.19 | 0.42 | 24.45 | 3.08 | 7.38 | 1.99 | 27.11 |
| ZPNG 动态 | 8 | 43.41 / 36.27 | 5.84 | 25.94 | 3.88 | 0 | 0 | 0 |
| LZ4 桌面 | 6 | 22.67 / 16.31 | 1.21 | 14.95 | 0 | 0 | 0 | 0 |
| LZ4 输入 | 10 | 30.65 / 24.48 | 1.38 | 16.14 | 0 | 6.55 | 0.06 | 0.18 |
| LZ4 滚动 | 8 | 50.74 / 41.49 | 1.30 | 15.97 | 0 | 6.04 | 3.09 | 14.24 |
| LZ4 动态 | 8 | 29.41 / 19.19 | 10.95 | 6.83 | 0 | 0 | 0 | 0 |

同轮 ZPNG / LZ4 共享冷寻帧均值 40.39 / 25.88 ms。另一次关闭分段计时的独立运行测得 33.98 / 21.91 ms，轮次差异不能直接归因于计时。CI 用小尺寸回环验证分组计数和热读快照复用，不设时间门槛。

### 大关键帧的并行压缩与解压

原生 Writer 的 ZPNG 关键帧在滤波后达到 8 MiB 且原始 RGBA 不超过 32 MiB 时，每 1 MiB 滤波字节独立压缩为一个标准 Zstandard 帧，末段可短。各线程在 Writer 的压缩缓冲中写入互不重叠的区域，然后按顺序紧凑排列。4K 为 32 段，1080p、普通瓦片和独立编码接口沿用单帧。CVF v1 头、瓦片头、索引、压缩等级与行预测不变，分段不增加自定义字段，不重置跨段的 Up 预测。原生解码检查各段的压缩边界、声明输出、实际输出和总长度，仅对符合上述布局的负载并行解压。其他布局和单线程采用原有整块解码。

Rust 测试覆盖高熵像素、透明通道、跨段重复行、旧版单帧解码、旧整块解码器读取新包，以及末段截断、中段损坏和多余输出。Node 和 WASM Worker 对同一 Rust 4K 录制包逐像素乱序回读。生产构建的 Chromium Worker 在 Rust WASM 和强制 JavaScript 回退两条路径上，分别对首帧、跨关键帧后的末帧核对完整 RGBA 的 SHA-256，并确认实际后端。

同机 4K ZPNG、20 线程、`capture` 加 `seek-profile`，整包从 314,909,353 降至 314,715,362 字节。三轮使用相同输入，未更改帧种类或寻帧位置。首轮出现写入长尾，尚不能保证每张关键帧在 16.67 ms 内完成。

| 轮次 | 写入 fps | 关键帧 P50 / P95 / 最大 ms | 共享冷寻帧均值 ms | 其中桌面 / 输入 / 滚动 / 动态 ms |
|---|---:|---|---:|---|
| 1 | 138.29 | 18.46 / 139.93 / 277.06 | 18.93 | 6.29 / 13.13 / 40.12 / 14.47 |
| 2 | 275.90 | 14.85 / 24.12 / 30.98 | 15.96 | 6.02 / 10.96 / 32.34 / 13.29 |
| 3 | 266.68 | 16.79 / 20.95 / 24.91 | 16.94 | 6.13 / 11.55 / 34.44 / 14.31 |

## 尚未验收的指标与剩余工作

- 混合合成样本满足速度和体积目标，静态界面与滚动分项速度仍低于 20 倍。还需在真实录制素材、桌面发行构建上测量多核吞吐、关键帧延迟与整包体积。维持现有关键帧间隔和脏瓦片占比阈值，避免仅依赖合成样本调整跳转成本。
- ZPNG 未启用训练字典。大关键帧分段后仍需复测真实素材的体积、写入长尾和冷寻帧延迟，尤其是长时间连续滚动。
- 仍需在真实显示器验证 DXGI 驱动下发的移动矩形、多屏切换、系统光标分离及设备丢失后的连续录制，并与 WGC、像素比较路径对照测量高频滚动时的 CPU 占用、压缩率和帧率。合成纹理测试不覆盖物理驱动与 WebView2。

## 复现

```powershell
rustup target add wasm32-unknown-unknown
npm ci --prefix packages/cvcap
npm ci --prefix apps/motion-engine
npm ci --prefix apps/capture-studio/ui
npx --prefix apps/motion-engine playwright install chromium
npm run build:capture
npm run check
node --test tests/v3-cvcap-worker.test.mjs
node --test tests/v3-cvcap-preview.test.mjs
node --test tests/v3-cvcap-codecs.test.mjs
node scripts/v2-rust.mjs test packages/cvcap/rust/Cargo.toml
node scripts/v2-rust.mjs run packages/cvcap/rust/Cargo.toml --release --locked --features codec-bench --example codec_bench
node scripts/v2-rust.mjs run packages/cvcap/rust/Cargo.toml --locked --example package_bench -- --smoke
node scripts/v2-rust.mjs run packages/cvcap/rust/Cargo.toml --locked --example package_bench --release -- --1080p
node scripts/v2-rust.mjs run packages/cvcap/rust/Cargo.toml --locked --example package_bench --release
node scripts/v2-rust.mjs run packages/cvcap/rust/Cargo.toml --locked --example package_bench --profile capture
node scripts/v2-rust.mjs run packages/cvcap/rust/Cargo.toml --locked --example package_bench --profile capture --features seek-profile
# 单线程对照在新的 PowerShell 窗口设置 $env:RAYON_NUM_THREADS = '1' 后重复运行。可在 -- 后指定 zpng、lz4、qoi 或 webp。
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/asset-server/Cargo.toml --locked
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml
node scripts/v2-rust.mjs test apps/capture-studio/src-tauri/Cargo.toml --locked --lib benchmark_dxgi_4k_readback -- --ignored --nocapture
npm test
```
