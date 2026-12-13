# ClickVideo (`click-demo-ext`)

**ClickVideo V9** is an AI-native product demo & technical explainer video studio that combines **real browser semantic capture**, **deterministic Canvas2D/WebGL motion engineering**, **timeline-synced AI voiceover**, and a **local Chrome MV3 screen/DOM recorder** — controllable end-to-end by coding agents via **12 high-cohesion MCP v3 tools** or CLI.

---

## What's New in V9

1. **Streamlined 12-Tool MCP v3 & 3-Checkpoint Workflow**: Consolidated 75 fine-grained RPCs into **12 high-cohesion tools** (`mcp/v3-tools.mjs`, default `mode: 'streamlined'` with 3 checkpoints `plan -> preview -> release`, producing release-ready 1080p MP4s in **~8–10 tool calls** while retaining full internal compatibility for legacy `tools/call` and `--legacy-tools`).
2. **16:9 Retina Semantic Web Capture Packs (`web_capture`)**: Captures live websites at `1440x810@2x` (`2880x1620`), auto-declutters sticky/cookie overlays, extracts normalized DOM `targets` ROIs + PII-redacted element `crops`, and records smooth FFmpeg-encoded scroll clips (`privacyMode: 'public-site' | 'authenticated'`).
3. **Hybrid Real-Web + Mechanism Scenes (`cv/web-stage`)**: Combines real webpage captures (`context.captures`) with C1 camera zoom (`computeWebCamera`), studio browser chrome + callout pins (`drawWebStage`), split-screen causal animations (`drawSplitExplain`), cropped card carousels (`drawWebCardStack`), and sought scroll video (`drawWebClipFrame`).

---

## Quick Start

### 1. Install Engine & MCP Dependencies (Root has Zero Runtime Dependencies)

```bash
npm ci --prefix mcp
npm ci --prefix packages/engine
```

Requires **Node.js 20.3+**, **FFmpeg / FFprobe**, and local **Chrome / Edge** (or Engine Playwright Chromium).

### 2. Run Verification & Tests

```bash
node scripts/test.mjs --test-concurrency=1
npm run check
```

### 3. Install Agent Visual Skills (`Claude / Codex / Gemini / Antigravity`)

```bash
npm run install:skills
```

### 4. Load the Chrome MV3 Extension (Optional Manual DOM Capture)

1. Run `node scripts/build-ext.mjs` (writes unpacked extension files to `dist/ext/`).
2. Open `chrome://extensions` in Chrome or Edge, enable **Developer mode**, and click **Load unpacked** selecting the folder with `manifest.json`.

### 5. Connect the MCP v3 Server

See [docs/MCP.md](docs/MCP.md) for full Claude Desktop / Cursor / Codex / Antigravity configuration. Default `tools/list` advertises the 12 core v3 tools (`project_inspect`, `project_configure`, `production_plan`, `production_gate`, `web_capture`, `desktop_capture`, `scene_upsert`, `media_assets`, `voice_produce`, `inspect_visuals`, `render_deliverable`, `cover_studio`).

### 6. CLI Parity (`packages/engine/cli.mjs`)

```bash
node packages/engine/cli.mjs create "GitHub Intro" --dir /path/to/workspace --genre tech-explainer
node packages/engine/cli.mjs capture-web /path/to/workspace --id gh_main --url https://github.com/facebook/react --privacy public-site --declutter
node packages/engine/cli.mjs plan /path/to/workspace --confirm
node packages/engine/cli.mjs voice /path/to/workspace --synthesize --align
node packages/engine/cli.mjs preview /path/to/workspace --confirm
node packages/engine/cli.mjs release /path/to/workspace --confirm --render --preset master --out /path/to/out.mp4
```

---

## Project Architecture

| Module | Purpose |
|--------|---------|
| `packages/core/` | Zero-dependency engine logic: `model.js` (canonical v4/V9 schema + `captures`/`streamlined` mode), `motion-engine.js` (C1 camera + spring cursor physics), `pii-redactor.js` (regex + OCR pixel redaction), `storage.js` (bundle & asset helpers), `html-exporter.js` (single-file interactive tour), `gif-encoder.js` & `mp4-muxer.js` (local encoders). |
| `packages/extension/` | MV3 extension capture layer: `manifest.json`, `service-worker.js`, `recorder.js` (DOM + mouse/keystroke + tab capture), popup & bridge pairing. |
| `packages/studio/` | Standalone local timeline editor & Web/Tauri adapter (`packages/studio/`), with director overlays, step editing, and preview playback. |
| `packages/scene-runtime/` | Deterministic headless Chromium stage runtime: `cv/kit`, `cv/web-stage`, `cv/stage-3d`, `cv/craft-3d`, `cv/stage25d`, `cv/carto`, `cv/models-3d`. |
| `packages/engine/` | Headless Node orchestration: `auto-recorder/` (`1440x810@2x` semantic web capture), `production.mjs` (`streamlined` + `strict` G0–G8 gates), `streamlined-workflow.mjs`, `production-qa.mjs`, `tts.mjs` (Bailian Qwen-Audio & Edge TTS), `render/` (Playwright frame composer + FFmpeg audio/video mastering), `cli.mjs`. |
| `packages/visual-skills/` | Agent skills (`clickvideo-workflow`, `clickvideo-story`, `clickvideo-style`, `clickvideo-motion`, `clickvideo-sound`) installed via `npm run install:skills`. |
| `mcp/` | Stdio JSON-RPC 2.0 MCP Server v3 (`server.mjs`, `v3-tools.mjs`, `v2-tools.mjs`, `schema.mjs`, `raster.mjs`). |

---

## Documentation

- [docs/MCP.md](docs/MCP.md) — MCP v3 12-tool reference & JSON-RPC transport setup
- [docs/FINAL_V8_PLAN.md](docs/FINAL_V8_PLAN.md) — Current implementation status (V8 -> V9)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Core/Engine/Studio boundaries & data flow
- [docs/PRIVACY.md](docs/PRIVACY.md) — PII redaction, `public-site` vs `authenticated` modes, & credential isolation
- [docs/USAGE.md](docs/USAGE.md) — Extension, Studio & export usage guide
- [ROADMAP.md](ROADMAP.md) & [LICENSE](LICENSE)
