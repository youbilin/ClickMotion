# ClickVideo (`click-video`)

> **Release v1.0.0 (V12 Architecture)** — Local-first AI product demo, interactive walkthrough & technical explainer video studio.

ClickVideo combines **real interactive browser & desktop capture**, **25 built-in Canvas2D / WebGL / 3D Visual Skills**, **9 Style Skills + Reference Style Cloning**, **timeline-synced voiceover & procedural Score Engine**, a **zero-flicker React Studio 2.0 workbench**, and a **12-tool MCP v3 server** controllable end-to-end by coding agents (`Claude Code`, `Codex`, `Gemini CLI`, `Cursor`, `Antigravity`).

---

## Key Capabilities

1. **Streamlined 12-Tool MCP v3 & 3-Checkpoint Workflow**: High-cohesion agent surface (`plan -> preview -> release`) with compact ~2 KB `snapshot` digests, Clean-Context Blind Critic visual QA, and human-in-the-loop `review_notes`.
2. **Real 16:9 Interactive Web Capture & Destructive PII Redaction**: Playwright `web_capture` (`1440x810@2x`, auto-declutter, DOM ROIs, redacted element crops, `before -> after` interactions) alongside Chrome MV3 Extension & Tauri Windows WGC capture with pixel-destructive redaction (`blur` / `pixelate` / `solid`).
3. **Telemetry Auto-Zoom & Edit-by-Transcript**: Converts desktop `events.json` telemetry into smooth camera zoom keyframes and idle speed-ramps (`speedRamps`); click caption words in Studio to toggle reversible `timelineCuts`.
4. **Zero-Flicker Studio 2.0 Workbench**: Live `clickvideo.stage.patch` preview hot-patching, direct canvas redaction & review-note pinning, Per-Film Dials (`clock`, `continuity`, `register`, `textPolicy`), one-click reference style cloning, one-take `split_take` dubbing, and a dedicated Delivered QA workspace (`hook_sheet.png`, `phone_360_sheet.png`, 100ms audio dynamics).
5. **Fast Iteration & Multi-Format Delivery**: Incremental SHA-256 segment cache, `motionBlurSamples`, `clipRange` slices, stream-copy `remux_audio`, portable 20s `sample_html` player, 60fps MP4, self-contained interactive HTML, GIF, multi-ratio covers, and `publish_pack` (`captions.srt`, `chapters.txt`, `publish.md`).

---

## Quick Start

### 1. Install Engine, MCP & Studio Dependencies (Root has Zero Runtime Dependencies)

```bash
npm ci --prefix mcp
npm ci --prefix packages/engine
npm ci --prefix packages/studio-app
```

Requires **Node.js 20.3+**, **FFmpeg / FFprobe**, and local **Chrome / Edge** (or Engine Playwright Chromium).

### 2. One-Command Environment Doctor & Cross-Agent Skill Sync

```bash
node packages/engine/cli.mjs setup
# Or install skills directly:
npm run install:skills
```

### 3. Run Verification & Full Test Suite

```bash
npm run check
node scripts/test.mjs --test-concurrency=1
```

### 4. Load the Chrome MV3 Extension (Optional Browser Tab Capture)

1. Run `node scripts/build-ext.mjs` (writes unpacked files + `manifest.json` to `dist/ext/`).
2. Open `chrome://extensions` in Chrome or Edge, enable **Developer mode**, and click **Load unpacked** selecting `dist/ext/`.

### 5. Connect the MCP v3 Server

Run `node packages/engine/cli.mjs mcp-config` or follow [docs/MCP.md](docs/MCP.md) to connect the 12 core v3 tools (`project_inspect`, `project_configure`, `production_plan`, `production_gate`, `web_capture`, `desktop_capture`, `scene_upsert`, `media_assets`, `voice_produce`, `inspect_visuals`, `render_deliverable`, `cover_studio`).

### 6. Unified CLI Parity (`packages/engine/cli.mjs`)

```bash
node packages/engine/cli.mjs doctor
node packages/engine/cli.mjs init /path/to/workspace "GitHub Launch" tech-explainer
node packages/engine/cli.mjs capture-web /path/to/workspace spec.json
node packages/engine/cli.mjs telemetry /path/to/workspace
node packages/engine/cli.mjs script-audit /path/to/workspace
node packages/engine/cli.mjs snapshot /path/to/workspace
node packages/engine/cli.mjs sample /path/to/workspace
node packages/engine/cli.mjs render /path/to/workspace --preset master
node packages/engine/cli.mjs publish-pack /path/to/workspace
```

---

## Project Architecture

| Module | Purpose |
|---|---|
| `packages/core/` | Zero-dependency pure logic: `model.js`, `motion-engine.js`, `time-edits.js`, `pii-redactor.js`, `storage.js` (IndexedDB/memory store), `html-exporter.js` (self-contained tour), `gif-encoder.js` & `mp4-muxer.js`. |
| `packages/engine/` | Local orchestration: Bridge HTTP/WS server, `web_capture`, `project-snapshot.mjs`, `review-notes.mjs`, `telemetry-planner.mjs`, `script-audit.mjs`, `style-clone.mjs`, `split-take.mjs`, `pixel-qa.mjs`, `audio-audit.mjs`, `sample-player.mjs`, `segment-cache.mjs`, `cli.mjs`. |
| `packages/scene-runtime/` | Deterministic Chromium stage (`stage.js` with `patch()`, `cv/kit`, `cv/web-stage`, `cv/stage-3d`, `cv/craft-3d`, `cv/stage-25d`, `cv/carto`, `cv/models-3d`). |
| `packages/studio/` & `packages/studio-app/` | Zero-dep extension shell (`packages/studio/`) + React 19 + TypeScript Studio 2.0 workbench (`Preview`, `Timeline`, `ScriptPanel`, `PropsPanel`, `CapturesPanel`, `ExportPanel`, `QaReview`, `CoverWorkshop`, `Dubbing`, `Settings`). |
| `packages/visual-skills/` | 5 canonical Agent Skills + 4 Archetype Playbooks, 9 Style Skills, 3 Genres, and 25 Scene Skills. |
| `apps/extension/` & `apps/desktop/` | Chrome MV3 extension (`manifest.json`, `service-worker.js`, `recorder.js`) + Tauri v2 / Rust Windows native recorder & Studio host. |
| `mcp/` | Stdio JSON-RPC 2.0 MCP v3 server (`server.mjs`, `v3-tools.mjs`). |

---

## Documentation

- [docs/V12_PLAN.md](docs/V12_PLAN.md) — V12 Architecture & Execution Plan (Release `v1.0.0`)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Module boundaries, hot-patch stage, telemetry & QA pipelines
- [docs/MCP.md](docs/MCP.md) — MCP v3 12-tool specification & streamlined workflow
- [docs/USAGE.md](docs/USAGE.md) — CLI, Studio 2.0 workbench, Extension, Desktop & Playbooks
- [docs/PRIVACY.md](docs/PRIVACY.md) — Destructive redaction, extension permission boundaries & credential vault
- [llms.txt](llms.txt) — Compact machine-readable index for coding agents
- [ROADMAP.md](ROADMAP.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [LICENSE](LICENSE)
