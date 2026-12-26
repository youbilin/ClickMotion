# 用代码、画布和 AI 一起剪一支片

Windows 双击 [ClickMotion-Creator.cmd](../ClickMotion-Creator.cmd) 打开《夜行笔记》。在开头可以改「落日之后」和旁边的 3D 相机，拖到第 30 秒能看到另一个独立标题「沿着月光回家」。时间线里还可以改字幕、剪口和配乐。

首次使用需要已配置的 [ClickMotion 工作台](STUDIO.md)、Node.js、FFmpeg 与 FFprobe。缺少 LUNA 原片时，脚本用本机 Microsoft Huihui Desktop 中文语音准备素材。工程保存在 `output/studio`。再次启动会打开上次保存的版本。下列命令从 ClickMotion 根目录运行。

```powershell
node scripts/creator-studio.mjs --fresh
node scripts/creator-studio.mjs --prepare --movie
```

第一条另建一份并打开，旧作仍在「打开」列表里。第二条把当前示例的已保存版本导出为同名 MP4 与 SRT，按工程编号和修订号命名。已有同名文件时会停止，避免覆盖。

## 先在画布里改竖版，再用脚本改片尾

1. 切换到竖版，选片头标题，修改范围选「仅竖版」。把字重改为 900，再切到横版看区别。单项还原会显示下一层值。取值顺序从高到低为本版手改、两版共用手改、脚本值、组件默认值。
2. 保存工程，再在 PowerShell 运行下面两行。它们读取示例编号，只更新片尾题签的脚本参数。
3. 在工作台重新打开已保存的工程。片尾文字变了，片头字重和在画布上改过的位置仍然保留。如果片尾文字本身曾在画布里改过，可在属性里还原该项以显示新的脚本值。

```powershell
$id = (Get-Content -Raw output/studio/.creator-example).Trim()
node scripts/creator-titles.mjs "output/studio/$id.motion.json" "明天继续出发"
```

要自己写脚本，可以从 [creator-titles.mjs](../scripts/creator-titles.mjs) 开始。以下代码放在 ClickMotion 根目录的 `.mjs` 文件里。第一次写入会建立一个可编辑工程。后续把输出的 `file` 作为脚本的第一个参数传入。

```js
import {composeStudio} from './apps/motion-engine/src/studio/creator-project.mjs'

const result = composeStudio({file: process.argv[2], name: '旅行札记'}, ({title, frames}) => {
  const middle = Math.floor(frames / 2)
  title('intro', {title: '从这里出发', weight: 700}, {at: 0, count: middle})
  title('outro', {title: '下一站见', accent: '#ffc394'}, {at: middle, count: frames - middle})
})
console.log(result)
```

同一工程内用稳定键识别对象。起始帧、时长和初始摆放在首次创建时使用。重复运行只更新提供的脚本参数。可传入 `revision` 检查工程版本。一次同步回调中的改动一起写入，可整体撤销。支持单画布和多段工程。自定义组件先用 `install(definition)` 安装，再调用 `component(key, definition.id, values, initial)`。异步读取素材放在回调外完成。

## 只让 AI 改片尾的一行字

1. 拖到第 30 秒，选中片尾题签，点「限定 AI 修改范围…」，只勾主标题，点「保存并下载 JSON」。
2. 可以自己编辑下载文件，也可以把它交给模型。只修改 `patch` 里的对应值，保留对象标识、版本和其他字段。工作台不会自动发送工程或调用在线模型。
3. 回到「修改提案」，点「导入提案文件」，检查预览和冲突。决定保留后点「采用无冲突修改」，再保存。可撤销。工程已改变时，以最新内容重新取值和复核。
4. 限定范围会随工程保存，约束 Studio 提供的 AI 查询和提案。要恢复工程级查询，点「AI 限定」再点「恢复工程范围并保存」。它不限制其他程序直接读取本地文件。

## 换成自己的模型

选中「夜行相机」，可以「复制模型」后「替换 GLB」。替换会保留摆放、灯光与镜头关键帧。材质参数按能唯一匹配的材质名迁移。请用资源内嵌、32 MB 以内的 GLB 2.0，推荐普通 PBR 模型。使用「限定 AI 修改范围…」时，先选材质或定位到目标镜头帧。模型调整由横竖版共用。

用 `node scripts/creator-model.mjs product.glb` 可新建模型展示工程。追加已有工程文件路径会写入该工程的 `product` 对象，见[脚本示例](../scripts/creator-model.mjs)。

## 把一段长 MP4 剪成短片

从「新建多段剪辑」或「追加 MP4」选择 2 GB 以内的原片，打开「多段选取 · 长片」。

1. 选择声音流或静音。选段时原片静音预览。点击原片刻度，标记入点和出点，也可直接填秒数。显示的时间码末两位表示帧，时间线每秒 30 帧。
2. 点「＋ 加入」。可重复选同一段，点选段回看，用上下箭头排顺序。需要字幕时，在首次导入对白时选择原片对应的 UTF-8 SRT 或 WebVTT，文件不超过 512 KB，所选内容最多 120 句。已有对白轨时不再导入第二套。
3. 点「按顺序放入时间线」。CVCap 按所选范围规划 30 秒预览窗口，同批选段可复用窗口。一个选段跨过窗口边界时会形成相邻镜头，连续的一句字幕仍可作为一条编辑。
4. 在时间线上选视频镜头，点「从原片继续选段」即可追加。点紫色字幕块进入[对白精修](STUDIO.md)。导出前保存工程。

普通多段工程维持 30 秒。长片模式的成片上限为 3 分钟、24 个素材窗口、36 个镜头和 40 段声音。窗口和镜头数包含已放入时间线的内容。输入原片可以长于成片。
