# ClickMotion M2-2 开发与验证记录

## 2026-12-15 动态 4K 素材与增量导出

### 复现与适用范围

在仓库根目录串行运行。默认仍是静态网页。使用 `--source screen` 时，每轮只渲染一个动态屏幕分镜，编辑时修改它的缩放。用 `--source dynamic` 在七原语片中替换屏幕素材，编辑时只改标题。两种模式都按目标分辨率和帧率生成一份可重复使用的 LZ4 瓦片包，源包生成不计入导出时间。输入包含静止区域、独立 120 Hz 光标、点击、局部更新、滚动和连续整屏变化。这是合成的屏幕负载，真实采集和 WebView2 拖动仍需单独验证。

```powershell
node scripts/benchmark-motion.mjs --source screen --resolution 4k --fps 30 --shot-ms 2000 --workers 1
node scripts/benchmark-motion.mjs --source screen --resolution 4k --fps 60 --shot-ms 2000 --workers 1
node scripts/benchmark-motion.mjs --source dynamic --resolution 4k --fps 30 --workers 1
node scripts/benchmark-motion.mjs --source dynamic --resolution 4k --fps 60 --workers 1
node scripts/benchmark-motion.mjs --resolution 720p --fps 30 --workers 2
node scripts/benchmark-motion.mjs --resolution 1080p --fps 60 --workers 2
node --test --test-concurrency=1 tests/v3-motion-benchmark.test.mjs
```

### 源画布更新

舞台以最后成功绘制的帧索引请求变化区域，使用四帧解码缓存。无变化时不上传像素。可转移缓冲区直接创建像素视图，共享缓冲区按区域复制后释放。逆向定位、缺少历史或绘制异常后按完整帧重建。光标与点击波纹使用素材时钟，缩放和跨镜动画保留分镜时钟。静态图片只需绘制到源画布一次。

用 `node scripts/motion-source.mjs <基准输出目录>/screen-0.cvcap` 单独测量两种更新方式。读取耗时包括本地 HTTP、解码、打包和 Worker 通信。上传耗时包括像素视图构造和画布写入调用，不含屏幕缩放、CDP 取帧或 H.264 编码。两种方式顺序运行，系统缓存与负载可能影响结果。下表给出 2 秒单镜合计，字节量指送入源画布的 RGBA 数据。

| 源 | 全帧 / 分区（字节） | 减少 | 跳过上传帧数 | 读取（ms） | 上传（ms） |
|---|---|---:|---:|---|---|
| 4K30 | 1,990,656,000 / 622,698,496 | 68.72% | 11 / 60 | 3526 / 1728 | 1232 / 117 |
| 4K60 | 3,981,312,000 / 1,210,253,312 | 69.60% | 23 / 120 | 6046 / 4285 | 1961 / 247 |

Chromium 回归逐通道对照完整帧读取，包含非整块边缘、跳帧、回退、重复时间、模拟写入异常和释放计数。关闭独立缩放后，二倍速与原速在相同素材时间的画面、指针和点击波纹一致。另在 4K30 单镜上对照改动前后，冷渲染和改缩放两轮的编码前 JPEG 序列及成片解码像素摘要均分别相同。

### Windows 端到端结果

本机与下文七原语基准相同，使用 CDP JPEG 95、软件 H.264，4K 每路至多 4 个编码线程。每组一次冷渲染、一次全命中、一次局部编辑，计时包含混音或母带校验与音视频合并。全部 21 次导出音画时长差为 0 ms。表中峰值是冷渲染进程树 RSS，取帧均值和 P95 也取冷渲染。

| 素材 / 输出 | Worker | 冷 / 全命中 / 编辑（s） | 冷取帧均值 / P95（ms） | 峰值（MiB） | 编辑节省 |
|---|---:|---|---|---:|---:|
| 2 秒动态单镜 4K30，旧全帧路径 | 1 | 16.68 / 0.21 / 17.47 | 229.89 / 275.50 | 2633 | −4.72% |
| 2 秒动态单镜 4K30 | 1 | 15.13 / 0.19 / 14.42 | 204.73 / 252.21 | 2511 | 4.68% |
| 2 秒动态单镜 4K60 | 1 | 26.91 / 0.19 / 27.47 | 198.79 / 232.47 | 2540 | −2.05% |
| 6.3 秒动态七镜 4K30 | 1 | 36.97 / 0.33 / 3.77 | 141.27 / 332.23 | 2044 | 89.80% |
| 6.3 秒动态七镜 4K60 | 1 | 64.85 / 0.33 / 6.66 | 136.53 / 312.58 | 2499 | 89.72% |
| 6.3 秒网页七镜 720p30 | 2 | 3.83 / 0.26 / 1.04 | 19.22 / 42.64 | 934 | 72.71% |
| 6.3 秒网页七镜 1080p60 | 2 | 11.78 / 0.30 / 2.15 | 42.93 / 107.76 | 1395 | 81.75% |

单镜编辑会重做全部视频帧，时间波动可能使编辑耗时超过冷渲染。4K30 单镜冷渲染在这次对照中缩短 9.30%，4K60 单镜冷渲染仍仅约 4.46 fps。七镜编辑均复用六镜和母带。上轮限制编码线程后的静态网页七镜，720p30、1080p60、4K30 和 4K60 的冷渲染 / 编辑分别为 3.61 / 1.40、10.55 / 2.59、39.03 / 4.31 和 63.82 / 6.77 秒。本轮 720p30 改标题仍未达到节省 80% 的目标。不同素材和单次采样之间的差值不能单独归因于某项优化。

## 2026-12-15 转场选音与母带复用

从 [UI SFX 的固定版本](https://github.com/romainsimon/uisfx/tree/9950fe66f993a6660dab9c2651dcbcd899ffd83b/packages/uisfx/sounds) 比较 22 个候选的起音、衰减与频谱，选入 4 个 CC0 合成短音。仅引入处理后的 PCM，不引入播放库。硬切使用 studio/snap，终端衔接使用频率较低的 mechanical/press，代码变形使用 glass/snap，横移使用 studio/swipe。缩放和深度桥接保留原有空气声和低频重音。三套背景铺底保持原文件。完整音库约 3.08 MB，[授权和复现说明](../../apps/motion-engine/assets/audio/README.md) 随库保存。

新音效在混音前按实际增益测得最响连续 100 ms RMS 介于 −40.19 与 −38.13 dBFS，首尾采样为零。将四种转场分别置于 260、1310、2360、3410 ms，配合已有 4320 ms 百炼旁白和默认铺底，输出 4680 ms 立体声 WAV。FFmpeg 独立复测为 −14.00 LUFS、−1.43 dBTP。这是单个样本的电平验证，实际混音仍需结合口播试听。

启用分镜缓存时，渲染会校验 `audio/master.wav` 与 `.clickmotion-cache/audio.json`。命中时跳过解码、混音和双遍响度调整，返回 `audioCacheHit: true`。仅保存一份母带。校验覆盖实际旁白内容、时间、增益、转场、用到的音效与铺底、时长、响度、FFmpeg 版本和混音代码。静音预设忽略转场，保留人声。关闭分镜缓存也会关闭母带复用。改变标题、分辨率或帧率不影响音频。回归覆盖损坏文件、残缺校验信息、就地替换旁白与参数修改。

复现命令为 `node --test --test-concurrency=1 tests/v3-audio.test.mjs tests/v3-segment-cache.test.mjs`。

## 2026-12-15 七原语渲染基准与并发预算

### 运行方法

安装文末的依赖后，在仓库根目录串行运行。使用本地网页生成 960×540 的静态 WebP .cvcap，编排标题、屏幕缩放、自动布局画布、带共享词元的预编译代码、终端、柱图与时序图。图中数字只用于驱动动画。每次启动都在 `.tmp/motion-bench-*/` 创建独立目录，保留 `report.json`、输入包、分镜缓存及各组的 `cold.mp4`、`warm.mp4`、`edit.mp4`。仅回归测试自动清理其临时目录。

```powershell
node scripts/benchmark-motion.mjs --smoke
node scripts/benchmark-motion.mjs --matrix
node scripts/benchmark-motion.mjs --resolution 4k --fps 30 --workers 2 --cycles 10
node scripts/benchmark-motion.mjs --resolution 1080p --fps 60 --driver seek --format png --grain 0.025 --shot-ms 1500 --encoder auto
```

- `--smoke` 用 720p、5 fps 验证非整帧边界。`--matrix` 串行运行下表十组，默认软件 H.264、CRF 18、medium。自选分辨率 `720p|1080p|4k`、帧率 `30|60`、Worker 上限 `1–8`、驱动 `cdp|seek`、取帧 `jpeg|png`、颗粒 `0–0.03`，编码器 `libx264|auto`。每镜默认 900 ms，每轮七镜，`--cycles` 重复时使用不同分镜 ID。可组合 1–100 轮和 800–60000 ms 镜长，脚本限制总时长 10 分钟。
- 每组使用空分镜缓存开跑，接着全命中，再修改中间一轮的标题文字。下一镜为硬切，故只重做一个分镜。计时覆盖完整 `renderMaster`，包括双遍音频母带、浏览器启动、取帧、逐帧哈希、编码、缓存校验及合并，排除前期采样网页、布局、代码编译、采样器启动和事后解码验证。没有清空操作系统文件缓存。`outputFps` 是成片帧数除以该轮耗时，命中缓存时不能把它解读为实际取帧速度。
- `captureMs` 统计各 Worker 从定位到拿到 PNG 或 JPEG 95 的耗时，`writeMs` 单独统计 FFmpeg 管道写入。P95 使用升序排列后向上取整的百分位。全命中时两个统计量均为空。每次取帧只保留摘要，按全局帧序比较同配置 CDP 冷渲染。编码器线程数可随并发改变，跨并发比较使用编码前数据。
- 验证每轮分镜命中列表、帧号、H.264/AAC、尺寸、有限范围 BT.709 矩阵、采样率、总帧数和音画时长差。FFmpeg 解码全部视频帧，按顺序读取 `framemd5` 并检查时间戳连续性。全命中时所有像素摘要必须一致，修改时只允许目标镜发生变化。另检查每镜有画面变化。普通 CI 只运行短样本和判定逻辑，不设机器相关的性能门槛。
- Windows 使用 PowerShell CIM，Linux/macOS 使用 `ps`。采样器在每次返回后等待 200 ms 再查询，只汇总本次 Node 进程树，排除采样器。`peakRssBytes.total` 是每次同时观测到的驻留内存总和的最大值。各类别峰值可能来自不同时刻，不能相加。共享页可能重复计数，短命进程或瞬时尖峰也可能漏采，不含独立显存。没有进程查询权限时基准报错，正常出片无须启用采样器。

### 调度与确定性

- `render_master` 和 JS `renderMaster` 接受整数 `maxWorkers`，CLI 示例为 `render --maxWorkers 2`。实际并发取未命中分镜数、可用物理核、用户上限（默认 8）与内存估算上限的最小值。可用内存以调度时 `process.availableMemory()` 为准，旧版 Node 回退到 `os.freemem()`。预留 512 MiB，每个 Worker 预算 256 MiB 加 80 张 RGBA 帧的等效字节数，约为 720p 537 MiB、1080p 889 MiB、4K 2787 MiB。依据本机浏览器和编码器样本保守估算，有任务时至少运行 1 个，全部命中时为 0。结果的 `workerPlan` 提供实际预算，无法保证极低内存或多个导出进程同时运行时不超限。
- 原 CDP 软件渲染在 720p30 下切换 1、2 个 Worker 时，时序图入场第 164–167 帧（从 0 开始）出现 4–42 个 JPEG 解码像素差异，最大通道差 2。默认 CDP 软件路径改用 CPU 合成器，保留 `CLICKMOTION_GPU=1` 和 `seek` 原路径。四次冷渲染按 1、2、2、1 个 Worker 运行，每次 189 张 JPEG 的有序摘要一致。CDP 配置纳入缓存指纹。

- 4K 单镜重渲染曾观测到 FFmpeg 峰值 3360 MiB。当只剩一个未命中分镜时，以往会把全部物理核交给它。现限制 3840×2160 及以上像素量的编码最多使用 4 个线程，每路滤镜最多 2 个线程。此限制不改变取帧窗口和缓存边界。

### Windows 实测

本机 i7-13700H，14 个物理核，15.63 GiB 内存，Node 26.13.1、FFmpeg N-118316、软件 H.264。每行一次独立的 6.3 秒短片，30 fps 共 189 帧、60 fps 共 378 帧。表中为启用 CPU 合成与内存调度后、进一步限制 FFmpeg 线程前的对照。三轮时间单位为秒，吞吐、取帧均值与 P95、进程树内存均取冷渲染。除特别注明外均关闭颗粒。

| 输出 | 驱动与取帧 | 请求 / 实际 Worker | 冷 / 全命中 / 改标题（s） | 冷 fps | 取帧均值 / P95（ms） | 总计 / 浏览器 / FFmpeg 峰值（MiB） |
|---|---|---|---|---:|---|---|
| 720p30 | CDP JPEG | 2 / 2 | 3.56 / 0.59 / 1.32 | 53.08 | 19.10 / 42.99 | 991 / 604 / 208 |
| 1080p60 | CDP JPEG | 2 / 2 | 11.10 / 0.59 / 2.49 | 34.06 | 41.37 / 101.43 | 1384 / 736 / 524 |
| 720p30 | CDP JPEG | 1 / 1 | 5.40 / 0.60 / 1.40 | 35.01 | 17.90 / 37.75 | 727 / 329 / 237 |
| 720p30 | seek JPEG | 2 / 2 | 20.30 / 0.63 / 3.42 | 9.31 | 181.24 / 645.40 | 1111 / 803 / 200 |
| 720p30 | CDP PNG | 2 / 2 | 6.33 / 0.72 / 3.78 | 29.85 | 44.52 / 120.33 | 854 / 542 / 161 |
| 720p30 | seek PNG | 1 / 1 | 27.48 / 0.62 / 4.71 | 6.88 | 129.89 / 315.76 | 922 / 657 / 190 |
| 720p30 | CDP JPEG 颗粒 0.025 | 2 / 2 | 5.09 / 0.63 / 1.60 | 37.16 | 26.36 / 52.41 | 1285 / 761 / 355 |
| 4K30 | CDP JPEG | 1 / 1 | 32.58 / 0.60 / 4.00 | 5.80 | 131.96 / 296.48 | 2321 / 757 / 1468 |
| 4K30 | CDP JPEG | 2 / 1 | 33.31 / 0.61 / 3.91 | 5.67 | 137.47 / 326.77 | 2363 / 756 / 1580 |
| 4K60 | CDP JPEG | 2 / 1 | 60.74 / 0.80 / 6.77 | 6.22 | 135.99 / 346.20 | 3038 / 759 / 2299 |

十组共 30 次导出，音视频时长差均为 0 ms。全命中导出逐帧保持一致，改标题仅重做 1/7 镜。短片的增量节省因启动与音频固定成本波动较大，720p30 双 Worker 的 CDP JPEG 节省 62.96%，未达到 80% 目标。三组 4K 短片节省 87.72%–88.85%。

改动前同机 CDP JPEG 的 720p30 双 Worker 冷渲染为 10.91 秒，1080p60 双 Worker 为 37.75 秒，4K30 单 Worker 为 95.68 秒。改动前 4K30 和 4K60 双 Worker 为 68.39、132.02 秒，总峰值分别为 3132、3962 MiB。表中 4K 两次请求双 Worker 均因可用内存只启动一个，不能用这两行推断优化后双 Worker 的吞吐。测试只覆盖合成视频和本机字体环境，无法证明物理屏幕采集、不同显卡或硬件编码的性能与一致性。

### 4K30 长片与增量导出

限线程后执行上面的 10 轮命令。70 个分镜共 63 秒，1,890 帧，导出 3840×2160。首次调度时可用约 4.48 GiB，请求上限 2，实际 1 个 Worker，4 个编码线程。冷渲染取帧均值 140.73 ms、P95 335.71 ms，管道写入均值 0.13 ms、P95 0.36 ms。共传输 213,371,380 字节 JPEG，成片为 11,492,394 字节。七个原语各自的编码前有序摘要均在十轮间一致。

| 阶段 | 耗时（s） | 节省 | 命中 / 重渲 | 实取帧 | 总计 / 浏览器 / FFmpeg 峰值（MiB） |
|---|---:|---:|---:|---:|---|
| 冷渲染 | 350.46 | — | 0 / 70 | 1890 | 1903 / 792 / 1070 |
| 全命中 | 4.03 | 98.85% | 70 / 0 | 0 | 291 / 0 / 66 |
| 修改第 36 镜标题 | 7.58 | 97.84% | 69 / 1 | 27 | 1226 / 415 / 662 |

三次成片的音视频均为 63 秒，解码帧时间戳连续。冷渲染和全命中逐帧一致，编辑后仅帧号 945–971 发生变化。冷渲染 860 次采样，实际吞吐 5.39 fps，仍低于实时。样本重复七种固定分镜，未覆盖 4K 动态录屏素材、真实配音、多分钟连续单镜及持续 4K60 导出。

本地生产构建、111 个 JavaScript/ESM 文件静态检查、107 项串行测试全部通过。新增测试包括两次独立低帧率七原语导出，检查不同 Worker 上限下的冷渲染、全命中与增量成片。低帧率样本为 6.3 秒、5 fps，视频向上取整为 32 帧，音视频相差 100 ms，符合一帧以内的容差。

## 2026-12-15 分镜色彩范围修复

七原语预检时，本机 FFmpeg N-118316 将 JPEG 取帧的 H.264 输出标为 `yuvj420p / pc / bt470bg`，单独指定 `-pix_fmt yuv420p` 仍保留全范围。PNG 与 JPEG 分镜流复制拼接时可能出现亮度跳变。编码前现将两种输入统一转换到有限范围 BT.709 矩阵，显式设置输出标记，编码配置文件也纳入分镜缓存指纹。首次运行将重建旧缓存，之后恢复增量复用。

`tests/v3-segment-cache.test.mjs` 混用 PNG 与 JPEG 取帧，逐个检查缓存片段的像素格式、范围、矩阵，并解码首帧检查暗色背景亮度，避免只改标签而未转换像素。测试使用软件 H.264，硬件编码器共用相同参数，需按设备分别验收。

## V3 编排技能

[主指南](../../skills/clickmotion-v3/SKILL.md) 按任务选择六个工具，涵盖证据、五段论证、几何检查与导出排错。[七原语示例](../../skills/clickmotion-v3/references/primitives.md) 包含 ELK、共享节点到代码词元的桥接、基准图和时序泳道。[配音与音频](../../skills/clickmotion-v3/references/voice-and-audio.md) 覆盖百炼、自部署 Qwen、通用接口、整段录音、词级对齐及母带设置。

- `node scripts/install-skills.mjs --dry-run --targets agents` 可预览安装计划。默认安装包含 `clickmotion-v3`、`clickmotion-v2` 与 `clickcapture-shotlist`。保留现有安装元数据格式。
- 静态检查要求主指南少于 250 行、两个参考文件存在且可从主指南访问。运行 `node --test --test-concurrency=1 tests/v2-skills-installer.test.mjs tests/v3-skill-examples.test.mjs` 可验证安装和示例。
- 回归用临时目录安装，读取已安装指南中的 JSON，依次调用全部六个工具，生成七镜时间轴、几何报告、联系表和 720p 低帧率预览，核对实际视频帧数和 AAC 音轨。录制位使用本地示例网页生成的 .cvcap，配音使用离线测试音，示意图中的数值仅供演示。未改动用户本机技能目录。

## 暗色背景颗粒和光晕

在 `compose_scenes` 传入 `filmGrain: 0.025`，或执行 `node apps/motion-engine/src/cli.mjs compose --workspaceDir .clickmotion-workspace --filmGrain 0.025`。数值为不透明度，范围 0–0.03，建议 0.02–0.03。省略或设为 0 时关闭两种效果，保留旧时间轴画面。

- 舞台按需生成一张固定种子的 128×128 灰度纹理，解码完成后供本次挂载的分镜共享。纹理和径向光晕绘制在原语背景上，位于文字、图形、共享元素及字幕下方。浅色主题和 `cvcap-stage` 跳过效果。
- 纹理偏移由分镜内帧号决定，光晕位置由分镜内毫秒数决定。缓存只在当前镜或参与入场转场的上一镜使用颗粒时记录强度。
- Windows 单个 CDP Worker、1280×720、60 fps 时间轴、静止的 Motion 标题、JPEG 质量 95。按关闭、开启 0.025、开启 0.025、关闭的顺序，各预热 6 帧再测 30 帧。关闭时两组平均 17.53、17.10 ms/帧，每帧 29,931 字节。开启时平均 31.17、30.88 ms/帧，每帧 75,390 和 75,278 字节。此前逐帧重绘整个背景的实现约为 92 ms/帧。当前分层移动纹理已降低开销，仍会增加取帧成本。这只是静态标题的取帧样本，未计入视频编码和 4K 长片开销。
- 运行 `node --test --test-concurrency=1 tests/v3-film-grain.test.mjs tests/v3-shared-elements.test.mjs`。320×180 的真实 Chromium 截图验证了暗色 HTML 与 SVG 背景的像素变化、回跳一致性、实色文字及浅色和采集分镜不变。720p CDP 检查开启颗粒后完整时间轴和转场切片仍逐字节一致。

## 跨镜共享元素 FLIP

此次回归还复现了 Chromium 拒绝系统随机分配的本机 1719、1720 端口，报错为 `ERR_UNSAFE_PORT`。舞台服务改为只在 127.0.0.1 的 49152–65535 范围直接绑定，遇到端口占用或系统保留时最多尝试 16 次。

在相邻分镜中使用相同的 `sharedId` 即可桥接。每镜内标识须唯一，允许一次连接多对。连续画布使用 `props.nodes[].sharedId`，标题或数值对比使用 `props.sharedId`，代码使用 `props.sharedTokens` 将完整词元映射到共享标识。例子中，上一镜画布的节点在下一镜移向代码中的函数名。

~~~json
[
  { "id": "graph", "primitive": "continuous-canvas", "durationMs": 2800,
    "props": { "nodes": [{ "id": "worker", "label": "encode", "sharedId": "encoder" }] } },
  { "id": "code", "primitive": "code-magic-move", "durationMs": 3000,
    "carryOver": { "fromSegmentId": "graph", "mechanism": "token-morph", "anchor": "encode", "transitionMs": 480 },
    "props": { "code": "const bytes = encode(frame);", "sharedTokens": { "encode": "encoder" } } }
]
~~~

- `carryOver.transitionMs` 默认 360 ms，上限为当前分镜时长。设为 0 或使用 `hard-contrast-cut` 可直接切换。未配对时沿用原有整镜转场。重复标识、被代码窗口裁切的标识符、延迟出现的入镜节点不参与配对。
- 每次 seek 清除旧桥接，等待字体就绪后测量上一镜终态和当前镜实时姿态。独立前景层对位置、尺寸、透明度插值，背景只做虚化淡入淡出，避免缩放时浏览器复用不同精度的栅格。字幕保持在最上层。几何门禁按真实窗口中点检查共享元素，并忽略隐藏的原件。
- 分段导出与缓存规划使用同一转场时长。上一镜的节点、代码、媒体及调色板变动会使有转场的下一段重新渲染，硬切隔断该依赖。
- 画布节点与代码或标题互转时只移动主标签，圆环留在原镜头背景。内容相同的文字在中点切换字形，每帧只绘制一个前景副本，避免将标识符拉伸到整个圆环大小并重叠显示。几何检查允许标签进入自己的圆环，仍检测不同共享元素的交叉。用 6 秒 720p、30 fps 的 CDP 样片检查了 3.2、3.4、3.6 秒的过渡帧，FFprobe 确认视频共 180 帧，音视频均为 6 秒。
- 运行 `node --test --test-concurrency=1 tests/v3-shared-elements.test.mjs`。720p Chromium 验证了中点标签像素、前后原位没有重影、倒序回跳 PNG 一致、两条路径交叉时的几何错误。CDP 验证了 Shiki 词元到标题的完整时间轴和双镜切片 PNG 一致。验证范围为同机渲染。

## 语音提供商

`voice_and_captions` 和 `clickmotion voice` 共用注册表。省略 `provider` 时仍使用离线测试音 `synthetic`。显式选择的服务失败时会报错，不会换成测试音或改用其他云服务。每个有台词的分镜发起一次合成请求，发送前移除强调、停顿标记和动画锚点。工作台无需安装语音模型。

| provider | 服务与默认配置 | 环境变量前缀 |
|---|---|---|
| `bailian`（别名 `dashscope`） | 百炼，默认 `qwen-audio-3.0-tts-flash` + `longanfengyue`。可选 `qwen-audio-3.1-tts-flash` + `longanhuan_v3.1` 或 `qwen3-tts-flash` + `Cherry` | `CLICKMOTION_DASHSCOPE`，也读取 `DASHSCOPE_API_KEY` |
| `qwen-audio-local` | 自建的原生 DashScope 兼容服务，默认 `http://127.0.0.1:8000/api/v1`，模型和音色同百炼 | `CLICKMOTION_QWEN_AUDIO` |
| `qwen3-tts-local`（别名 `qwen3-tts`） | vLLM-Omni 等，默认 `http://127.0.0.1:8091/v1`，模型 `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice`，音色 `vivian` | `CLICKMOTION_QWEN` |
| `openai-compatible` | 通用 `/audio/speech`，默认 `https://api.openai.com/v1`，模型 `gpt-4o-mini-tts`，音色 `alloy` | `CLICKMOTION_TTS`，仅官方地址可回退到 `OPENAI_API_KEY` |
| `kokoro-local` | 已部署的 Kokoro-FastAPI-zh，默认 `http://127.0.0.1:8880/v1`，模型别名 `kokoro`，音色 `zf_094`。中英混读由服务端处理 | `CLICKMOTION_KOKORO` |
| `fish-audio` | 默认 `s3-pro`，需要用 `voice` 指定参考音色 ID。返回清理后文本的 UTF-8 字节数及已知模型的费用估算，实际费用以账单为准 | `CLICKMOTION_FISH`，也读取 `FISH_AUDIO_API_KEY` |
| `minimax` | 默认国际站 `https://api.minimax.io/v1`，模型 `speech-2.8-turbo`，非流式十六进制音频 | `CLICKMOTION_MINIMAX`，也读取 `MINIMAX_API_KEY` |
| `edge-tts` / `synthetic` | 原有 Python Edge TTS 或纯 JS 合成测试音 | Edge 可用 `PYTHON_BIN` |

### 选择服务

在启动 CLI 或 MCP 服务的进程环境中配置地址和密钥。将表中的前缀与 `_BASE_URL`、`_API_KEY`、`_MODEL`、`_VOICE` 或 `_TIMEOUT_MS` 拼接。命令行和 MCP 的 `model`、`voice`、`speed`、`language`、`instructions`、`responseFormat`、`timeoutMs` 参数可覆盖相应默认设置。不要把密钥写入命令参数、脚本或工作区文件。服务使用独立配置，本地默认不发送鉴权头。底层 Node 函数保留原有 `baseUrl` 与 `apiKey` 参数。

以下 PowerShell 示例分别运行，工作目录应已包含 `script.json`。百炼需提前在进程中设置对应地域密钥。默认北京公共地址为 `https://dashscope.aliyuncs.com/api/v1`。使用业务空间专属地址时，请替换示例中的空间 ID 和地域。控制台给出的 `/compatible-mode/v1` 也可以直接使用。`bailian` 和 `dashscope` 会将这个根路径转换为同一主机的 `/api/v1`，保留地域、工作空间和查询参数。其他提供商的地址保持原样。

```powershell
$env:CLICKMOTION_DASHSCOPE_BASE_URL = "https://<workspace-id>.cn-beijing.maas.aliyuncs.com/api/v1"
node apps/motion-engine/src/cli.mjs voice --workspaceDir ./demo --provider bailian --language Chinese --speed 1.1

$env:CLICKMOTION_QWEN_BASE_URL = "http://127.0.0.1:8091/v1"
node apps/motion-engine/src/cli.mjs voice --workspaceDir ./demo --provider qwen3-tts-local --voice vivian --language Auto --instructions "自然地讲解"

$env:CLICKMOTION_TTS_BASE_URL = "http://127.0.0.1:8000/v1"
node apps/motion-engine/src/cli.mjs voice --workspaceDir ./demo --provider openai-compatible --model my-tts --voice reader --responseFormat wav
```

- 本地部署按服务协议选择入口。原生 Qwen-Audio 用 `/services/audio/tts/SpeechSynthesizer`，支持 `input.rate`、`language_hints` 和 `instruction`。Qwen3-TTS Flash 走 `/services/aigc/multimodal-generation/generation`，使用 `language_type`，语速由 FFmpeg 调整。支持同源或阿里云签名音频下载，也支持内联 Base64。下载时不转发密钥。
- 自建服务若提供 OpenAI 兼容的二进制接口，可用通用入口指定实际模型名和音色。地址支持主机、带路径前缀的 API 根地址以及完整的 `/audio/speech` 路径。支持 WAV、MP3、FLAC、Opus、AAC 和 24 kHz 单声道 16 位小端裸 PCM。Qwen3 本地入口额外发送 `language`。部署方负责加载模型和提供 HTTP 服务。
- 每段最多读取 64 MiB 响应。超时和主动取消均生效。音频验证通过后统一转换为单声道 48 kHz WAV，全部分镜合成和对齐成功后才替换原音轨。清单记录模型、音色和实际时长。字幕、SRT 和动画锚点沿用既有时间线。

### 语音验证

`node --test tests/v3-tts-providers.test.mjs` 使用本地 HTTP 夹具和真实 FFmpeg 验证请求格式、配置隔离、下载、音频转换、CLI/MCP、字幕及异常中止。CI 不调用真实计费服务。

`node scripts/check-voice.mjs` 默认只生成合成测试音。显式传入 `--live --provider <id>` 后，调用所选服务一次，可能产生费用。脚本使用固定中英短句，检查 WAV、字幕和 API 动画锚点，产物与 `report.json` 放在独立的 `.tmp/voice-check-*/` 目录。耗时覆盖配音、转码、对齐和字幕写入，排除事后验证。验收脚本要求 RMS 高于 −60 dBFS，满幅样本占比低于 0.1%。这两项用于筛查静音和严重削波，不能代替听感评价。

```powershell
node scripts/check-voice.mjs --live --provider bailian
node scripts/check-voice.mjs --live --provider qwen-audio-local --aligner estimated
node scripts/check-voice.mjs --live --provider qwen3-tts-local
node scripts/check-voice.mjs --live --provider openai-compatible
```

#### 2026-12-15 北京业务空间实测

使用控制台的兼容根地址，通过两种原生接口分别请求同一句台词。两份音频均通过签名下载、48 kHz 单声道 PCM16 转换、两条 SRT 字幕回读和锚点检查。每次响应的 `usage.characters` 均为 40，清单按分镜汇总服务报告的字符数，不据此推算价格。下表为 Windows 单次结果。

| 非流式模型 / 音色 | 耗时 | 音频时长 | 峰值 / RMS（dBFS） | 满幅样本 | API 锚点（能量估算） |
|---|---:|---:|---:|---:|---:|
| qwen-audio-3.0-tts-flash / longanfengyue | 1268 ms | 4320 ms | −4.32 / −20.46 | 0 | 3094 ms |
| qwen3-tts-flash / Cherry | 1835 ms | 4160 ms | −6.86 / −22.43 | 0 | 3030 ms |

真实 Qwen Audio 3.0 的已完成文件也可能带有流式 WAV 占位长度。原版 FFmpeg 严格解码遇到该头会报损坏。现仅在完整响应中匹配 24 kHz 单声道 PCM16 头和特定占位值，按实际字节数回填 RIFF 和 data 长度。拒绝空载荷和半个采样，普通 WAV 仍走严格解码。仅凭占位长度无法判断是否丢失了整数个末尾采样。自部署 Qwen、通用网关和本地模型仍需各自环境实测。

### 百炼原生词级时间戳

选择 `aligner: "provider"` 时，百炼和自部署的 `qwen-audio-local` 需要支持原生 SpeechSynthesizer 的 SSE 和 `word_timestamp_enabled`。每个分镜只发一次合成请求。音频按事件顺序拼接，按句子索引保留最后一份非空词表。必须收到 `finish_reason: "stop"`。末尾附带的临时下载地址不再使用，字符量只统计完成事件。

```powershell
node scripts/check-voice.mjs --live --provider bailian --aligner provider
node apps/motion-engine/src/cli.mjs voice --workspaceDir ./demo --provider bailian --aligner provider
```

- 时间戳按整段音频的毫秒数解释。检查词序、重叠、时长和去掉标点后的台词一致性，恢复原稿的词界、强调与标点。模型把数字改写成汉字等导致文本不匹配时会报错。显式请求原生时间戳时不会重新计费重试或悄悄切到估算。
- 舞台按左闭右开区间显示字幕和高亮词。两个词首尾相接时，共用边界帧只激活后一个词。分镜缓存也排除恰好在该镜开始时结束的字幕。
- 录音切段、Qwen3-TTS Flash、多数通用语音接口无法使用此模式。默认 `auto` 仍走原有的本地对齐或估算。显式指定本地模型时，配音前先检查路径是否存在。百炼返回 `Arrearage` 时提示检查账户计费状态，不回显服务端错误正文。
- 2026-12-15 在北京工作空间取得一份 4320 ms 的 Qwen Audio 3.0 SSE 原始音频和逐字时间。用这些数据在本地重建事件流，经过 MCP、FFmpeg 和字幕导出后，48 kHz WAV 与同句非流式实测文件的 SHA-256 相同。19 个词元恢复为 10 个脚本词，两条字幕为 80–2080 ms 和 2080–4080 ms。强调词 API 占 2720–3200 ms。相同音频的能量估算锚点为 3094 ms，原生锚点早 374 ms。这个差值仅反映两种方法在该样本上的区别。
- 追加多句云端请求时遇到 `HTTP 400 / Arrearage`，随即停止调用。完整客户端用本地重建流验收，尚待恢复计费后验证线上多句、不同语速和长文。自动化测试覆盖跨网络分块的汉字、重复词表、跨句与跨镜锚点、截断、超时及错误保护。

## 本地词级对齐

`voice_and_captions` 的 `aligner` 同时适用于 `tts` 和 `split-take`。已有整段口播词表 `transcriptWords` 时优先校验并使用该词表。可选 Python 环境与模型由用户单独部署，通过 `PYTHON_BIN` 指定解释器。默认 Windows 用 `python`，其他平台用 `python3`。

| aligner | 运行条件和实际行为 |
|---|---|
| `auto`（默认） | 优先尝试已配置的 Paraformer，然后尝试已配置的 WhisperX。没有可用结果时保留原有估算。取消操作直接终止。 |
| `paraformer` | Python 环境需有 NumPy、sherpa-onnx。将 `CLICKMOTION_PARAFORMER_MODEL` 指向支持时间戳的中英 ONNX 模型，同目录需有 `tokens.txt`。把识别时间戳匹配回已知台词。模型仅返回词首时间时，词尾取下一词起点，最后一词取音频结尾。 |
| `whisperx` | Python 环境需有 NumPy、WhisperX。将 `CLICKMOTION_WHISPERX_MODEL` 指向完整的本地 CTC 模型目录。按已知台词执行强制对齐。默认有汉字用 `zh`，否则用 `en`，可用 `CLICKMOTION_ALIGN_LANGUAGE` 指定语言代码。 |
| `estimated` | 跳过外部模型，按语音能量或音频时长估算。 |

显式指定模型时，模型缺失、时间戳不合法或识别文本与台词不匹配会报错。自动模式通过 `alignmentFallbacks` 记录未成功的引擎，MCP 的 `alignments` 和清单中各段的 `alignment` 标识实际使用的方式。对齐失败不会重新请求配音服务。

引擎通过标准输入接收去标记台词和 16 kHz 单声道 PCM。词时间统一为毫秒，检查时序、重叠和音频边界。匹配时忽略标点与大小写，输出保留脚本中的拼写、强调和标点。模型词元跨越脚本词界时，按字符数内插边界。整段口播先选择重录，再核对台词。短录音末段长度按实际素材截止时间计算。

```powershell
$env:CLICKMOTION_PARAFORMER_MODEL = "D:/models/paraformer-zh-en-timestamp/model.int8.onnx"
node apps/motion-engine/src/cli.mjs voice --workspaceDir ./demo --provider qwen3-tts-local --aligner paraformer

$env:CLICKMOTION_WHISPERX_MODEL = "D:/models/whisperx-ctc-zh"
node apps/motion-engine/src/cli.mjs voice --workspaceDir ./demo --mode split-take --audioPath ./take.wav --aligner whisperx
node --test tests/v3-forced-alignment.test.mjs
```

本机静态检查和全量 95 项测试通过。5 项专项测试覆盖两类时间戳、无效输入、取消和回退、跨分镜绝对时间、重录匹配及短片段边界。测试通过真实 Python 进程和 FFmpeg，使用轻量模块模拟推理输出。当前按分镜启动对齐进程，单次限时 120 秒。模型加载耗时、长音频资源占用和真实中英文混读精度尚待测量。

## 导出驱动

`render_master` 的整片和分镜导出共用 `FrameDriver`。用环境变量 `CLICKMOTION_FRAME_DRIVER` 选择驱动。直接调用 `renderMaster` 时也可传入 `frameDriver`，该参数优先。审片截图和几何检查保留原来的任意时间跳转路径。MCP 仍提供 6 个工具，舞台仍支持 7 个原语。

| 设置 | 行为 |
|---|---|
| `auto`（默认） | 优先用 CDP。Shell 无法启动、无法建立 CDP 会话、合成超时或缺少截图时，重新以 `seek` 规划并导出整片。 |
| `cdp` | 强制使用 Playwright 配套的 Chrome Headless Shell，驱动失败直接报错，适合排查与验收。 |
| `seek` | 沿用 Playwright 截图，仍可用 `CLICKVIDEO_CHROMIUM_PATH` 或 `CHROMIUM_PATH` 指定浏览器。 |

导出结果的 `frameDriver` 表示实际使用的驱动，自动回退时附带 `frameDriverFallback`。取消任务和舞台内容错误直接上报。硬件编码失败仍由原有逻辑切换至 libx264。驱动、驱动实现及浏览器启动配置参与分镜缓存哈希，切换驱动时首次导出需要重新生成对应分镜。

### 帧时钟与并发

- 每个工作进程按全局帧号计算 `frame * 1000 / fps`。舞台沿用整毫秒 `seek`，与字幕、CVCap 和分镜边界一致。合成器使用保留小数的全局时间和 `1000 / fps` 间隔。取帧前等待当前画面所需的字体加载。
- 初始化最多用 4 次 `HeadlessExperimental.beginFrame` 检查合成器是否返回像素。输出时钟固定从第 5 个间隔开始，预热画面不送入 FFmpeg。每次合成最多等待 15 秒。默认输出 JPEG 质量 95，`renderQuality: 'lossless'` 使用 PNG 传给编码器，最终视频仍为 H.264。
- 在本机 Windows 下，同一个 Headless Shell 进程并行运行三个受控页面时出现过空截图。CDP 每个并发任务独占一个 Shell，依次复用页面处理后续分镜。并发上限仍取未命中分镜数、物理核数、8 三者中的最小值。与 `seek` 的多页共享浏览器相比，独立进程增加了启动和内存开销。

## 验证

- Windows 上以 Chrome Headless Shell 159.0.8154.6 两次独立渲染 1280×720 的 1 秒文字动画。按 60 fps 取帧，60 张 PNG 的 SHA-256 按顺序逐帧一致。测试同时检查动画前段变化和结尾静止，防止整段重复同一帧通过检查。
- 三个 915 ms 分镜按 8 fps 分别输出 8、7、7 帧。自动模式首轮确认使用 CDP，修改第二段后仅重做该段。切换 `seek` 后三个分镜都重新生成，切回 `cdp` 仍命中原缓存。探测合成结果的 H.264、AAC、总帧数及音画时长差。
- 在关闭分镜缓存的真实导出中，第三帧模拟 CDP 合成失败。`auto` 使用 `seek` 从头生成 22 帧，目录中只有最终的 `master.mp4`。两组驱动与缓存测试共 6 项通过，本机生产构建、静态检查及全量 80 项测试通过。
- 此次验证覆盖同机重复渲染和短片导出。更长的 4K 样本见本文开头的七原语基准。跨机器、不同字体与显卡驱动的一致性仍需单独验证。

## 复现

以下命令在仓库根目录运行。完整 Chromium 安装也供原有截图和审片流程使用。测试需要 FFmpeg 和 FFprobe。

```powershell
npm ci --prefix packages/cvcap
npm ci --prefix apps/motion-engine
npx --prefix apps/motion-engine playwright install chromium
node --test --test-concurrency=1 tests/v3-frame-driver.test.mjs tests/v3-segment-cache.test.mjs
```
