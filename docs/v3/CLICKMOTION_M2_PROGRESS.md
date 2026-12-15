# ClickMotion M2-2 开发与验证记录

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

以下 PowerShell 示例分别运行，工作目录应已包含 `script.json`。百炼需提前在进程中设置对应地域密钥。默认北京公共地址为 `https://dashscope.aliyuncs.com/api/v1`。使用业务空间专属地址时，请替换示例中的空间 ID 和地域。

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

`node --test tests/v3-tts-providers.test.mjs` 运行 10 项测试。使用本地 HTTP 夹具和真实 FFmpeg 验证请求格式、配置隔离、下载、音频转换、CLI/MCP、字幕及异常中止。Windows 生产构建、静态检查和全量 90 项测试通过。没有访问真实计费服务、下载模型或验收音质。词级对齐验证见下节。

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
- 此次验证覆盖同机重复渲染和短片导出。跨机器、不同字体与显卡驱动的一致性，4K 长片的速度与峰值内存仍待测量。

## 复现

以下命令在仓库根目录运行。完整 Chromium 安装也供原有截图和审片流程使用。测试需要 FFmpeg 和 FFprobe。

```powershell
npm ci --prefix packages/cvcap
npm ci --prefix apps/motion-engine
npx --prefix apps/motion-engine playwright install chromium
node --test --test-concurrency=1 tests/v3-frame-driver.test.mjs tests/v3-segment-cache.test.mjs
```
