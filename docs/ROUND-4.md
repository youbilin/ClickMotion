# 第四轮 · 从代码生成到画布精修

Windows 双击 [ClickMotion.cmd](../ClickMotion.cmd)，或执行 `npm run studio`。初次配置见 [README](../README.md)。本轮只用 ClickMotion 自己的组件、时间线与导出路径，保留原来的 Node、Chromium 和 FFmpeg。不开摄像头，不需要录制器或模型账号。

## 两分钟复测

1. 左侧「十城片头」新建一组作品。选择杭州，拖动城市标题。切到上海，确认上海仍在原位。回到杭州，调整路线、主题色或入场帧数。位置和颜色可直接改，图层锁可阻止对应字段的写入。
2. 点「批量换色」，点击右侧不同城市检查差异。「查看原版」切换对照。取消不写工程。「采用无冲突修改」整批写入，Ctrl+Z 撤销，Ctrl+Y 重做。保存后重开，同一位置和编辑历史仍可用。
3. 「导出 MP4」输出当前选中的一个版本，6 秒，1280 × 720，30 fps，180 帧。十个城市是十个备选片头，共用一个工程。新增普通文字和圆形会出现在全部版本上。十城示例的插画覆盖背景，真实视频剪口和选轨请在普通工程中测试。
4. 想看一次旧提案冲突，在仓库根目录执行 `node scripts/city-example.mjs --render`。输出在 `output/studio`，终端显示本次文件名前缀。去掉 `--render` 仅创建工程和提案。每次创建新 ID。
5. 在「打开」里选刚生成的「城市漫游 · 杭州构图实验」，切到杭州。「修改提案 → 导入提案文件」，选同前缀的 `.proposal.json`。预期 10 项可采用，1 项冲突。杭州标题的 X 从 244 手工调整至 354，旧提案里的 244 被跳过。采用后可对照生成的 `-hangzhou.mp4`。`-shanghai.mp4` 是初始配色的另一城市。示例工程仍保留采用前的状态。

## 写一个自己的组件

[组件编译器](../apps/motion-engine/src/studio/components.js)接受信任的本地 JS 函数。首次调用按 `instance.id + slot` 分配对象 ID，再次编译沿用相同 ID 和已保存参数。输出只包含数据，打开工程时无需加载作者代码。保留作者源文件以便继续改版。可参考 [十城组件](../apps/motion-engine/src/studio/city.js)和[生成脚本](../scripts/city-example.mjs)。

下面的 ES 模块放在仓库根目录执行，可在「打开」里选择新工程。

~~~js
import fs from 'node:fs'
import {project,openProject} from './apps/motion-engine/src/studio/scene.js'
import {compileSeries} from './apps/motion-engine/src/studio/components.js'

const tag = {
  type:'chapter', version:1, parameters:{caption:'text',accent:'color'},
  draw:()=>[
    {slot:'disc',kind:'circle',size:190,bind:{color:'accent'}},
    {slot:'title',kind:'text',size:85,bind:{text:'caption'},editable:['x','y','size']}
  ]
}
const scene = compileSeries({...project(),name:'章节'},tag,[
  {id:'spring',params:{caption:'春',accent:'#397756'}},
  {id:'summer',params:{caption:'夏',accent:'#b66245'}}
])
fs.mkdirSync('output/studio',{recursive:true})
fs.writeFileSync('output/studio/'+scene.id+'.motion.json',
  JSON.stringify(openProject(scene).serialize()),{flag:'wx'})
~~~

- `bind` 让组件参数控制属性，`editable` 指定可手工覆盖的图层属性。参数支持文字、颜色、尺寸、坐标、入场帧数。矢量路径用本地 Canvas 绘制，支持填色、描边和透明度。当前没有任意路径节点编辑器。
- 修改组件结构时增加 `version`，在控制器 `change` 内调用 `compileSeries`。移除实例、参数或已公开的图层字段会报告相关 ID 并终止写入。可保留上一版工程。动画依赖关键帧的对象不能通过静态位置提案平移。
- 工程限制沿用 100 个对象和 8 MB 请求。十城使用 80 个对象。系列最多 30 个实例。文件共享前请留意历史中的旧内容。组件编译运行在作者本机，只运行自己信任的代码。

## 接入 AI

CLI 本地显式选择一份已保存的工程。先查实例，再查对象，最后预检。下面把 `$p` 换成本次生成的路径前缀。

~~~powershell
$cli = 'apps/motion-engine/src/cli.mjs'
$p = 'output/studio/<本次 ID>'
node $cli tools --compact
node $cli studio-edit --file "$p.motion.json"
node $cli studio-edit --file "$p.motion.json" --instance hangzhou --offset 6
node $cli studio-edit --file "$p.motion.json" --input "$p.proposal.json"
~~~

可选 MCP 复用 `edit_media` 的 `studio-read` 和 `studio-propose`。宿主先设置 `CLICKMOTION_STUDIO_PROJECT` 指向允许查看的单个已保存工程。两项操作都要传相同的 `assetPath`，只返回字段、差异与冲突，不读取关联视频、采用提案或写工程。结束后停止宿主，清除该变量。详见[项目 Skill](../skills/clickmotion-v3/SKILL.md)。

提案携带只读查询返回的 `projectId,baseRevision`，系列还需 `component,version`。`changes` 每条用 `instanceId` 修改参数，或用 `objectId` 修改已公开的属性。文件和粘贴入口都接收同一份 JSON。下面是修改一项参数的结构示意，需替换 ID 与版本。

~~~json
{"projectId":"<工程 ID>","baseRevision":3,"component":"city","version":1,
 "changes":[{"instanceId":"hangzhou","patch":{"theme":"#91cddc"}}]}
~~~

工作台预览只计算差异。采用时再次检查当前修订与锁，冲突字段跳过，重复投递相同值不创建额外历史。错工程、错组件版本、未知字段或无效值会拒绝提案。跨窗口保存存在版本冲突时请重开。这里验证的是结构化提案，未接入自动解读自然语言的模型。

## 本机复测

在生成的「杭州构图实验」中，命令行和 MCP 标准输入输出均读出十个实例，预检一致返回十处配色和一个位置冲突。工作台分别验证 JSON 文本与文件导入。按下方的分词口径，这份工程当前时间线的紧凑 JSON 有 22,688 个 Token。先读实例清单用 102 个，读杭州的两页对象各用 385 和 219 个，预检差异用 320 个。该比较只展示按需取数规模，未统计模型任务成本。

一次 Edge 自动化测量中，启动耗时 300 ms，绘制五帧 1,099 ms，关闭耗时 28,930 ms。Studio 导出改为优先使用现有 Playwright Headless Shell，在上海样片上单次端到端用时 7.96 秒，文件与之前通过 Edge 导出的同一份样片完全一致。系统未安装该组件时回退到已有浏览器。显式设置 `CLICKVIDEO_CHROMIUM_PATH` 或 `CHROMIUM_PATH` 时优先遵从用户选择。编辑器继续在默认浏览器中打开。该测量限于这台机器的一份示例。

## 素材证据与数据量

[CVCap 证据接口](../packages/cvcap/docs/MEDIA-PLAN.md)提供来源、适用范围、分析器版本和依赖校验。ClickMotion 的 `inspect_media evidence` 本轮只实现本地画面变化检测。素材按 5 Hz 采样，时间窗用于复核。结果不证明操作成功，也不能代替语音或语义搜索。实际点击使用获准的 `timing`，抽帧需单独授权。首次请求扫描素材，同一 MCP 任务再次查询可命中内存索引，每次仍校验文件和访问范围。CLI 每次重新启动。

测试使用 [measure-evidence.mjs](../scripts/measure-evidence.mjs)，用 [count-evidence.py](../scripts/count-evidence.py) 与 tiktoken 0.14.0 的 `o200k_base` 统计紧凑 JSON 的单份结构化返回。执行 `node scripts/measure-evidence.mjs | python scripts/count-evidence.py`。分词器仅供可选测量。每次任务的版本指针不同，计数有少量波动。

| 合成输入 | 完整概览 | 首页，最多六条 | 10 个三秒窗口中位数 |
| --- | ---: | ---: | ---: |
| 30 秒稀疏变化 | 918 | 206 | 126 |
| 30 秒带测试音 | 1881 | 205 | 157 |
| 610 秒无声变化 | 24722 | 207 | 135 |

`tools --compact` 为 66 个文本 Token。长样本 160 × 90，共 304 条候选，51 页全部取回后时间点与旧概览一致。三组共 30 个窗口的返回与完整候选筛选一致。长样本一次本机测量中，旧概览 282 ms，首次证据查询 281 ms，首次翻页 30 ms。首次仍需要分析画面。以上仅为工具数据和程序一致性，不含模型输入、协议包装、图片、对话、重试与费用。真实录屏、口播及无对白盲测仍待完成。

## 回归入口

第四轮本机结果为 CVCap 41 项 JavaScript 测试通过，Rust 测试通过，ClickMotion 两次隔离回归各通过 152 项（包含 SDK 测试），无跳过。首轮以 Edge 运行，最终代码以 Chromium Headless Shell 复测。另行验证默认导出路径和缺少 Headless Shell 时的 Edge 回退，两者在同一上海样片上的 SHA-256 一致。`npm run check` 通过。

- [编译与提案](../tests/components.test.mjs)覆盖重新编译、删除参数、锁、过期修改、重复投递、撤销分支、CLI 和 MCP。
- [工作台浏览器测试](../tests/studio-series.test.mjs)覆盖拖动、切换、导入提案、对照、采用、保存、重开及实际导出帧的标题位置。[旧工程回归](../tests/studio-media.test.mjs)保留选轨、音画同步和重新取景。
- [素材授权](../tests/evidence.test.mjs)覆盖错误版本、换任务、撤销、重启、素材变化和无图返回。未扩大多源、图片或导出授权。第三轮的普通 MP4 与旧 CVCap 录制包继续走原有入口。
