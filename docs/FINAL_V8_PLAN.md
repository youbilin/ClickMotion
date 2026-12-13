# ClickVideo V8 -> V9 Architecture & Progress Status

> Last updated: V9 Phase 3 (12-Tool MCP v3, Streamlined 3-Checkpoint Mode, Semantic Web Capture Packs & `cv/web-stage` Hybrid Explainers).

## 1. Completed Architecture Foundations (V8 M1–M6)

- **Story & Quality Foundation**: Audience profiles (`general-public` jargon & char/s pacing checks), `coldReadAudit`, factual provenance (`facts`, `factRefs`), measured motion/contrast/overlap probes (`M-MOT-01`..`M-MOT-07`), and FFmpeg LUFS/true-peak/clip audio audit (`M-AUD-01`..`M-AUD-04`).
- **2D / 2.5D / 3D Scene Runtime**: Deterministic `seek(t)` Chromium sandbox with `cv/kit` 6-pass depth craft, `cv/stage25d`, `cv/stage-3d` / `cv/craft-3d` PBR Three.js, on-demand `cv/carto` geo packs, and `.glb` / Cycles (`blender-runner.mjs`) pipelines.
- **Native Desktop & Audio**: Windows desktop capture bridge (`desktop_capture`), Bailian Qwen-Audio-3.1 + Edge TTS synthesis with `[cue:id]` offset extraction, and dual-layer Score Engine BGM/SFX ducking.

---

## 2. V9 Upgrades (Implemented & Verified End-to-End)

### Phase 1: High-Resolution Semantic Web Capture & `cv/web-stage` Hybrid Scenes
- **Unified Schema (`packages/core/model.js`)**: `normalizeWebCapture`, `normalizeCaptureRegionMap`, `normalizeCaptureCropMap`; session `captures` dictionary; `captureRefs` support on `code-scene` shots.
- **16:9 Semantic Capture Engine (`packages/engine/auto-recorder/index.mjs` & `privacy.mjs`)**:
  - Default `1440x810@2x` (`2880x1620`) crisp Retina capture, `colorScheme`, `declutterPage` (removes cookie banners / sticky prompts), `extractTargets` DOM normalized ROIs, `cropRedactedTargets` with `blur` default PII masking, and `public-site` vs `authenticated` privacy scanning.
  - `recordSmoothClip` records real Playwright scroll/hover video encoded to H.264 MP4 via FFmpeg.
- **`cv/web-stage` Runtime (`packages/scene-runtime/kit/web-stage.js`)**:
  - Preloads `context.captures[id]` into offscreen-canvas bitmaps (eliminating Chromium GPU reverse-seek mipmap drift).
  - Provides `computeWebCamera`, `drawBrowserFrame`, `drawWebStage`, `drawSplitExplain`, `drawWebCardStack`, and `drawWebClipFrame`.
- **Pipeline Integration**: Unlocked `captureRefs` + `presentation: 'code-scene'` in G3/G6 with capture asset fingerprinting and defaulted mixed web intro requests to `tech-explainer` + `['browser', 'diagram']`.

### Phase 2: 12-Tool MCP v3 & Streamlined 3-Checkpoint Mode
- **Streamlined Mode (`mode: 'streamlined'`)**: Default for new workspaces; retains all measured preflight, Chromium QA motion/contrast checks, audio loudness validation, and capture tamper checks while collapsing orchestration into **`plan` -> `preview` -> `release`** (`packages/engine/streamlined-workflow.mjs`).
- **12 Core v3 Tools (`mcp/v3-tools.mjs`)**: `project_inspect`, `project_configure`, `production_plan`, `production_gate`, `web_capture`, `desktop_capture`, `scene_upsert` (supports batch `scenes: [...]` + local `sourcePath` HTML authoring), `media_assets`, `voice_produce` (`synthesize + alignTimeline`), `inspect_visuals`, `render_deliverable`, and `cover_studio`.
- **Backward Compatibility & CLI**: `mcp/server.mjs` advertises v3.0.0 12 tools by default, honors `--legacy-tools` / `CLICKVIDEO_LEGACY_TOOLS=1`, dispatches legacy v1/v2 `tools/call` cleanly, and adds `plan`, `preview`, `release`, `audit`, `voice`, and `capture-web` subcommands in `packages/engine/cli.mjs`.

### Phase 3: Agent Visual Skills, Documentation & Live Showcase Proof
- Updated `clickvideo-workflow`, `clickvideo-story`, and `clickvideo-motion` skills + added `references/web-stage-guide.md`; installed across agent toolchains via `npm run install:skills`.
- Updated `README.md` and synced documentation.
- Produced an end-to-end live-captured 1080p GitHub explainer video (`C:\Users\asus\Documents\ClickVideo\github-intro-v9`) via the 12-tool v3 MCP workflow.

---

## 3. Maintenance Rule

Update this document in place when architectural capabilities change; do not spawn duplicate versioned roadmap directories.
