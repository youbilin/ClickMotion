# ClickVideo V8 -> V10 Architecture & Progress Status

> Last updated: V10 M1–M4 (Interactive Browser Capture Engine, Parametric Web/Code Presets & Release Cover, Per-Scene Render Cache & Environment Doctor, Studio V9/V10 Sync).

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

## 3. V10 Full-System Landing Upgrades (Implemented & Verified M1–M4)

### M1: Real Browser Interaction Engine & Unified Capture Paths
- **Interaction Schema & Normalization (`packages/core/model.js`)**: `normalizeCaptureInteraction` (`click`, `hover`, `type`, `scroll`, normalized `point: { nx, ny }`, `beforeSrc`, `afterSrc`, typed `timestamps`) and `sfxTriggers` forwarding through `motion-engine.js` -> `stage.js`.
- **Interactive Web Capture & Step Promotion (`packages/engine/auto-recorder/index.mjs`, `mcp/v3-tools.mjs`)**: `web_capture(action="pack")` executes chained real DOM `interactions[]` capturing `beforeSrc -> afterSrc`, `clip.actions` hover/click playback in smooth clips, and `web_capture(action="promote_steps")` promotes MV3 Extension / `flow` `capture-step` recordings (with destructive PII redaction) into V9 `captures`.
- **Stage Runtime & Interaction SFX (`packages/scene-runtime/kit/web-stage.js`, `packages/engine/render/audio-mixer.mjs`)**: Preloads interaction state images offscreen, renders 5-phase curved vector cursor glide + click press + double ripples + real `before -> after` switch + progressive typing overlay, and triggers sample-accurate PCM click/typing SFX synced to resolved cues.

### M2: Parametric V10 Web/Code Presets, Auto Interaction SFX & Release Cover Delivery
- **5 Built-in Contract-v2 Presets (`packages/visual-skills/scenes/`, 25 total built-in skills)**: `chaos-to-order-hook`, `web-interactive-tour`, `web-split-mechanism`, `web-evidence-cards`, and `code-diff-spotlight` (`packages/visual-skills/web-preset-shared.js`).
- **Auto SFX Derivation & Cover Delivery (`packages/engine/scenes.mjs`, `cover-engine/index.mjs`, `streamlined-workflow.mjs`)**: Automatically derives `click`/`typing` SFX triggers from preset interaction props, extends `selectBestCoverFrames` to rank V9 `captures`, and generates linked `cover_16x9.png` during `production_gate(checkpoint="release", withCover=true)`.

### M3: Incremental Segment Render Cache & Environment Doctor
- **Per-Scene Render Segment Cache (`packages/engine/render/segment-cache.mjs`, `planner.mjs`, `stage-composer.mjs`)**: Scene/transition-aligned SHA-256 content-addressable segment cache in `.cache/render-segments` (64-file / 512MB LRU pruning), skipping unchanged scenes and avoiding Chromium launch on full cache hits (`noCache` / `--no-cache` bypass).
- **Environment Diagnostics (`packages/engine/doctor.mjs`, `cli.mjs`, `mcp/v3-tools.mjs`)**: `cli.mjs doctor` and `project_inspect(action="doctor")` inspect Node, dependencies, FFmpeg/FFprobe, GPU hardware encoders, Chromium/Edge, sanitized TTS/ASR config, installed skills, and emit a ready-to-paste MCP v3 config snippet without leaking secrets.

### M4: Studio V9/V10 Sync & Live Interactive Showcase Proof
- **Bridge & Studio App (`packages/engine/bridge/`, `packages/studio-app/`)**: Added `GET /v1/doctor`, `POST /v1/projects/:id/promote-steps`, `assets/captures/` safe asset serving, header 3-checkpoint progress strip (`规划`/`预览`/`发布`), `CapturesPanel` (`Before/After` preview toggle + visual `(nx, ny)` click-point retargeting + step promotion), and Settings Environment Doctor UI.
- **Live Interactive Showcase (`github-intro-v10`)**: Captured real `github.com/react/react` branch switcher (`before/after`) and `PR #38716` `Files changed` tab click + `Actions` workflows via MCP v3 + V10 presets + DashScope Qwen-Audio-3.1 voiceover + `h264_qsv` master export (`1920x1080`, `30fps`, `51s`, `0` QA blockers) + linked `cover_16x9.png`.

---

## 4. Maintenance Rule

Update this document in place when architectural capabilities change; do not spawn duplicate versioned roadmap directories.
