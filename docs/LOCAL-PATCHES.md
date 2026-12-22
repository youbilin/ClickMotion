# 第二轮产品实验 · 局部修改与换镜

适用于本机试用。ClickMotion 通过原有八个 MCP 工具中的 `edit_media` 和 `compose_scenes` 接收修改。外部 AI 根据审片意见选择参数，执行过程在本地完成。内置文本解析只识别明确的中文定格时长，例如「这里多停一秒」。模糊或否定的请求会要求澄清，不会自动调用在线模型。

## 一分钟试用

先按 README 安装依赖、初始化 CVCap 子模块，并确认 Node、FFmpeg、FFprobe 可用。准备两份同时间轴、可用于审片的已导出 MP4。主片旁须有与其摘要匹配的 `movie.mp4.timing.json`。备用镜头要覆盖主片第 3 次点击及其后 1 秒。也可以把命令末尾的 3 换成其他有效点击编号。

~~~powershell
node scripts/patch-lab.mjs prepare ./movie.mp4 ./alternate.mp4 ./review-copy 3
node scripts/patch-lab.mjs serve ./review-copy --open
~~~

在 Windows 上会打开浏览器。其他系统请访问终端给出的本机地址。保留终端窗口，按 Ctrl+C 结束服务。下次运行第二行可恢复历史。生成器只创建新目录，目录内包含两份输入副本、三份预览、缩略图和本地工程。避免分享整个目录。

1. 选择「局部放大」「定格一秒」或「替换镜头」，用「原片」和「修改后」比较同一时刻。播放器默认静音，点击时间位置可从选区前半秒开始循环。
2. 拒绝一个方案，采用另一个。按 Ctrl+Z 撤销，刷新页面或重启服务，再按 Ctrl+Y 重做。撤销后采用其他方案会清空原重做分支。
3. 点击「保存成片」下载当前采用的版本。直接打开 `index.html` 可离线对比与保存预览，写入历史需要本地服务。

演示页用固定的右上方框选和同时间的替换片段，锁定选区外时间。它拒绝带遮挡标记的主片。不要把遮挡前的原始素材作为替换画面。

## 从审片意见到草稿

普通 MP4 可以直接使用下面的工作流，不要求 CVCap 或时间索引。命令从仓库根目录运行，`--workspace`、主片路径、主片摘要共同确定编辑历史。示例仅创建草稿，采用时需指定实际返回的草稿 ID 和版本号。

~~~powershell
$cli = 'apps/motion-engine/src/cli.mjs'
$session = @('edit-media','--file','./movie.mp4','--workspace','./edit-project')
$state = node $cli @session --action state | ConvertFrom-Json
$edit = @{
  videoSha256 = $state.sourceMeta.digest
  patch = @{ kind='focus'; startMs=5750; durationMs=1000; bbox=@{nx=0.44;ny=0.20;nw=0.28;nh=0.30} }
}
$edit | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8NoBOM ./request.json
$draft = node $cli @session --input ./request.json --revision $state.revision | ConvertFrom-Json
node $cli @session --action render --draft $draft.draftId --out ./preview.mp4
~~~

上述写文件示例适用于 PowerShell 7。审片页复制的单条定格意见可以直接保存成 `brief.json`，将上面的 `--input ./request.json` 改为 `--brief ./brief.json`。多条意见要在请求 JSON 中填写 `brief` 与从 0 起的 `noteIndex`。意见中的文件摘要、成片时间和选区会重新校验。

确认预览再运行采用操作。若想放弃，换成 `--action reject`。撤销、重做都需要刷新版本号。

~~~powershell
node $cli @session --action apply --draft $draft.draftId --revision $draft.baseRevision
$state = node $cli @session --action state | ConvertFrom-Json
node $cli @session --action undo --revision $state.revision
$state = node $cli @session --action state | ConvertFrom-Json
node $cli @session --action redo --revision $state.revision
node $cli @session --action export --out ./selected.mp4
~~~

| 请求 | 行为 |
| --- | --- |
| `patch.kind=hold` | 在选区内定格首帧，选区结束后回到原时间。不会延长成片 |
| `patch.kind=focus` | 根据归一化选框 `nx, ny, nw, nh` 裁切放大，上限为 2 倍 |
| `patch.kind=replace` | 使用 `replacementPath`、`replacementSha256`、`inMs` 指定备用画面。备用音频不参与合成 |
| `action=protect` | 用 `expectedRevision` 和 `ranges` 更新锁定范围。每段用 `startMs` 和 `endMs` 表示。已有草稿会过期 |
| `action=state` | 查询当前版本、活动区间、撤销和重做可用性。原片变化会打开独立的历史 |

时间使用成片毫秒，含开始、不含结束。每次提出一个修改，最多叠加 16 个互不重叠的区间。已重排或删剪的工程请先导出新电影再定位。需要新文件名，输出目录须支持硬链接。导出重新编码视频并复制原有音频。区域外有轻微编码误差。画面中的字幕、遮挡和人像已烘焙，裁切会改变其位置，换镜会用备用画面替换它们。请人工复核。没有将旧时间索引直接移植到新文件。

## 原生 CVCap 工程

`compose_scenes` 接受 `preview_take`、`apply_take`、`revert_take` 和 `redo_take`。先用 `export_shotlist` 指定 `selectedShotIds`，在 ClickCapture 完成该镜头的补录。传入工作区、`shotId` 和 `takeShotlistPath` 做预览。可加 `compact:true` 获取精简变更摘要，需详细检查时再取完整时间线。放弃候选只需丢弃预览。

采用时携带该预览的 `baseRevision` 与 `assetDigest`。撤销和重做用当前版本及同一镜头 ID。替换时长可以改变后续时间，锁定镜头、锁定字幕或旁白需要移动时操作将被拒绝。恢复前重新检查素材和既有隐私限制。此工作流与上面的成片局部编辑分开保存。

## 回归

~~~powershell
node --test --test-concurrency=1 tests/local-patch.test.mjs tests/v4-review-regressions.test.mjs tests/delivery-timing.test.mjs
~~~

测试使用合成素材和本机浏览器。覆盖锁定冲突、素材变动、拒绝与采用、跨进程恢复、视频帧边界、音频复制、手工字幕位置和旧版剪辑工程。
