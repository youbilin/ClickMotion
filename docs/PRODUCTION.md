# ClickVideo 制片门禁使用说明

本页描述已实现的接口。主要入口是 MCP。新建工程默认 `strict`、`product-demo`；已有无制片元数据的工程为 `legacy`，可继续渲染。升级前备份工作区，使用目录而非单个 JSON 文件。已初始化的工程不能原地切换模式或题材。

## 从立项到分镜

以下为 MCP 工具参数示例。工程路径按实际环境替换，示例中的发布者和网址仅示意数据格式。每次写入前用 `gate_status` 获取最新 `revision` 作为 `expectedRevision`；不要照抄示例版本号。

```json
{"projectPath":"D:/video/demo","genreId":"product-demo","mode":"strict","expectedRevision":0}
```

先调用 `init_production`，再依次调用 `submit_gate_artifact`。`plan_story_brief` 也可以提交 G0。历史题材选 `history-documentary`，例如 `subStyle: staff-map`，须指定 `sensitivity: historical-political`。科技解说选 `tech-explainer`。

```json
{"projectPath":"D:/video/demo","gate":"G0","artifact":{"topic":"Export a clip","audience":"general-public","durationTargetSec":12,"mustInclude":["export"],"keyQuestion":"How does encoding work?","visualMode":"illustration"}}
```

`machine-passed` 表示等待人工确认，不是审批通过。展示产物、取得明确同意后调用 `approve_gate`，驳回时加 `reject: true`。`machine-failed` 应先修复 `issues`，不得手动改状态文件。

```json
{"projectPath":"D:/video/demo","gate":"G0","expectedRevision":2,"confirmed":true,"note":"已核对主题、受众和片长"}
```

G1 提交事实与地名。高置信度至少需要两个不同发布者及不同来源网址。低置信度自动设为不可上屏。非产品题材或包含事件、数字、日期类型的事实需要人工审批。

```json
{"projectPath":"D:/video/demo","gate":"G1","artifact":{"facts":[{"id":"f.export","claim":"The export menu creates an MP4 file.","confidence":"medium","sources":[{"title":"Export guide","publisher":"Example","url":"https://example.test/manual"}]}],"gazetteer":{"places":[]}}}
```

G2 先调用 `set_script_blocks`，再用 `submit_gate_artifact` 提交空对象。中文稿按目标时长检查每秒 3.6 至 4.6 字。数字和已登记地名需关联事实。

```json
{"projectPath":"D:/video/demo","blocks":[{"id":"b1","text":"[cue:open] Open the export menu.","factRefs":["f.export"]},{"id":"b2","text":"[cue:choose] Choose MP4.","factRefs":["f.export"]},{"id":"b3","text":"[cue:result] Review the exported clip.","factRefs":["f.export"]}]}
```

```json
{"projectPath":"D:/video/demo","gate":"G2","artifact":{}}
```

G3 要用镜头或动作覆盖全部 cue。通常需有 establishing、medium、close 三种景别；全片仅含桌面步骤或原生连续录屏时免除三种景别要求。仍须填写景别，不可连续三镜相同。非连续录屏镜头须有镜头或主体运动，节拍间距不超过 3000 ms。时间相对于当前镜头，以毫秒计。建议每个镜头对应一个独立旁白块。

对于动画或 3D 镜头，可在分镜镜头中填写结构化 `design` 规格（写代码前先锁定量化视觉蓝图）：包含 `medium`（`three-js`、`canvas-2d`、`svg-dom`、`hybrid-2d3d`、`carto-2d`、`stage-25d`、`glb-3d`、`blender`）、`composition`（焦点坐标 `focalPoint: [0..1, 0..0.82]` 与至少 2 层 `depthLayers`）、`heroParts`（至少 3 项，覆盖主形体/二级结构/三级微细节）、`materials` 与可选 `lighting`。填写时由 G3 与 `plan_production` 同步校验。

产品和技术题材的 G0 必须指定 `keyQuestion` 与 `visualMode`。可先通过 `plan_story_brief` 的 `previewOnly: true` 检查缺项。`capture` 只允许采集镜头；`mixed` 还要有解释动画；两者都要求非空的 `captureGoals` 字符串数组。`illustration` 不填采集目标。提交 G3 前按来源采集网页步骤、桌面步骤或连续录屏，核对画面与录音隐私。每个实操镜头在普通分镜字段之外填写 `captureId`（`gate_status.captures` 的唯一 `sceneId`）和 `captureGoal`（与 G0 某一项完全相同），`durationMs` 取清单值，步骤含停留，连续录屏取时间线时长。所有目标都须覆盖。替换已绑定帧会使 G3 和后续审批失效。仅动画镜头在审批后调用 `add_code_scene` 或 `add_preset_scene`，例如 `props: {"shotId":"s1"}`。

```json
{"projectPath":"D:/video/demo","gate":"G3","artifact":{"shots":[
  {"id":"s1","blockId":"b1","shotSize":"establishing","durationMs":4000,"camera":[{"op":"pan","cue":"open","at":0},{"op":"hold","at":2400}]},
  {"id":"s2","blockId":"b2","shotSize":"medium","durationMs":4000,"camera":[{"op":"pushIn","cue":"choose","at":0},{"op":"hold","at":2200}]},
  {"id":"s3","blockId":"b3","shotSize":"close","durationMs":4000,"camera":[{"op":"pullOut","cue":"result","at":0},{"op":"hold","at":2500}]}
]}}
```

## 可选的创意决策

在新目录首次调用 `init_production` 或 `create_project` 时传入 `"creative":"creative/1"`。旧工程维持原策略。`gate_status` 返回 `creative.decisions`、各项的版本和依据，以及当前关卡的 `next.pending`（如有）。创意决策保存在 `production/gates.json` 中，确认选择不会批准关卡。

立项前可用 `plan_production` 的 `request` 模式，分别传用户原话、明确要求 `requirements`、推断 `interpretation` 和可选的 `research: [{claim,source}]`。对比 `directions` 中的两种方向，逐项查看 `unverified` 和素材缺口。所给来源还需核实。`stages` 分开记录调研、探索、录制与结果状态，规划本身不执行操作。已有工程使用 `projectPath` 模式。

每次调用 `update_creative_decision` 只改一项，带上最新工程 `expectedRevision` 和非空 `note`。`propose` 提交候选，`select` 指定 `selectedId`，也可同时提交候选。`withdraw` 撤销当前决定。选择和撤销均需用户明确同意后传入 `confirmed: true`。已选项需明确改选或撤销，不能用新提案覆盖。相同请求以当前版本重试不会增加版本，旧版本会被拒绝。

下例延续上文 12 秒工程。每行分别调用一次，版本号按实际状态替换。前两项在 G0 前选择，内容在 G2 前选择。

```jsonl
{"projectPath":"D:/video/demo","expectedRevision":1,"kind":"duration","action":"select","candidates":[{"id":"short","durationTargetSec":12}],"selectedId":"short","confirmed":true,"note":"用户选定短版"}
{"projectPath":"D:/video/demo","expectedRevision":2,"kind":"direction","action":"select","candidates":[{"id":"explain","topic":"Export a clip","audience":"general-public","keyQuestion":"How does encoding work?"}],"selectedId":"explain","confirmed":true,"note":"用户确认面向普通观众解释编码"}
{"projectPath":"D:/video/demo","expectedRevision":6,"kind":"content","action":"select","candidates":[{"id":"guide","beats":[{"id":"steps","blockIds":["b1","b2"],"factRefs":["f.export"],"minMs":7000,"maxMs":9000},{"id":"result","blockIds":["b3"],"factRefs":["f.export"],"minMs":3000,"maxMs":5000}]}],"selectedId":"guide","confirmed":true,"note":"先说明选择，再展示成片"}
```

- G0 预检和提交都核对片长、主题、受众、核心问题及方向中指定的 `outcome`、`visualMode`。可选 `style` 候选如 `{"id":"warm","subStyle":"warm-studio"}`，须属于当前题材且与 G0 一致。
- G2 检查每个旁白块唯一归入一个节拍且引用对应事实，节拍的事实均需覆盖。G3 在上文分镜的 s1、s2 补 `"beatId":"steps"`，s3 补 `"beatId":"result"`。每个块至少对应一镜，按节拍累加镜头时长并检查上下限，全片与目标相差最多 200 ms。超限时查看镜头 ID 与时间区间。人工复核内容是否真的符合标签。
- 更换或撤销片长、方向会使已选内容过期，需重新确认。修改风格、方向或片长从 G0 重新检查。只改内容从 G2 重新检查，保留风格。`creative.rewriteBlockIds` 累计列出受影响的旁白块。

## 采集、审片与返工

- 用 `plan_production` 只读规划。确认 G0 时保留 `workflow` 的动作、来源和结果，`captureGoals` 按结果顺序填写。G2 批准后用 `bindings` 绑定旁白块与实录，复核 `storyboard` 后再提交 G3。一个目标可连续使用多个不同的实录 ID。
- 桌面端用 `desktop_recording` 打开选择器，用户确认范围与音频后查询 `status`，用当前 `sessionId` 控制录制。`desktop_flow` 仅协调操作与观察，不代替操作方；进度在 MCP 重启后丢失。保留 `clips/` 和事件文件。纯网页流程可用 `auto_record_web_flow`。
- G0 机器检查通过后，纯采集且无摄像头的工程可用 `render_capture_preview`。连续原片须先本地复核隐私再设置 `privacyReviewed: true`。G3 批准并构建后用 `review_production_shot` 抽检，必要时回看原片。全片构建检查通过后 `render_rough_cut` 生成草稿。两种预览均不能替代 G5 或正式候选文件。
- `rework_production_shot` 对代码镜头比较新旧帧并保留检查点，实录则给出补采要求。用 `list_project_assets` 查引用与摘要，`document_project_asset` 记录来源与许可。跨工程通过 `search_project_assets` 和 `reuse_project_asset` 复用，先核实授权，文件更换后重新核实。

## 从样片到发布

| 阶段 | 提交内容与条件 |
| --- | --- |
| G4 | G3 通过后可用 `render_scene_keyframes`。将短边至少 1080 px 的 `establishing.png`、`medium.png`、`close.png` 放入 `production/styleframes/`。若分镜包含非纯录屏镜头（动画/3D/绘景），须随 `submit_gate_artifact` 提交 `clickvideo.lookdev/1` 视觉工程蓝图（落盘为 `production/lookdev.json`）并人工审看；纯录屏工程提交 `{}` 即可。 |
| G5 | 准备 `production/animatic.mp4`，短边 540 px，30 fps，含音轨，音视频及时长与分镜的允许误差为 200 ms。提交 `{}`，目标时长超过 90 秒时需人工审批。 |
| G6 | 提交 `{}`，检查分镜顺序与时长。录制步骤核对绑定 ID、状态与帧解码；代码或预设镜头核对分镜注入与预检指纹。支持已绑定的原生连续录屏（`video-clip` 且带 `eventsSrc`），要核验原片与事件文件；不能以任意视频替代实录。 |
| G7 | 在 G6 通过后执行 `audit_production`。核对采样与缺项，按下节说明将返回的 `report` 作为 `submit_gate_artifact` 的 `artifact` 提交。 |
| G8 | 提交 `qaHash`（G7 的 `artifactHash`）、独立审读人 `reviewer` 和 `scores` 十项评分，按顺序权重为 10、15、15、15、10、10、10、5、5、5。每项 6 至 10 分，加权总分至少 80。达标后 `canRender` 为真，但尚未发布。 |

使用 `render_video` 默认输出路径，或指定工程 `exports/` 直属目录下的新 MP4 文件名。用户审看并同意后，调用 `approve_gate`，在普通审批字段之外附带 `gate: G8` 和本次结果的 `production.renderHash` 作为 `renderHash`。仅最新匹配的候选文件可以发布，`gate_status.released` 标识具体文件。删除或替换该文件后再次查询会看到 G8 失效。

`draft` 工程仅跳过 G4、G5，渲染带 DRAFT 标记，不可发布。编码器 `preset: draft` 不改变制片策略。`force: true` 或 CLI `--force` 会记录 `production/audit.log` 并写入 UNREVIEWED 角标，不能用于审批。命令行用 `node packages/engine/cli.mjs gate-status <工程目录>` 查询，提交和审批使用 MCP。

## G4 视觉工程蓝图（`clickvideo.lookdev/1`）

为了避免模糊提示词直接产出粗糙的 2D/3D 场景，`strict` 模式下凡分镜含自绘动画或 3D 镜头，G4 除检查 3 张 1080p 样帧外，还会机审并哈希绑定 `production/lookdev.json`（修改文件会自动使 G4 及后续门禁失效）：

- `mediums`：非空媒介数组，且必须覆盖 G3 各镜头声明的 `design.medium`。
- `palette`：`ground`、`surface`、`ink`、`accent` 四项非空色值，可选 `maxAccents`（1 或 2）。
- `camera`：`lensFovDeg` 落在 `[10, 75]` 度、`focalAnchor` 位于字幕安全区上方（`y <= 0.82`）、至少 2 个不同 `depthPlanes`。
- `lighting`：完整声明 `key`、`fill`、`rim` 与 `shadowModel`（含接触影/投影模型）。
- `materials`：至少 2 组材质 `{ name, finish, roughness, metalness, texture }`，且存在真实表面反差（`roughness` 差 `>= 0.15`、`metalness` 差 `>= 0.25` 或不同 `finish`）。
- `detailHierarchy`：`primary`、`secondary`、`tertiary` 三级结构拆解均非空。
- `styleframeChecks`：对 `establishing`、`medium`、`close` 三张样帧逐一核对 `silhouette`、`materialContrast`、`lightingDepth`、`contactGrounding`、`safeZones` 五项工艺维度并附非空 `notes`。

## G7 实测与外部补测

1. 用 `gate_status` 读取 G6 的 `artifactHash`、`next.requiredMetrics` 和 `next.thresholds`。调用 `audit_production`，传入 `projectPath` 和当前 `expectedRevision`。该操作写入证据和接触表，不改变关卡。检查 `errors`、`contactSheets` 和 `report.metrics`。
2. `engine` 表示引擎实测，`external` 表示外部补测，`missing` 表示缺测。缺测和超限都会阻止通过。出现有效失败样本时，即使其他镜头缺测，也保留失败。修复后重新检查 G6 并采样。外部数据只能补全缺测指标，不能替换已测失败。
3. 确认 `report.passed` 为真、`summary.blockers` 为 0 后提交 `gate: "G7"` 和完整的 `clickvideo.qa.report/2` 报告，保留 `engine`、可选 `external` 和每项测量引用。额外 `warn` 未通过需给 `reason`。提交时重新读取文件并按当前阈值计算。旧 `report/1`、只填通过标志或缺少引擎引用的报告无法通过。检查已批准的工程时，旧报告、失效或被替换的证据会使 G7、G8 失效。

阈值为闭区间，`null` 表示该侧不限。实际值取自 [qaPolicy](../packages/engine/production-qa.mjs)。

| 指标 | 测量与要求 |
| --- | --- |
| M-TXT-01 / 02 / 03 | 溢出、文本片段交叠、侵入字幕安全区的数量分别为 0 |
| M-TXT-04 | 归一化到 1080p 的最小字号至少 16 px，历史题材 20 px |
| M-TXT-06 / 07 | 可见总字数不超过简报 `maxOnScreenChars`，缺省 56。最长单段不超过 20 字，历史题材 12 字 |
| M-PAL-01 / 02 | 文字对比度 3.2–21。RGB 通道极差至少 240 的像素占比不超过 35% |
| M-MOT-01 / 02 | 首帧前景占比至少 1.5%。中段静止区间占比不超过 35%（帧间平均绝对差小于 0.15%） |
| M-MOT-03 | 连续低变化时长不超过 4000 ms，历史题材 2500 ms（帧间平均绝对差小于 0.8%） |
| M-MOT-05 / 07 | 倒拖不一致、整镜无可见变化的标志均为 0 |
| M-AUD-01 / 02 / 03 | 全片响度 −18 至 −11 LUFS，真峰值不超过 −0.5 dBTP，削波和非有限样本合计 0。RMS 和样本峰值估算不能充当响度及真峰值实测 |

外部测量文件放在工程 `production/qa/evidence/` 下，文件名主体只用英文字母、数字、下划线或短横线。以下展示单个镜头的格式，实际使用时替换为真实标识、测量方法和读数。

```json
{"schema":"clickvideo.qa.evidence/1","source":"external","projectId":"<工程 ID>","genreId":"product-demo","buildHash":"<G6 artifactHash>","method":"<仪器及版本>","measuredAt":"2026-12-13T12:00:00.000Z","readings":[{"id":"M-TXT-02","sceneId":"<时间线场景 ID>","timeMs":500,"value":0}]}
```

用文件原始字节的 SHA-256 小写十六进制摘要，向 `audit_production` 追加 `"external":{"file":"qa/evidence/review.json","sha256":"sha256:<64位摘要>"}` 后重测。`measuredAt` 用 UTC 毫秒格式。每个补测的画面指标需覆盖剪辑后所有保留场景，`timeMs` 取剪辑后全片时间，包含场景起点、不含终点。音频指标按整片测量，省略 `sceneId`。可选 `durationMs` 须等于剪辑后总时长。

## 当前边界

- `project.json` 中的 `production.gateStatus` 是最近制片写入时的快照。`gate_status` 与渲染入口会重新检查文件，不在只读查询时修改工程。上游变化使后续阶段失效；原样重试不重复审批。当前按整片失效，不按单镜头增量更新。
- G7 抽样可能遗漏帧间问题。录屏、画布、图片内文字和无法确定背景的对比度可能需要补测。文件摘要核验完整性和构建关联，无法证明测量者身份或仪器来源。G8 校验评分和文件关联，不验证审读人身份。不得用测试夹具代替真实验收。
- 题材包目前提供声明和静态检查。完整历史字体与样式、地形和逐帧自动质检仍属于后续工作。

## 按需离线地图与项目资产

为保持核心仓库轻便，ClickVideo **不内置**特定区域的地理数据或业务 3D 模型；具体视频有地理或自定义建模需求时，再按作者选题为该工程单独准备，放在工程 `assets/geo/<id>/` 或 `assets/models/` 下，并用 `list_project_assets`（支持 `kind: "geo" | "model"`）与 `document_project_asset` 登记来源与授权。

场景模块从 `cv/carto` 导入 `loadGeoPack` 和 `createCartoStage`。在 `init` 中按项目加载地理包、任意 `.geojson` 文件或直接传入内存 `FeatureCollection`：

```js
const pack = await loadGeoPack('my-region', { context }); // 读取 <projectDir>/assets/geo/my-region/pack.json
const stage = createCartoStage(canvas, { pack, gazetteer: props.gazetteer });
stage.rivers({ emphasize: ['North Stream'] });
stage.setLayerStyle('terrain', { fill: 'rgba(136,120,92,0.16)', stroke: '#78684e' });
stage.addRoute({ id: 'tour', waypoints: ['a', 'b'], durationMs: 3000 });
```

每帧调用 `stage.render(view, timeMs)`；`stage.resolveTarget('tour.head', timeMs)` 返回当前位置。支持 `lcc`（区域兰伯特等角圆锥）与 `equirectangular`（跨赤道/大尺度）投影，支持多层面/线/点（如 `land`、`terrain`、`coastlines`、`contours`、`borders`、`roads`、`rivers`、`places`）。

按需裁剪外部 GeoJSON 到工程目录可使用通用脚本：

```bash
node scripts/geo/build-geo-pack.mjs --input raw.geojson --out <projectDir>/assets/geo/<id> --id <id> --bbox <west,south,east,north> --layer rivers --source <url> --license <spdx>
```

对同一 `--out` 目录多次运行不同 `--layer` 即可合成多层地理包并自动写入 SHA-256 校验摘要。场景内联 `assets` 也支持 `.json`、`.geojson`、`.svg` 与 `.glb`。

## 镜头与标签

```js
import { createCamera2D } from 'cv/camera2d';
import { createLabels } from 'cv/labels';

// init: register routes before resolving their heads.
const camera = createCamera2D({ viewport: [canvas.width, canvas.height], world: stage.worldSize,
  resolve: stage.resolveTarget, keyframes: props.shot.camera, cues: props.cueTimesMs });
const labels = createLabels(canvas.getContext('2d'));
labels.add({ id: 'a', text: 'A', anchor: stage.resolveTarget('a'), prefer: ['NE'] });
labels.obstacle({ x: 0, y: 0, w: 160, h: 44 });

function seek(timeMs) {
  const view = camera.at(timeMs);
  stage.render(view, timeMs);
  labels.layout(view);
  labels.draw();
}
```

时间取镜头内 `at`、`atMs` 或 `cues` 映射的毫秒数。关键帧须按时间排列。`zoom` 为世界单位对应的画布像素数，默认限制在世界范围内。支持 `hold`、`flyTo`、`pan`（提供 `to`）、`frame`、`pushIn`、`pullOut` 和 `follow`。跟随目标可为 `tour.head`，`lagMs` 和 `lookahead` 单位均为毫秒。`flyTo` 用平滑插值和指数缩放。标签按优先级避让已放置文字、矩形障碍和底部 18% 字幕区，隐藏原因见 `labels.report()`。暂未支持自动路线避让、景深、震动与视差。
