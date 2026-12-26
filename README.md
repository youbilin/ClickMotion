# ClickMotion

The development branch adds [data-driven video recipes](scripts/creator-film.mjs), reusable layer groups, long-form playback, searchable recording events, independent audio streams, multi-layer AI proposals and queued landscape/portrait outputs. These changes are untested. See [the authoring guide](docs/CREATOR.md) for controls and limitations.

On Windows, double-click **[ClickMotion-Creator.cmd](ClickMotion-Creator.cmd)** for the editable 35-second film *夜行笔记*. Update a title from code, keep a portrait-only change, review a field-limited AI proposal or replace a GLB without losing the camera move. Use **多段选取 · 长片** to cut distant sections of a longer MP4 into a timeline of up to three minutes. See the [walkthrough in Chinese](docs/CREATOR.md).

Open the [interactive architecture guide in Chinese](docs/architecture.html) in a browser. Download the HTML file first if reading on GitHub. It works offline, traces a cut through the R16 LUNA sample, and lets you try caption permissions and explore the [next experiments](docs/CREATION-PLAN.md).

ClickMotion is a standalone video creation tool with its own scene composition, animation, editing, audio mixing and rendering pipeline. It runs locally without a recorder or another video creation framework.

Open **ClickMotion.cmd** on Windows or run **npm run studio** after the normal engine setup. The standalone [local studio](docs/STUDIO.md) creates a six-second animation with editable layers, keyframes and MP4 export. See the [platform roadmap](docs/CREATION-PLAN.md) for the longer-term plan.

On Windows double-click **[ClickMotion-Dialogue.cmd](ClickMotion-Dialogue.cmd)** to open a dedicated LUNA edit in **对白精修**. Drag cue boundaries on the waveform, split and join sentences, and listen to the mix or one independent track. Choose music on the timeline to shape fades or duck it under dialogue. See the [quick start in Chinese](docs/STUDIO.md). First generation needs the local Microsoft Huihui Desktop voice if the LUNA example is absent.

The same editor supports both aspect ratios, SRT and burned-in subtitles. Only selected lines are available for AI suggestions. The [Round 16 guide](docs/ROUND-16.md) documents the prior example.

Use **对白剪辑** with timed SRT or VTT cues to audition cuts, keep lines intact and save two independent edits from one MP4. On Windows with the local Huihui Desktop voice, run `node scripts/luna-example.mjs --render` to try the 10- and 20-second LUNA edits. See the [Round 15 guide](docs/ROUND-15.md) for separate music, line permissions and decoded audio checks.

Run `node scripts/tide-example.mjs --render` for **选段与粗剪**. Review three original MP4s in TIDE, audition each take and try the generated shot order proposal. Keep a draft or adopt the sequence with one undo. The [Round 14 guide](docs/ROUND-14.md) covers opt-in AI summaries, the 15-second sample and decoded output checks.

Try **双向修复** with `node scripts/relay-example.mjs --render`. Open RELAY at frame 65 to see two runners pass. Select the orange interval, then undo twice from the saved version to try restoring the track from one correction. See the [Round 13 guide](docs/ROUND-13.md).

Try **智能运镜** with `node scripts/alpen-example.mjs --render`. Open ALPEN at frame 58. Compare a fixed crop with the moving view, then adjust the target, zoom and smoothing for each format. The [Round 12 guide](docs/ROUND-12.md) covers tracking stops and decoded MP4 checks.

For MP4 sequences, select a shot and choose **标记主体**. Draw around a subject, try short local tracking and compare the two crops. Titles and subtitles can move at cuts to avoid marked regions. Run `node scripts/pelagia-example.mjs --render` to try a single caption across three shots. See the [Round 11 guide](docs/ROUND-11.md).

Choose **智能排版** to inspect every frame of both landscape and portrait versions. Compare the suggested title and subtitle positions, apply both in one edit and fine-tune a single format. Try `node scripts/north-example.mjs --render` for an editable train film. The [Round 10 guide](docs/ROUND-10.md) covers line fitting, safe areas and compact layout queries.

Shift-click adjacent text and circle layers, then choose **创建组件**. Use **编辑内部图形…** to position shapes, animate a property, expose inputs or publish a revision. Run `node scripts/sol-example.mjs --render` to try SOL and its local revision. See the [Round 9 guide](docs/ROUND-9.md) for curve editing and part queries.

Choose **动效组件** to preview an animated graphic, insert it into a blank project or MP4 sequence and adjust individual instances. Import a definition or publish new defaults while preserving local overrides. Run `node scripts/phase-example.mjs --render` for the editable two-sided record sleeve. The [Round 8 guide](docs/ROUND-8.md) includes a minimal JSON component and a comparison of the two exports.

Use **导入 3D 模型** to bring a self-contained GLB into a canvas or an MP4 sequence. Edit finishes, lights, camera keys and embedded motion. Run `node scripts/noct-example.mjs --render` for the editable product film, two finishes and a portrait edit. The [Round 7 guide](docs/ROUND-7.md) covers the optional graphics dependency, model limits and repeatable checks.

Select a picture on the timeline and choose **换镜与调整时长** to replace just that use of a source. Compare both versions, check time locks and save the change as one undo step. The [Round 6 guide](docs/ROUND-6.md) includes an editable film, two proposals and a frame comparison script.

Try **新建多段剪辑** to cut multiple MP4s, drag independent audio clips and export landscape or portrait video. Run `node scripts/vlog-example.mjs --render` to generate an editable 30-second short film and both deliverables. The [Round 5 guide](docs/ROUND-5.md) includes exact source tracing, test commands and current limits.

Try **十城片头** in Studio to generate ten editable versions, move one title and preview a shared palette update. The [Round 4 guide](docs/ROUND-4.md) covers code components, field-level proposals, local samples and paged media evidence.

Try the [local revision experiment](docs/LOCAL-PATCHES.md) to compare one-second holds, reframing and replacement footage on a delivered movie. The same `edit_media` tool records proposals, protected intervals and undo/redo history. The local review page needs no AI account.

The local [CVCap 2 experiment](packages/cvcap/docs/CVCAP_2_EXPERIMENT.md) reads v1 and v2 manifests. Use `node apps/motion-engine/src/cli.mjs inspect-cvcap --file example.cvcap` to validate the package, decode its first and last frame and print the track inventory. Web captures use v2. Inspecting a package does not add its audio to the master soundtrack.

ClickMotion runs as an ES module CLI and an MCP server. It can compose and render without a desktop recorder. The standalone [CVCap SDK](https://github.com/youbilin/CVCap) pinned at packages/cvcap owns the shared format, browser worker and Rust codecs.

Use Node 20.19+ and Rust with the wasm32-unknown-unknown target. Put FFmpeg and FFprobe on PATH. Install a compatible Chromium browser for rendering.

~~~sh
git submodule update --init -- packages/cvcap
npm ci --prefix packages/cvcap
npm ci --prefix apps/motion-engine
node apps/motion-engine/node_modules/playwright/cli.js install chromium
npm run build
npm run motion:doctor
npm test
npm run test:rust:cvcap
~~~

For an offline build, initialize the submodule while online first. Populate the npm, Cargo and browser caches ahead of time. Use npm ci --offline and CARGO_NET_OFFLINE=true. The build checks source files and the pinned SDK, then runs the JS application directly from source. No desktop application build is required.

Run **node apps/motion-engine/src/cli.mjs tools** to list the current tools. Start the stdio server with **npm run --silent mcp**. See [Motion workflows](skills/clickmotion-v3/SKILL.md), [MP4 editing](skills/clickmotion-v3/references/media.md) and [optional shot list handoff](skills/clickcapture-shotlist/SKILL.md).

The historical [format description](https://github.com/youbilin/CVCap/blob/main/docs/CVCAP_PROTOCOL.md) covers the original encoding. Check [schemas](https://github.com/youbilin/CVCap/tree/main/schemas), [fixtures](https://github.com/youbilin/CVCap/tree/main/fixtures) and [codec tests](https://github.com/youbilin/CVCap/blob/main/tests/codecs.test.mjs) for current capabilities. Existing zooms, lock flags, suppression ranges and focus points travel with the recipe. Rust plan_smart_zooms keeps its signature and now uses basic clustering while excluding password targets. Authors can set their own zooms before finalization. Regenerating a recipe can produce a different camera path from a previous release.

Use cvcap.lock.json to compare reviewed SDK inputs byte for byte. [License scope](LICENSING.md) covers Motion (MPL-2.0), CVCap (Apache-2.0), [historical MIT code](licenses/MIT-legacy.txt) and [audio credits](apps/motion-engine/assets/audio/README.md).

## Moving from ClickVideo

ClickMotion and [CVCap](https://github.com/youbilin/CVCap) are maintained in separate repositories. The last combined tree is [1b803df](https://github.com/youbilin/ClickMotion/tree/1b803df1fab913695eb9d82f640931176a371300). The archive/v1 branch is preserved. Keep existing projects and local changes backed up before switching. Use a separate checkout if you still need the previous desktop build.

~~~sh
git remote set-url origin https://github.com/youbilin/ClickMotion.git
~~~

Install from source using the commands above. Existing MP4 footage can be edited without a recorder. Package publication remains disabled.

## Updating CVCap

Clone with **git clone --recurse-submodules** or initialize the submodule as shown above. Run the same submodule update after pulling a new pin. The submodule pins a commit and [cvcap.lock.json](cvcap.lock.json) verifies the checked-out bytes. A source ZIP omits the submodule.

Make SDK changes in the [standalone repository](https://github.com/youbilin/CVCap). After reviewing a published commit, replace REVIEWED_SHA below with its full hash. Commit the submodule pointer and lock together after building and testing.

~~~sh
git -C packages/cvcap fetch origin main
git -C packages/cvcap switch --detach REVIEWED_SHA
git add -- packages/cvcap
node scripts/verify-cvcap.mjs --write
npm ci --prefix packages/cvcap
npm run check
~~~
