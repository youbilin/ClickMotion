# ClickVideo Usage Guide (`v1.0.0`)

Welcome to **ClickVideo (`click-video`) v1.0.0** — an AI-native workbench for product demos, software walkthroughs, and technical explainers.

---

## 1. Installation & First-Run Setup

### Prerequisites
- **Node.js 20.3+**
- **FFmpeg & FFprobe** on `PATH` (or bundled via sidecars)
- **Chrome / Microsoft Edge** (or Playwright Chromium for Engine)
- *(Optional)* Rust toolchain (`cargo` 1.92+) for building the Tauri Desktop app

### Install Dependencies & Sync Agent Skills
```bash
npm ci --prefix mcp
npm ci --prefix packages/engine
npm ci --prefix packages/studio-app
node packages/engine/cli.mjs setup
```
`setup` runs environment diagnostics (`doctor`), installs the 5 ClickVideo Agent Skills (`clickvideo-workflow`, `clickvideo-story`, `clickvideo-style`, `clickvideo-motion`, `clickvideo-sound`) into `~/.claude`, `~/.codex`, `~/.gemini`, and `~/.agents`, and prints your ready-to-paste MCP config.

---

## 2. Unified CLI (`clickvideo`)

Run via `node packages/engine/cli.mjs <command>` (or `clickvideo <command>` when linked via `npm link`):

| Command | Purpose |
|---|---|
| `setup [configDir]` | Run environment doctor + install Agent Skills + output MCP config |
| `doctor [configDir] [projectDir]` | Check Node, FFmpeg/FFprobe, GPU encoders (`nvenc`/`qsv`/`amf`/`libx264`), Browser, TTS credentials, and Skills sync |
| `init <dir> [title] [genreId]` | Initialize a streamlined project and emit initial `production/project-snapshot.md` |
| `snapshot <dir>` | Generate/refresh the compact ~2 KB `production/project-snapshot.md` context digest |
| `script-audit <dir>` | Run anti-drift script governance audit and write `production/script-review.md` |
| `capture-web <dir> <spec.json>` | Capture 16:9 `1440x810@2x` webpage packs with DOM ROIs, crops, and `before -> after` interactions |
| `telemetry <dir> [sceneId] [mode]` | Generate auto-zoom camera keyframes and idle speed-ramps from `clips/*.events.json` (`zoom-and-ramp`, `zoom-only`, `cut-idle`) |
| `sample <dir> [outDir]` | Export portable 20s HTML scrubber player (`?t=` freeze-frame inspection) |
| `render <dir> [out.mp4] [--preset master]` | Render deterministic 60fps MP4 using incremental segment cache |
| `publish-pack <dir> [outDir]` | Export `captions.srt`, `chapters.txt`, and `publish.md` |
| `mcp-config [configDir]` | Print copy-ready `mcpServers` JSON snippet |

---

## 3. Studio 2.0 React Workbench (`packages/studio-app`)

Launch the desktop app (`npm run desktop:dev`) or serve Studio 2.0 via Engine Bridge, then open any project:

- **Zero-Flicker Hot-Patch Preview**: Editing titles, props, transitions, `dials`, subtitles, or redactions updates the embedded stage in-place via `clickvideo.stage.patch` without reloading the iframe or audio track.
- **Direct Canvas Overlay**:
  - Toggle **安全线 (`0.82H`)** to check subtitle clearance.
  - On `capture-step` scenes, drag redaction boxes to move/resize or **Shift+Drag** on the stage to draw new pixel redactions directly.
  - Toggle **批注模式** to click or box-select any region on screen and pin a timestamped `ReviewNote` for yourself or an AI Agent.
- **PropsPanel (`右侧属性与美学`)**:
  - **Per-Film Dials**: Configure `clock` (`voice`/`music`/`reads`), `continuity` (`chaptered`/`one-shape`/`journey`/`morph-chain`/`cut-on-beat`), `register` (`editorial`/`clean`/`handmade`/`kinetic`), and `textPolicy` (`in-world`/`hero`/`none`).
  - **Anti-Drift Brief Anchors**: Set `thesis`, `endingTakeaway`, `coreMetaphor`, `mustInclude`, and `mustAvoid`.
  - **Reference Style Cloner**: Upload 1–4 reference images directly in Studio to quantize and apply a custom WCAG-checked Style Skill.
  - **Shape-Morph & Designed Holds**: Select `shape-morph` transitions and declare intentional reading pauses (`designedHolds`).
  - **Telemetry Planner**: Click to auto-plan smooth cursor zoom blocks and 3× idle fast-forward ramps on native `video-clip` recordings.
- **ScriptPanel (`脚本 / 场景 / 素材 / 批注`)**:
  - **反漂移体检**: Audit spoken copy inline for cliché openings, AI filler, undefined acronyms, and long clauses (`>22` CJK chars).
  - **文字删剪 (Edit-by-Transcript)**: Click individual caption words to toggle reversible cuts (`timelineCuts`) across video, captions, and audio.
  - **批注 (`review`) Tab**: Jump to pinned timestamps, mark notes resolved, or copy a structured **Agent 派单指令** / **项目精简快照** in one click.
- **Dubbing Studio (`真人配音棚`)**: Record scene-by-scene or **一口气跟播** (continuous one-take), then run **智能拆条 (`split_take`)** to automatically keep only the final clean read of every sentence.
- **Export & QA Review (`导出` + `质检审片`)**: Export MP4 (`motionBlurSamples`, `clipRange`), `sample_html`, `remux_audio`, `publish_pack`, interactive HTML, GIF, multi-ratio covers, or ZIP delivery bundles; inspect `hook_sheet.png`, `phone_360_sheet.png`, 100ms audio dynamics, and spectrograms inside the dedicated **质检审片** workspace.

---

## 4. Chrome MV3 Extension

1. Run `node scripts/build-ext.mjs` (outputs unpacked extension to `apps/extension/dist-unpacked/`).
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** pointing to `apps/extension/dist-unpacked/`.
3. Press `Alt+Shift+R` or click the extension icon to record any tab, redact private info locally, export a single-file interactive HTML tour, or pair with Studio Desktop.

---

## 5. AI Agent Workflows & Archetype Playbooks

When connected via MCP v3 with the 5 synced skills, ask your coding agent to run any of the 4 built-in playbooks:
1. **GitHub Repo Launch (`archetype-repo-launch`)** — turn a repository into a 45s launch film.
2. **Live SaaS Interactive Demo (`archetype-saas-demo`)** — `web_capture` packs + borderless `cv/web-stage` walkthrough.
3. **Technical Mechanism Explainer (`archetype-tech-explainer`)** — thesis + physical metaphor + 2.5D/3D causal diagrams.
4. **Raw Recording Polish (`archetype-raw-take-polish`)** — one-take `split_take` + Edit-by-Transcript cuts + telemetry auto-zoom/3× ramp + `remux_audio`.
