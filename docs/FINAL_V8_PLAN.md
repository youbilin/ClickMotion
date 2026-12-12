# ClickVideo V8：统一实施方案与完成度审计

**首轮已实现 Q1、D1–D3。** G7 按当前构建核对 16 项实测证据。新建工程可分别确认片长、方向、内容和风格。尚待完成的项目按 Q2–Q5、D4–D8、E1–E2 列在下文。

审计日期：2026-12-13。范围：`0985da9` 加本地工作区，合并 V2 至 V7 的目标及根路线图遗留项。V8 是方案编号。保留应用版本和工程 Schema v4，G7 报告升级为 `clickvideo.qa.report/2`。本文是唯一维护进度的地方。操作见[制片指南](PRODUCTION.md)，接口见 [MCP 工具表](MCP.md)。

## 1. 各版交付与缺口

“已实现”表示能定位代码和相应回归；“待验收”表示缺少本次可核实的实机、样片或人工记录；“未实现”表示未找到目标行为的实现。未复测不等于功能不存在。下表最后一列关联下文任务编号。

| 来源 | 已实现及证据 | 未实现、受限或待验收 |
| --- | --- | --- |
| V2 工程与创作 | Schema v4 迁移、分轨编辑、输入回放、脱敏、浏览器录制、配音字幕、封面、Bridge 和人机接力。见[工程模型](../tests/schema-v4.test.js)、[四条创作流程](../tests/north-star.test.mjs)、[封面](../tests/engine-cover.test.mjs)。 | 浏览器微帧为稀疏采样，不保证 15 fps；选帧评分不等于表情识别。真实模型与在线服务待验收（Q3）；未见 SwiftUI 客户端（E1）。 |
| V3 渲染与分发 | Skia 与 Chromium 分段、并行渲染、编码器探测、转场与字幕、资源热更新、百炼适配、发布打包。见[双管线](../tests/render-dual-pipeline.test.mjs)、[云服务协议](../tests/bailian-fullstack.test.mjs)、[发布测试](../tests/release.test.mjs)。 | 帧数正确不证明达到速度目标。性能对照、真实账户、干净 Windows 安装与签名升级待验收（Q3、Q4）。 |
| V4 动效与风格 | Motion Kit、焦点转场、Score Engine、9 套风格、20 个场景、Skills 安装和 Bridge。见[场景契约](../tests/v4-m4-twenty-scenes.test.mjs)、[工具联调](../tests/v4-m5-skills-mcp-bridge.test.mjs)。 | 缺本次可复核的三风格成片审看与听评记录（Q5）。 |
| V5 故事与媒体 | 受众、术语与卡片化告警，插画、2.5D 视差、项目级按需 `.glb` 导入、Blender 调用入口和冷读抽帧。见[分阶段测试](../tests/v5-m1-to-m4.test.mjs)。 | 开场吸引力、章节提示和双画幅封面有 Skill 指引，不能视为强制交付。真机 Blender 合轨、双样片盲看待验收（Q5）。 |
| V6 制片与导演 | 立项、事实、脚本、分镜（含 `shot.design`）、样式帧与视觉蓝图（`clickvideo.lookdev/1`）、动态样片、构建、质检和发布共 G0–G8。已支持桌面与网页混编、逐镜评审、粗剪、返工、含地理/模型在内的素材来源及跨项目复用。见[规划](../tests/production-planner.test.mjs)、[制片回归](../tests/v6-production.test.mjs)、[素材清单](../packages/engine/project-assets.mjs)。 | G7 已支持引擎采样和外部补测，画布内文字等仍可能缺测；G8 检查评分与文件关联，不验证评审者身份。审批按整片失效；`desktop_flow` 进度不能跨进程恢复（Q1、D6）。 |
| V6 题材、地图与镜头 | 3 个[题材包](../packages/visual-skills/genres/)、静态禁用规则、轻量纯数学通用投影/多层绘景/按项目按需地理加载（零内置区域数据包）、按时间求值的 2D 镜头、标签避让，以及领域无关的 3D/2D 工艺原语。见[地图测试](../tests/v6-carto.test.mjs)、[工艺原语测试](../tests/craft-primitives.test.mjs)、[镜头测试](../tests/v6-camera.test.mjs)。 | 没有自动路线避让、景深、震动与镜头视差的全套实现。按项目按需建图的历史样片与双盲对照待验收（Q2）。 |
| V7 创意导演 | [需求规划](../packages/engine/production-planner.mjs)、[分镜草案](../packages/engine/storyboard-planner.mjs)、[实录绑定](../packages/engine/visual-plan.mjs)、[逐镜评审](../packages/engine/render/director-review.mjs) 可以复用。 | 本轮补齐 `creative/1` 分项确认、依赖失效和叙事预算。跨应用结果核验、隔离试片、按构建返工、客户端一致性与四类盲看尚未完成（D4–D8）。 |

## 2. P0：文档与回归基线

| 2026-12-13 验证 | 结果 |
| --- | --- |
| 整理前 `npm test` | 239 项，235 通过、2 失败、2 跳过。README 缺少实际模块入口；测试预期 62 个 MCP 工具，手册写 43 个，服务实际返回 73 个。 |
| 整理后 `npm test` | 38 个测试文件，237 通过、0 失败、2 跳过。补齐入口；[目录回归](../tests/core.test.js) 改为比较手册与 `tools/list` 的完整名称列表并检查重名，覆盖 18 个原有工具和 55 个扩展工具。 |
| `npm run check` | 通过。覆盖语法、清单、资源和必需文档等，不代表实机发版通过。 |
| 跳过范围 | [SenseVoice](../tests/engine-asr.test.mjs) 和 [MODNet](../tests/engine-cover.test.mjs) 的真实模型用例需 `CLICKVIDEO_TEST_MODELS=1`，未计入通过。 |

本轮还修正了旧指南的两处过时约束：[G3](../packages/engine/production-checks.mjs) 对全原生录制放宽景别要求，连续录屏免除强制运动与三秒节拍；[G6](../packages/engine/production.mjs) 支持有事件文件、可校验且已绑定的原生连续录屏。不接受用普通视频冒充操作证据。

### 2026-12-13 首轮交付记录

| 编号 | 已交付和验证 | 剩余限制 |
| --- | --- | --- |
| Q1 质检实测 | [测量与证据](../packages/engine/production-qa.mjs) 和 [G7 门禁](../packages/engine/production.mjs) 统一计算阈值。`audit_production` 给出抽样时间、场景、读数与来源。覆盖文字交叠、对比度、静止、异常音频、估值、错场景、缺项、旧构建和证据变动。 | 按镜头抽样。缺测须补测，已测失败须修复。旧报告重新检查。保留 G8 独立审读和最终 MP4 确认。 |
| D1 决策记录 | [决策逻辑](../packages/engine/creative.mjs) 支持候选、选择、撤销、依据、版本和依赖指纹。`update_creative_decision` 与 `gate_status` 共享记录。验证单独选短版、重试、旧版本冲突、重新读取和 G0 预检。 | 仅新工程显式启用，决策不自动批准关卡。 |
| D2 调研与提案 | [需求规划](../packages/engine/production-planner.mjs) 返回两种方向、依据、限制和素材缺口，区分明确要求、推断、待核实信息及操作状态。 | 来源由调用方提供。费用、适用范围和结果仍须核实。 |
| D3 叙事约束 | [分镜规划](../packages/engine/storyboard-planner.mjs) 与 G2、G3 共享节拍、事实、旁白、镜头和时长校验。验证 180 秒中主体仅占 20 秒时定位超限镜头与时间区间，修改内容保留风格并列出受影响段落。 | 时长依赖节拍标注，语义和真实画面由人工核对。 |
| P1.5 精密工艺与轻量化瘦身 | 彻底移除仓库内置区域地理包（`southwest-china`）、示例 `.glb` 和 1100+ 行硬编码业务 3D/2.5D 预设；打通项目级 `assets/geo/` 与 `assets/models/` 按需加载（零新增 MCP 工具），通用化 [地理裁剪工具](../scripts/geo/build-geo-pack.mjs) 与 [地图引擎](../packages/scene-runtime/kit/carto.js)。新增纯代码领域无关工艺原语 [craft-3d.js](../packages/scene-runtime/kit/craft-3d.js)、升级 [stage-3d.js](../packages/scene-runtime/kit/stage-3d.js)（柔光箱 IBL 与焦段取景）与 [surface.js](../packages/scene-runtime/kit/surface.js)（接触影/程序化底纹/倒角/工程引出线/刻度尺）。在 [门禁校验](../packages/engine/production-checks.mjs) 与 [制片引擎](../packages/engine/production.mjs) 中落地 G3 `shot.design` 与 G4 `clickvideo.lookdev/1` 蓝图强校验（纯录屏免填），并重构 Skills 四层精密设计提示词体系。 | 蓝图校验确保量化规格完整与表面反差，实际美术审美仍须结合 G4/G8 1080p 真人审看确认（Q5）。 |
| P1.6 电影级字幕与轻量化字体 | 在 [captions.js](../packages/core/captions.js) 与 [tts.mjs](../packages/engine/ai-router/tts.mjs) 中实现原稿标点回填（修复 Edge-TTS 丢标点乱断句）、语音真实停顿切句与横竖屏自适应单行优先排版；补齐离线 `Noto Sans/Serif SC` 多字重并新增 [fonts-library.mjs](../packages/engine/fonts-library.mjs) 打通 `~/.clickvideo/fonts/` 与项目 `assets/fonts/` 热加载（Chromium/Skia 同步注入）。重构 [stage.js](../packages/scene-runtime/stage.js)、[stage.css](../packages/scene-runtime/stage.css) 与 [overlay-skia.mjs](../packages/engine/render/overlay-skia.mjs) 双管线字幕：默认 `cinema-subtitle` 无框光学描边+明暗自适应+`syncMode: 'phrase-calm'` 彻底消除两字一卡人机感，可选单行连续流光 `smooth-sweep`，并更新 9 套风格默认字幕与 `set_caption_style`。见[字幕回归](../tests/subtitles-upgrade.test.mjs)。 | 本地系统字体随操作系统环境而异，跨机器 100% 锁定字形时可将目标 `.ttf/.otf/.woff2` 放入工程 `assets/fonts/`。 |

Windows、Node.js 26.13.1 下最终使用 `node --test --test-concurrency=1` 运行全部 39 个测试文件，共 247 项，245 通过、0 失败、2 项真实模型测试跳过。新增 [V8 回归](../tests/v8-production.test.mjs) 8 项。[制片回归](../tests/v6-production.test.mjs) 使用三个动态镜头和测试音频，16 项均由引擎实测通过，完成 MP4 渲染与发布状态验证。测试评分不能替代真人盲看。MCP 目录现有 75 个工具。`npm run check` 与 `git diff --check` 均通过。

并发回归曾分别出现配乐合成耗时 3416 ms（上限 3000 ms）、`terminal-replay` 倒拖后一个像素的绿色通道相差 1、DOM 并行渲染写入 `EOF`。三项均在串行运行测试文件时通过，用例内部仍启用并行渲染。未放宽断言，波动原因待查。

## 3. P1：制片质量与实机验收

以下任务尚未关闭。Q2 只约束相应题材，Q3–Q5 可按环境独立复验，不阻塞无关的创作流程。

| 编号 | 要交付什么 | 关闭条件 |
| --- | --- | --- |
| Q2 历史题材 | 保持核心仓库零内置区域地理数据，按具体视频工程按需构建地形、水系、档案来源、授权与字体清单；补足路线与标签避让及实片验收。 | 具体历史样片（如《四渡赤水》）的地形与历史水系按项目放入 `<projectDir>/assets/geo/` 并用 `document_project_asset` 登记来源，缺证据标为示意，不向主仓库堆积区域地理数据包。先检验连续镜头段，再审看整片并留存地理复核、逐秒总览和新旧盲评。 |
| Q3 音视频服务 | 补两个真实模型测试；分别核验 Edge 在线出音和百炼配音、生图、转写。 | 记录模型版本、运行环境、音频时长和字幕对齐；网络失败、缺账户、模拟服务与真实成功分列。不得把密钥或用户媒体入库。 |
| Q4 性能与安装 | 在固定硬件上比较相同素材与参数；在未装 Node、FFmpeg 的 Windows 10/11 上安装并走完录制、系统音、剪辑、配音、导出、签名升级和回滚。 | 旧目标：60 秒纯录屏或 Canvas 工程 1080p60 导出不超过 60 秒，DOM 混编相对同机旧基线提速 4–8 倍。记录原始耗时、帧数、字幕与脱敏对照；无基线不报倍数。按[发布指南](RELEASE.md)核对安装包、签名与校验和。 |
| Q5 真片与封面 | 确认工作区新增的表面组件已纳入可复现构建；复验三种风格的 1080p60 视频、接触表、转场条和频谱。另核验大众 2.5D、技术 3D 两类样片。 | 在干净检出上验证 GLB 倒拖、Blender 有无两种环境、音画同步；检查开场、章节、16:9 与 3:4 独立封面及小图可读性。记录盲看者能否复述机制与限制，不能用自动分数替代。 |

## 4. P2：创意导演实施顺序

以下为待开发项。后续沿用 D1–D3 的决策记录和现有审批流程。

| 编号 | 交付范围 | 必须通过的场景 |
| --- | --- | --- |
| D4 镜头与证据 | 记录镜头动机、前后衔接、声音提示和跨应用真实结果。 | 同一素材用于教程与介绍时有不同组织；声称操作成功却缺结果证据时，G3 不通过。 |
| D5 隔离试片 | 在独立路径生成可比较的风格变体，记录来源与摘要。 | 主时间线、G4/G5 与交付记录不变；允许保留风格退回内容，试片没有发布资格。 |
| D6 审片与返工 | 将带时间码的意见、重制或补录要求关联到镜头和当前构建。区分阻断、警告和待人工判断。 | 修改后旧报告不能批准新构建，原素材不被覆盖。先保证整片失效正确，再考虑按镜头缩小重审范围。 |
| D7 入口统一 | Engine 负责策略，MCP、CLI、Studio 和 Skills 读取同一状态。 | 各入口对同一工程给出相同阻塞原因与下一步；已启用但记录损坏或版本未知时停止，不静默降级。 |
| D8 端到端 | 四类选题同时做回归和独立盲看。 | 平台权益介绍不跑偏成数据库教程；桌面教程保留连续操作；源码解析可把源码作为主体；非软件科普不强求登录或录屏。观众能复述主体、收益和边界。 |

**上线与回退：** 先在独立工程创建并验证可恢复的检查点。旧 `legacy` 不自动迁移；`draft` 仍只跳过 G4/G5、带标记且不可发布；`strict` 不减少关卡。出现问题时关闭新建入口，保留已有决策记录，使用兼容版本或恢复副本。不得删除字段换取通过。

## 5. P3：单独排期

- **E1 平台与分发：** macOS SwiftUI 原生端、Firefox / Edge 独立构建和中英文帮助补齐，分别定义目标平台与验收环境。Chrome 商店上架须凭审核结果确认，打包或准备好商店文案不算上架。
- **E2 可选能力：** 表情识别、高频微帧、额外 2D 镜头效果等需先确认需求、采集限制与成本。没有实测依据时不承诺固定帧率或自动审美判断。

## 6. 如何更新

只更新本文，不再建并行版本目录。完成功能时把对应编号从未关闭表移入交付记录，附日期、代码或测试链接、运行结果、环境和剩余限制。维护接口时同步更新操作指南与对应测试。报告仅保留脱敏摘要或受控引用，不提交私有工程、录屏或凭据。
