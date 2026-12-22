# ClickMotion 本地工作台 · 第三轮

Windows 双击 [ClickMotion.cmd](../ClickMotion.cmd)，或在仓库根目录执行 `npm run studio` 并打开终端中的本地链接。保持终端运行。沿用仓库的子模块、motion-engine 依赖、Chromium 和 PATH 中的 FFmpeg、FFprobe。无需 AI 服务。首次启动为空白画布。

1. 点击文字，输入标题。直接在画布上拖动文字。添加圆形，设置颜色、半径和起点。
2. 在第 0 帧点「添加位置关键帧」，将当前帧设为 150，再拖动圆形。可在时间线点菱形跳回关键帧，调整后续位置。
3. 空格预览，方向键逐帧查看。点击保存或按 Ctrl+S。用「打开」重载，尝试撤销和重做。同一工程在两个窗口同时编辑时，会拒绝后保存的旧版本。
4. 导出前会保存工程。每次导出生成一个新 MP4。默认目录为 `output/studio`，文件名用唯一 ID 区分。文件列表以作品名和时间检索。窗口关闭前请保存。
5. 想直接试动画，点击「打开动效示例」。示例中的两层圆形和两层文字都能分开修改。

本轮为桌面浏览器试用版，单场景固定 1280 × 720、30 fps、180 帧。每份工程最多 100 个对象，保留最近 80 次修改，工程请求上限 8 MB。文字使用本机字体。导出重新绘制每一帧，可能需要数秒。画布选区不写入成片。

代码入口见 [scene.js](../apps/motion-engine/src/studio/scene.js)。用 `openProject(JSON.parse(...))` 打开保存数据，调用 `editObject('main', id, { color:'#ffeeaa' })` 后将 `serialize()` 的完整结果保存到新目录。旧提案按字段检查冲突。用 `node --test tests/studio.test.mjs` 复测实际浏览器和像素。
