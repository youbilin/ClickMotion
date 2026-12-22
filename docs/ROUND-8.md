# 第八轮 · 可以复制和改版的动效组件

[工作台](STUDIO.md) · [创作规划](CREATION-PLAN.md) · [上一轮 GLB](ROUND-7.md)

## 试一张会动的唱片封面

按 [README](../README.md) 安装基础环境。在仓库根目录运行下面两条命令，第一条会生成本地工程、带配乐的 MP4 素材、组件升级文件、修改提案和两版成片。去掉 `--render` 可以跳过成片。终端打印的工程路径前缀在下文用 BASE 表示。

~~~sh
node scripts/phase-example.mjs --render
npm run studio
~~~

1. 在「打开」里选择「PHASE · 相位与回声」。跳到第 42 帧，选「A · 唱片题签」，拖动位置或调字号。再跳到第 222 帧看「B · 唱片题签」。两处使用相同定义，B 单独设置了标题、副标题、编号和强调色。
2. 在「动效组件 → 导入组件 JSON」选择 `BASE-v2.component.json`。用右侧下拉框依次查看两处题签。编号框会变圆，A 使用薄荷色，B 保留蓝色。更新后保存、重开、撤销，手动位移和字号仍在。锁定其中一层后再次尝试升级，整个升级会暂停。
3. 也可以直接调整一个实例，点「将调整设为共享默认值…」。这会将该层当前的所有单独调整写入新版默认值。预览时检查每个实例继承哪些值。已单独设置的值仍保留，点参数旁的 ↶ 可让这一项重新继承默认值。「导出定义」下载当前共享版本，能在另一个工程导入。
4. 要复核 AI 修改，先回到未改动的示例工程，在第 42 帧点「修改提案 → 导入提案文件」，选择 `BASE-pulse.json`。对照原版，再选择是否采用。只改 A 的标题与强调色。也可先手动修改标题，再导入同一提案，只有强调色可采用。已做过组件版本升级或撤销升级时，请重新查询当前修订再生成提案。
5. 在自己的空白作品或多段剪辑里点「动效组件」。可逐帧预览相位线圈、唱片题签、节拍标尺或导入自己的文件。添加后从当前帧出现，默认持续到片尾。可改显示时间、位置关键帧、缩放、图层顺序与锁定。多段作品还能跟随某个镜头。节拍标尺使用预设曲线，不分析声音。

## 写自己的组件

以下 JSON 可直接保存为 `signal.component.json`，通过组件库导入。两个形状共用一个颜色参数，横条在前 20 帧展开，文字从下方淡入。

~~~json
{
  "schema":"clickmotion.component/1",
  "id":"signal","version":1,"name":"信号","width":500,"height":160,
  "inputs":{
    "ink":{"type":"color","label":"主题色","default":"#95eae0"},
    "title":{"type":"text","label":"标题","default":"Signal"},
    "width":{"type":"number","label":"线长","min":80,"max":460,"default":350}
  },
  "parts":[
    {"kind":"rect","width":[[0,8],[20,"$width","out"]],"height":4,"y":55,"color":"$ink"},
    {"kind":"text","width":460,"size":72,"text":"$title","color":"$ink",
     "y":[[0,25],[20,-12,"out"]],"opacity":[[0,0],[15,1]]}
  ]
}
~~~

代码作者可在自己的脚本中使用循环和函数生成以上数据。参考[三个内置定义](../apps/motion-engine/src/studio/motion-presets.js)和[完整示例](../scripts/phase-example.mjs)。在工作台导入、重开、预览和导出时均只处理数据，不执行作者脚本。原始 JS 由作者单独维护。

- [定义与求值](../apps/motion-engine/src/studio/motion.js)提供 `defineMotion(data)`、`installMotion(scene,definition)`、`setInput(scene,layer,key,value)`、`sampleMotion(definition,layer,frame)`。用 [motionLayer](../apps/motion-engine/src/studio/scene.js) 创建图层，添加到 `scene.shots[0].objects`。在已有工程通过 `studio.change` 完成整次变更。定义放在 `scene.motions`，图层通过 `motion` 引用它，`params` 只保存单独调整。
- 图形按数组顺序绘制。画框中心为原点，超出边界裁切。公共属性有 `x,y,angle,scale,opacity,color`。角度用度，局部缩放 1 为原尺寸，图层整体缩放 100 为原尺寸。矩形与椭圆使用宽高和可选的描边粗细 `stroke`，矩形还能设置圆角 `radius`。文字使用内容、字号和最大宽度。
- 参数支持文本、六位十六进制颜色和有界数值。用 `$参数名` 绑定。数值动画按相对出现帧的时间求值，每秒 30 帧。关键帧为 `[帧,值,缓动]`，终点指定本段的缓动。支持 `linear`、`out`、`smooth` 和 `hold`，默认线性。首尾外保持边界值。位置关键帧沿用工程全局时间。
- 同一 ID 的导入必须提高版本。锁、删除已覆盖的参数、改变其类型或收窄到不能容纳原值时，整批拒绝。要同时保留两套定义，请给新组件另一个 ID。画布直接操作组件整体，内部图形通过公开参数和源定义修改。
- 测试版每个组件最多 12 个输入、96 个图形，每条曲线 2–32 个关键帧。导入文件上限 128 KiB，紧凑定义上限 32 KiB。工程最多 16 种定义、合计 48 KiB，展开各实例最多 600 个图形。工程含历史仍受工作台 8 MiB 请求限制。旧十城系列入口独立保留。GLB、视频与声音在同一时间线上使用独立图层和轨道，组件内部不嵌套模型或其他组件。

## 局部查询和验收

~~~sh
node apps/motion-engine/src/cli.mjs studio-edit --file BASE.motion.json
node apps/motion-engine/src/cli.mjs studio-edit --file BASE.motion.json --object TITLE_ID
node apps/motion-engine/src/cli.mjs studio-edit --file BASE.motion.json --input BASE-pulse.json
node scripts/check-phase.mjs BASE
node --test tests/studio-motion.test.mjs tests/studio-motion-ui.test.mjs tests/studio-motion-export.test.mjs
npm run check
~~~

`TITLE_ID` 是示例脚本打印的第一处题签 ID。列表每页 6 项。只查询目标对象才返回参数名、类型、范围、当前值和单独调整项。对象的 `size` 控制整体缩放，`$size` 是题签作者定义的字号。提案可使用 `{"objectId":"…","patch":{"$title":"Pulse","$accent":"#ff997a"}}`。CLI 和获授权的 MCP `edit_media` 都只读预演。采用在工作台进行。当前指针位于目标组件区间之外时，审阅页单独显示该组件并标注帧号。

### 2026-12-22 本地结果

| 检查 | 结果 |
| --- | --- |
| 原版与题签修改版 | 各 12 秒、360 帧、1280×720、30 fps。解码为 48 kHz 双声道 16 位 PCM 后每版 2,306,048 字节，两版一致 |
| 画面 | 缩至 128×72，检查题签区域的 RGB 平均绝对差。前 180 帧最小 4.55，后 180 帧最大 0.58。全片题签外区域最大 0.27，存在重编码差异。见[复测脚本](../scripts/check-phase.mjs) |
| 进程内缓存 | 32 MiB 上限。首次绘制 360 张透明叠加图，修改 A 后重画 229 张，复用 131 张。每次都重新合成和编码影片。关闭服务会清空缓存 |
| 混排 | 9 帧合成素材中加入带内置动画的 GLB 和 5 帧题签。改字后重画 5 帧，复用 4 帧。另用 2 帧短镜头验证切点后的连续动画，先恢复 30 fps 时间网格再叠加图层 |
| 信息量 | 紧凑 UTF-8 JSON 工程 39,772 字节，查询第一处题签 621 字节，改字和换色提案 180 字节。未运行在线 AI，字节数不能直接换算为实际费用或正确率 |

本轮使用原创图形、合成底片与配乐。未接触个人视频。未验证长片、大量复杂组件或其他设备上的实时性能。CVCap 继续提供素材引用和选轨验证，录制端保持暂停。
